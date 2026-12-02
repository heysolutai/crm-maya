import { Prisma, type HandoffRule } from '@prisma/client'
import { prisma } from '@/lib/db'
import { pauseClientAI } from '@/lib/ai/pause'
import { logConversationEvent, type ConversationEventActor } from '@/lib/conversations/events'
import { publishEvent } from '@/lib/realtime'
import { carregarLinhas, ultimaFalaDoCliente } from '@/lib/maestro/historico'
import { ETAPA_INTERESSE, FUNIS, dadosEmTexto, ehFunil, etapasAbertas, etapasDeEntrada, funisDoTipo, preencherResposta, type Funil } from './funis'
import { REGRA_FALHA_IA, REGRAS_PADRAO, REGRAS_PADRAO_COMERCIAL } from './regras-padrao'
import { tipoNegocio, type TipoNegocio } from '@/lib/tipoNegocio'

/**
 * Solicitacoes: a IA (ou o sistema) abre um card no funil de eventos
 * personalizados ou no de atendimento humano, conforme a regra. Aqui fica o
 * que acontece na conversa junto: etiqueta, nota para o atendente, evento de
 * metrica e, se a regra manda, a conversa vai para a equipe com a IA pausada.
 */

export type OrigemSolicitacao = 'ia' | 'sistema_reservas' | 'sistema' | 'atendente'

export type DadosSolicitacao = Record<string, string | number>

/**
 * Garante as regras padrao do restaurante. Sem nenhuma regra: cria todas.
 * Com regras: so recria a automatica (falha da IA), que nao se apaga. Nunca
 * recria uma regra que o restaurante apagou.
 */
export async function garantirRegras(companyId: string): Promise<void> {
  const total = await prisma.handoffRule.count({ where: { companyId } })
  // Primeira vez: as regras do tipo de negocio (Comercial tem as proprias).
  const lista = total === 0 ? await regrasPadraoDaEmpresa(companyId) : REGRAS_PADRAO
  const faltando =
    total === 0
      ? lista
      : (await prisma.handoffRule.findFirst({ where: { companyId, key: REGRA_FALHA_IA }, select: { id: true } }))
        ? []
        : REGRAS_PADRAO.filter((r) => r.key === REGRA_FALHA_IA)
  if (!faltando.length) return
  await prisma.handoffRule.createMany({
    data: faltando.map((r) => ({
      companyId,
      funnel: r.funnel,
      key: r.key,
      name: r.name,
      tag: r.tag,
      trigger: r.trigger,
      notWhen: r.notWhen,
      examples: r.examples,
      collectFields: r.collectFields,
      askMessage: r.askMessage ?? '',
      responseMessage: r.responseMessage,
      pauseAi: r.pauseAi,
      isSystem: r.isSystem ?? false,
      sortOrder: lista.indexOf(r),
    })),
    // Duas leituras ao mesmo tempo (tela + IA) nao duplicam: chave unica.
    skipDuplicates: true,
  })
}

/** Regras padrao do tipo de negocio da empresa (restaurante: REGRAS_PADRAO). */
export async function regrasPadraoDaEmpresa(companyId: string) {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
  return tipoNegocio(company?.settings) === 'comercial' ? REGRAS_PADRAO_COMERCIAL : REGRAS_PADRAO
}

/** Regras do restaurante (todas), na ordem da tela. */
export async function listarRegras(companyId: string): Promise<HandoffRule[]> {
  await garantirRegras(companyId)
  return prisma.handoffRule.findMany({
    where: { companyId },
    orderBy: [{ funnel: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
  })
}

/** Regras que a IA pode escolher: ligadas e nao automaticas. */
export async function regrasDaIA(companyId: string): Promise<HandoffRule[]> {
  const regras = await listarRegras(companyId)
  return regras.filter((r) => r.isActive && !r.isSystem)
}

function textoDaNota(p: {
  regra: HandoffRule
  origem: OrigemSolicitacao
  resumo: string | null
  dados: DadosSolicitacao
  nova: boolean
  tipo?: TipoNegocio
}): string {
  const funil = ehFunil(p.regra.funnel) ? funisDoTipo(p.tipo)[p.regra.funnel].label : p.regra.funnel
  const quem =
    p.origem === 'sistema_reservas'
      ? 'pela IA (sugestão do sistema de reservas)'
      : p.origem === 'sistema'
        ? 'automaticamente'
        : p.origem === 'atendente'
          ? 'pela equipe'
          : 'pela IA'
  const linhas = [`${p.nova ? 'Solicitação aberta' : 'Solicitação atualizada'} ${quem}: ${funil} › ${p.regra.name}`]
  if (p.resumo) linhas.push(`Resumo: ${p.resumo}`)
  const dados = dadosEmTexto(p.dados)
  if (dados) linhas.push(dados)
  linhas.push('Acompanhe no CRM.')
  return linhas.join('\n')
}

export async function registrarNota(companyId: string, conversationId: string, note: string): Promise<void> {
  try {
    const noteRecord = await prisma.conversationNote.create({
      data: { companyId, conversationId, createdBy: null, note },
      include: { creator: { select: { fullName: true, avatarUrl: true } } },
    })
    await publishEvent(companyId, { type: 'note:new', conversationId, note: noteRecord })
  } catch (err) {
    console.error('[solicitacoes] falha ao registrar a nota:', (err as Error)?.message)
  }
}

export async function aplicarEtiqueta(companyId: string, conversationId: string, etiqueta: string): Promise<void> {
  const tag = etiqueta.trim().slice(0, 60)
  if (!tag) return
  const conv = await prisma.conversation.findFirst({ where: { id: conversationId, companyId }, select: { tags: true } })
  if (conv && !conv.tags.includes(tag)) {
    await prisma.conversation.update({ where: { id: conversationId }, data: { tags: [...conv.tags, tag] } })
  }
}

export interface AbrirSolicitacaoInput {
  companyId: string
  regra: HandoffRule
  conversationId: string | null
  clientId: string | null
  clienteNome: string | null
  clienteTelefone: string | null
  resumo: string | null
  dados?: DadosSolicitacao
  valorEstimado?: number | null
  origem: OrigemSolicitacao
  actor: ConversationEventActor
  /**
   * true = so registra o card e a etiqueta. Quem chama ja cuidou da conversa
   * (fila, pausa, nota, evento): e o caso do fallback do Maestro.
   */
  soRegistrar?: boolean
  /** Rotulos do funil na nota da conversa (padrao: restaurante). */
  tipo?: TipoNegocio
}

export interface SolicitacaoAberta {
  id: string
  /** false = ja havia um pedido aberto da mesma regra nesta conversa (foi atualizado). */
  nova: boolean
}

const SELECT_EXISTENTE = { id: true, data: true, stage: true, interestAt: true, forwardedAt: true } satisfies Prisma.HandoffRequestSelect

/**
 * Card em Interesse deste cliente (nesta conversa, ou noutra que ele teve),
 * de qualquer regra de evento: a IA pode apresentar por uma e encaminhar por
 * outra, e ele continua um lead so.
 */
async function acharInteresse(companyId: string, conversationId: string, clientId: string | null) {
  return prisma.handoffRequest.findFirst({
    where: {
      companyId,
      funnel: 'eventos',
      stage: ETAPA_INTERESSE,
      OR: [{ conversationId }, ...(clientId ? [{ clientId }] : [])],
    },
    orderBy: { createdAt: 'desc' },
    select: SELECT_EXISTENTE,
  })
}

export interface RegistrarInteresseInput {
  companyId: string
  regra: HandoffRule
  conversationId: string
  clientId: string | null
  clienteNome: string | null
  clienteTelefone: string | null
}

/**
 * A IA apresentou o evento: o lead ja nasce no funil, em Interesse, com o que
 * ele escreveu. So o card e a etiqueta: a IA continua atendendo, a equipe nao e
 * avisada e nada conta como encaminhamento (isso tudo e do abrirSolicitacao,
 * quando o cliente manda os dados). Nunca lanca: nao pode segurar a apresentacao.
 */
export async function registrarInteresse(p: RegistrarInteresseInput): Promise<void> {
  if (p.regra.funnel !== 'eventos') return
  try {
    // Ja ha um pedido andando desta regra nesta conversa: nao volta para tras.
    const andando = await prisma.handoffRequest.findFirst({
      where: {
        companyId: p.companyId,
        conversationId: p.conversationId,
        funnel: 'eventos',
        ruleId: p.regra.id,
        stage: { in: etapasAbertas('eventos').filter((k) => k !== ETAPA_INTERESSE) },
      },
      select: { id: true },
    })
    if (andando) return

    const resumo = ultimaFalaDoCliente(await carregarLinhas(p.companyId, p.conversationId, 15))
    const existente = await acharInteresse(p.companyId, p.conversationId, p.clientId)
    if (existente) {
      await prisma.handoffRequest.update({
        where: { id: existente.id },
        data: {
          ruleId: p.regra.id,
          category: p.regra.name,
          tag: p.regra.tag,
          conversationId: p.conversationId,
          interestAt: new Date(),
          ...(resumo ? { summary: resumo } : {}),
        },
      })
    } else {
      await prisma.handoffRequest.create({
        data: {
          companyId: p.companyId,
          funnel: 'eventos',
          stage: ETAPA_INTERESSE,
          ruleId: p.regra.id,
          category: p.regra.name,
          tag: p.regra.tag,
          clientId: p.clientId,
          conversationId: p.conversationId,
          customerName: p.clienteNome?.slice(0, 200) || null,
          customerPhone: p.clienteTelefone?.slice(0, 40) || null,
          summary: resumo,
          origin: 'ia',
          interestAt: new Date(),
        },
      })
    }
    await aplicarEtiqueta(p.companyId, p.conversationId, p.regra.tag)
    await publishEvent(p.companyId, { type: 'conversation:update', conversationId: p.conversationId })
  } catch (err) {
    console.error('[solicitacoes] falha ao registrar o interesse:', (err as Error)?.message)
  }
}

/**
 * Abre a solicitacao. Se a conversa ja tem uma ABERTA da mesma regra, atualiza
 * essa (a IA chamando duas vezes nao vira dois cards). Se o cliente estava em
 * Interesse, o MESMO card vira o pedido: so agora a equipe e avisada.
 */
export async function abrirSolicitacao(p: AbrirSolicitacaoInput): Promise<SolicitacaoAberta> {
  const funil: Funil = ehFunil(p.regra.funnel) ? p.regra.funnel : 'atendimento'
  const dados = p.dados ?? {}
  const resumo = p.resumo?.trim().slice(0, 2000) || null

  let existente = p.conversationId
    ? await prisma.handoffRequest.findFirst({
        where: {
          companyId: p.companyId,
          conversationId: p.conversationId,
          funnel: funil,
          ruleId: p.regra.id,
          stage: { in: etapasAbertas(funil) },
        },
        select: SELECT_EXISTENTE,
      })
    : null
  if (!existente && p.conversationId && funil === 'eventos') {
    existente = await acharInteresse(p.companyId, p.conversationId, p.clientId)
  }
  // Era so interesse: agora e um pedido (avisa a equipe, conta e registra como novo).
  const viraPedido = !!existente && (existente.stage === ETAPA_INTERESSE || (!!existente.interestAt && !existente.forwardedAt))

  let id: string
  if (existente) {
    const anteriores =
      existente.data && typeof existente.data === 'object' && !Array.isArray(existente.data)
        ? (existente.data as Record<string, string | number>)
        : {}
    await prisma.handoffRequest.update({
      where: { id: existente.id },
      data: {
        ...(resumo ? { summary: resumo } : {}),
        data: { ...anteriores, ...dados } as Prisma.InputJsonValue,
        ...(p.valorEstimado != null ? { estimatedValue: p.valorEstimado } : {}),
        ...(viraPedido
          ? {
              forwardedAt: new Date(),
              // Se a equipe ja moveu o card (ex.: Em contato), ele fica onde esta.
              ...(existente.stage === ETAPA_INTERESSE ? { stage: FUNIS[funil].inicial } : {}),
              ruleId: p.regra.id,
              category: p.regra.name,
              tag: p.regra.tag,
              conversationId: p.conversationId,
              origin: p.origem,
            }
          : {}),
      },
    })
    id = existente.id
  } else {
    const criada = await prisma.handoffRequest.create({
      data: {
        companyId: p.companyId,
        funnel: funil,
        stage: FUNIS[funil].inicial,
        ruleId: p.regra.id,
        category: p.regra.name,
        tag: p.regra.tag,
        clientId: p.clientId,
        conversationId: p.conversationId,
        customerName: p.clienteNome?.slice(0, 200) || null,
        customerPhone: p.clienteTelefone?.slice(0, 40) || null,
        summary: resumo,
        data: dados as Prisma.InputJsonValue,
        estimatedValue: p.valorEstimado ?? null,
        origin: p.origem,
      },
      select: { id: true },
    })
    id = criada.id
  }
  const nova = !existente || viraPedido

  // Solicitacao nova: avisa a equipe no WhatsApp (se o funil tiver aviso
  // ligado). Sem await: o aviso nao atrasa a resposta da IA; nunca lanca.
  // Import dinamico: avisos usa o envio do Maestro, que importa este arquivo.
  if (nova) {
    void import('./avisos')
      .then((m) => m.avisarEquipe(id))
      .catch((err) => console.error('[solicitacoes] falha ao disparar o aviso:', (err as Error)?.message))
  }

  if (!p.conversationId) return { id, nova }
  const conversationId = p.conversationId

  // Daqui pra baixo e efeito colateral: nenhum deles desfaz a solicitacao.
  try {
    await aplicarEtiqueta(p.companyId, conversationId, p.regra.tag)
  } catch (err) {
    console.error('[solicitacoes] falha ao aplicar a etiqueta:', (err as Error)?.message)
  }
  if (p.soRegistrar) return { id, nova }

  await registrarNota(p.companyId, conversationId, textoDaNota({ regra: p.regra, origem: p.origem, resumo, dados, nova, tipo: p.tipo }))

  if (nova) {
    await logConversationEvent({
      companyId: p.companyId,
      conversationId,
      type: funil === 'eventos' ? 'handoff_event' : 'handoff_human',
      actor: p.actor,
      metadata: { source: 'solicitacao', regra: p.regra.key, solicitacao: id, origem: p.origem },
    })
  }

  if (p.regra.pauseAi) {
    try {
      // Conversa encerrada nao reabre sozinha.
      await prisma.conversation.updateMany({
        where: { id: conversationId, companyId: p.companyId, status: { not: 'closed' } },
        data: { status: 'pending', transferredTo: null, aiHandled: false, updatedAt: new Date() },
      })
      if (p.clientId) {
        await pauseClientAI({ companyId: p.companyId, clientId: p.clientId, conversationId, actor: p.actor, minutes: null })
      }
    } catch (err) {
      console.error('[solicitacoes] falha ao passar a conversa para a equipe:', (err as Error)?.message)
    }
    await publishEvent(p.companyId, {
      type: 'conversation:transferred',
      conversationId,
      targetUserId: null,
      status: 'pending',
      clientName: p.clienteNome || null,
    })
  } else {
    await publishEvent(p.companyId, { type: 'conversation:update', conversationId })
  }

  return { id, nova }
}

/** O que a ferramenta devolve para a IA: como responder o cliente agora. */
export function respostaParaIA(
  regra: HandoffRule,
  vars: { nome?: string | null; resumo?: string | null; restaurante?: string | null },
  tipo: TipoNegocio = 'restaurante'
): string {
  const funil = ehFunil(regra.funnel) ? funisDoTipo(tipo)[regra.funnel].label : regra.funnel
  // Comercial: {empresa} tambem vale (com o nome da empresa); restaurante segue igual.
  const mensagem = preencherResposta(
    regra.responseMessage || '',
    tipo === 'comercial' ? { ...vars, empresa: vars.restaurante ?? null } : vars
  )
  const partes = [`Solicitação registrada (${funil} › ${regra.name}).`]
  if (mensagem) {
    partes.push(
      regra.responseMode === 'exato'
        ? `Envie ao cliente exatamente este texto, sem mudar nada: "${mensagem}"`
        : `Responda ao cliente com base nesta mensagem, adaptando ao contexto da conversa sem mudar o sentido nem prometer nada além dela: "${mensagem}"`
    )
  } else {
    partes.push('Avise o cliente, com educação, que a equipe vai continuar o atendimento.')
  }
  partes.push(
    regra.pauseAi
      ? 'Depois disso não responda mais nada: a equipe continua o atendimento.'
      : 'Depois, siga o atendimento normalmente.'
  )
  return partes.join(' ')
}

/**
 * A equipe respondeu a conversa (CRM ou celular): a solicitacao aberta que
 * ainda estava na entrada anda para "em atendimento" / "em contato" e marca o
 * primeiro atendimento. Nunca lanca.
 */
export async function marcarAtendimentoIniciado(conversationId: string): Promise<void> {
  try {
    const agora = new Date()
    for (const funil of Object.keys(FUNIS) as Funil[]) {
      await prisma.handoffRequest.updateMany({
        where: { conversationId, funnel: funil, stage: { in: etapasDeEntrada(funil) } },
        data: { stage: FUNIS[funil].aoAtender, firstResponseAt: agora },
      })
    }
    await prisma.handoffRequest.updateMany({
      where: { conversationId, firstResponseAt: null, closedAt: null },
      data: { firstResponseAt: agora },
    })
  } catch (err) {
    console.error('[solicitacoes] falha ao marcar o atendimento:', (err as Error)?.message)
  }
}

/**
 * Conversa encerrada: o que estava aberto no funil de atendimento humano vira
 * "resolvido". Eventos nao mudam (a venda continua depois da conversa). Nunca lanca.
 */
export async function concluirAtendimentosDaConversa(companyId: string, conversationId: string): Promise<void> {
  try {
    await prisma.handoffRequest.updateMany({
      where: { companyId, conversationId, funnel: 'atendimento', stage: { in: etapasAbertas('atendimento') } },
      data: { stage: 'resolvido', closedAt: new Date() },
    })
  } catch (err) {
    console.error('[solicitacoes] falha ao concluir atendimentos da conversa:', (err as Error)?.message)
  }
}
