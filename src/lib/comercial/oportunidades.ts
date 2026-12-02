import { Prisma, type HandoffRule } from '@prisma/client'
import { prisma } from '@/lib/db'
import { publishEvent } from '@/lib/realtime'
import { aplicarEtiqueta, registrarNota } from '@/lib/solicitacoes/servico'
import { ETAPA_FORA_DO_PERFIL, ETAPA_INTERESSE, etapasAbertas } from '@/lib/solicitacoes/funis'
import { CAMPO_DUVIDAS, CAMPO_MOTIVO_FORA, juntarDuvidas } from './qualificacao'

/**
 * Cards do funil de oportunidades no modo Comercial (SDR). Fica no funil
 * 'eventos' (mesmas chaves do restaurante, rotulos de vendas na tela).
 *
 * Regras fixas, que nao dependem da IA:
 *   - um card aberto por lead: o mesmo card e atualizado (nesta conversa ou
 *     noutra do mesmo cliente);
 *   - a IA so mexe no card ate "Encaminhado" (o encaminhamento e o
 *     abrirSolicitacao, que ja faz isso). Daqui so sai "Em qualificacao" e
 *     "Fora do perfil"; card com o especialista nunca volta nem e desqualificado
 *     pela IA.
 */

type Dados = Record<string, string | number>

const SELECT = { id: true, stage: true, data: true, conversationId: true } satisfies Prisma.HandoffRequestSelect

function dadosDe(v: unknown): Dados {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const saida: Dados = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' || typeof val === 'number') saida[k] = val
  }
  return saida
}

/** Card ABERTO deste lead no funil de oportunidades (desta conversa ou de outra do mesmo cliente). */
export async function oportunidadeAberta(companyId: string, conversationId: string, clientId: string | null) {
  return prisma.handoffRequest.findFirst({
    where: {
      companyId,
      funnel: 'eventos',
      stage: { in: etapasAbertas('eventos') },
      OR: [{ conversationId }, ...(clientId ? [{ clientId }] : [])],
    },
    orderBy: { createdAt: 'desc' },
    select: SELECT,
  })
}

/** Dados atuais do card aberto (vazio sem card). */
export async function dadosDaOportunidade(companyId: string, conversationId: string, clientId: string | null): Promise<Dados> {
  return dadosDe((await oportunidadeAberta(companyId, conversationId, clientId))?.data)
}

export interface RegistrarOportunidadeInput {
  companyId: string
  conversationId: string
  clientId: string | null
  clienteNome: string | null
  clienteTelefone: string | null
  /** Especialista provavel (pode mudar no encaminhamento). Null = ainda sem categoria. */
  regra: HandoffRule | null
  resumo?: string | null
  /** Respostas da qualificacao ("Campo": valor), ja com o rotulo das perguntas. */
  respostas?: Dados
  /** Duvidas que a base nao respondeu (o especialista responde). */
  duvidas?: string | null
}

export interface OportunidadeRegistrada {
  id: string
  /** true = o card nasceu agora, em "Em qualificacao". */
  nova: boolean
  stage: string
}

/**
 * Abre o card em "Em qualificacao" (primeiro sinal de interesse) ou atualiza o
 * card aberto: junta respostas e duvidas, sem nunca mudar a etapa. Nao avisa a
 * equipe: isso e do encaminhamento.
 */
export async function registrarOportunidade(p: RegistrarOportunidadeInput): Promise<OportunidadeRegistrada> {
  const resumo = p.resumo?.trim().slice(0, 2000) || null
  const respostas = p.respostas ?? {}
  const duvidas = p.duvidas?.trim() || ''
  const existente = await oportunidadeAberta(p.companyId, p.conversationId, p.clientId)

  if (existente) {
    const antes = dadosDe(existente.data)
    const dados: Dados = { ...antes, ...respostas }
    if (duvidas) dados[CAMPO_DUVIDAS] = juntarDuvidas(antes[CAMPO_DUVIDAS], duvidas)
    const emQualificacao = existente.stage === ETAPA_INTERESSE
    await prisma.handoffRequest.update({
      where: { id: existente.id },
      data: {
        data: dados as Prisma.InputJsonValue,
        // Enquanto a IA qualifica, o card acompanha a conversa e o especialista provavel.
        ...(emQualificacao && resumo ? { summary: resumo } : {}),
        ...(emQualificacao ? { conversationId: p.conversationId } : {}),
        ...(emQualificacao && p.regra ? { ruleId: p.regra.id, category: p.regra.name, tag: p.regra.tag } : {}),
      },
    })
    await publishEvent(p.companyId, { type: 'conversation:update', conversationId: p.conversationId })
    return { id: existente.id, nova: false, stage: existente.stage }
  }

  const dados: Dados = { ...respostas }
  if (duvidas) dados[CAMPO_DUVIDAS] = juntarDuvidas(undefined, duvidas)
  const criada = await prisma.handoffRequest.create({
    data: {
      companyId: p.companyId,
      funnel: 'eventos',
      stage: ETAPA_INTERESSE,
      ruleId: p.regra?.id ?? null,
      category: p.regra?.name ?? 'Oportunidade',
      tag: p.regra?.tag ?? null,
      clientId: p.clientId,
      conversationId: p.conversationId,
      customerName: p.clienteNome?.slice(0, 200) || null,
      customerPhone: p.clienteTelefone?.slice(0, 40) || null,
      summary: resumo,
      data: dados as Prisma.InputJsonValue,
      origin: 'ia',
      interestAt: new Date(),
    },
    select: { id: true },
  })
  try {
    if (p.regra?.tag) await aplicarEtiqueta(p.companyId, p.conversationId, p.regra.tag)
  } catch (err) {
    console.error('[comercial] falha ao aplicar a etiqueta:', (err as Error)?.message)
  }
  await publishEvent(p.companyId, { type: 'conversation:update', conversationId: p.conversationId })
  return { id: criada.id, nova: true, stage: ETAPA_INTERESSE }
}

export interface ForaDoPerfilInput {
  companyId: string
  conversationId: string
  clientId: string | null
  clienteNome: string | null
  clienteTelefone: string | null
  motivo: string
}

/**
 * Lead fora do perfil: o card em qualificacao vai para "Fora do perfil" (ou
 * nasce la, se a IA desqualificou antes do interesse virar card). Card que ja
 * esta com o especialista NAO muda: quem decide ali e a equipe.
 */
export async function marcarForaDoPerfil(p: ForaDoPerfilInput): Promise<'marcado' | 'com_especialista'> {
  const motivo = p.motivo.trim().slice(0, 500) || 'Fora do perfil'
  const existente = await oportunidadeAberta(p.companyId, p.conversationId, p.clientId)
  if (existente && existente.stage !== ETAPA_INTERESSE) return 'com_especialista'

  const agora = new Date()
  if (existente) {
    await prisma.handoffRequest.update({
      where: { id: existente.id },
      data: {
        stage: ETAPA_FORA_DO_PERFIL,
        closedAt: agora,
        data: { ...dadosDe(existente.data), [CAMPO_MOTIVO_FORA]: motivo } as Prisma.InputJsonValue,
      },
    })
  } else {
    await prisma.handoffRequest.create({
      data: {
        companyId: p.companyId,
        funnel: 'eventos',
        stage: ETAPA_FORA_DO_PERFIL,
        category: 'Fora do perfil',
        clientId: p.clientId,
        conversationId: p.conversationId,
        customerName: p.clienteNome?.slice(0, 200) || null,
        customerPhone: p.clienteTelefone?.slice(0, 40) || null,
        summary: motivo,
        data: { [CAMPO_MOTIVO_FORA]: motivo } as Prisma.InputJsonValue,
        origin: 'ia',
        interestAt: agora,
        closedAt: agora,
      },
    })
  }
  await registrarNota(p.companyId, p.conversationId, `Lead marcado como fora do perfil pela IA.\nMotivo: ${motivo}`)
  await publishEvent(p.companyId, { type: 'conversation:update', conversationId: p.conversationId })
  return 'marcado'
}
