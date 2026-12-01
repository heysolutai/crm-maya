import { prisma } from '@/lib/db'
import { publishEvent } from '@/lib/realtime'
import { isAiPausedNow } from '@/lib/ai/pause'
import {
  HORAS_DA_AVALIACAO,
  ROTULO_DO_FIM,
  decidirEnvio,
  decidirEspera,
  estadoDaAvaliacao,
  estaConversando,
  prazoDoFechamentoSuave,
  prazoEstendido,
  temAvaliacaoSemResposta,
  type CamposDaAvaliacao,
  type EstadoDaAvaliacao,
  type MotivoDoFim,
} from './regras'

/**
 * Ciclo da avaliacao no banco (regras em ./regras.ts).
 *
 * Quem chama:
 *   - envio pela chave de API (n8n): prepararEnvioDaAvaliacao, antes de mandar;
 *   - o n8n avisando que espera a resposta: registrarEsperaDaAvaliacao;
 *   - o n8n encerrando o fluxo (resume_url null): encerrarAvaliacao;
 *   - avaliacao salva (POST /api/reviews): avaliacaoSalva;
 *   - varredura de minuto em minuto: finalizarAvaliacoesVencidas;
 *   - botao "Encerrar avaliacao" da conversa: encerrarAvaliacao(..., 'equipe').
 * Ao encerrar, a mensagem do cliente que ficou sem resposta vai para o Maestro.
 */

const SELECT_CICLO = {
  id: true,
  status: true,
  transferredTo: true,
  resumeUrl: true,
  resumeUrlExpiresAt: true,
  evaluationStatus: true,
  evaluationStartedAt: true,
  evaluationEndedAt: true,
  evaluationEndReason: true,
  client: { select: { aiPaused: true, aiPausedUntil: true } },
} as const

function campos(c: CamposDaAvaliacao): CamposDaAvaliacao {
  return {
    evaluationStatus: c.evaluationStatus,
    evaluationStartedAt: c.evaluationStartedAt,
    evaluationEndedAt: c.evaluationEndedAt,
    evaluationEndReason: c.evaluationEndReason,
    resumeUrl: c.resumeUrl,
    resumeUrlExpiresAt: c.resumeUrlExpiresAt,
  }
}

/** Modulo de avaliacao ligado no restaurante (o n8n so avalia quem esta ligado). */
export async function avaliacaoLigada(companyId: string): Promise<boolean> {
  const s = await prisma.reviewSettings.findUnique({ where: { companyId }, select: { enabled: true } })
  return !!s?.enabled
}

async function avisarTela(companyId: string, conversationId: string): Promise<void> {
  await publishEvent(companyId, { type: 'conversation:update', conversationId })
}

async function notaNaConversa(companyId: string, conversationId: string, note: string): Promise<void> {
  try {
    const nota = await prisma.conversationNote.create({
      data: { companyId, conversationId, createdBy: null, note },
      include: { creator: { select: { fullName: true, avatarUrl: true } } },
    })
    await publishEvent(companyId, { type: 'note:new', conversationId, note: nota })
  } catch (err) {
    console.error('[avaliacao] falha ao registrar a nota:', (err as Error)?.message)
  }
}

export interface ResultadoDoEnvio {
  enviar: boolean
  motivo?: string
}

/**
 * O fluxo (chave de API) quer mandar uma mensagem. Comeca o ciclo, estica o
 * prazo, ou pula: cliente conversando agora nao recebe a avaliacao (fica uma
 * nota na conversa e o Maestro segue com ele). Nunca lanca: na duvida, envia.
 */
export async function prepararEnvioDaAvaliacao(companyId: string, conversationId: string): Promise<ResultadoDoEnvio> {
  try {
    if (!(await avaliacaoLigada(companyId))) return { enviar: true }

    // Duas tentativas: se dois envios chegam juntos, so um comeca o ciclo e o
    // outro relê e segue como "ciclo ativo" (nunca vira "pulada" por causa do primeiro).
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const conv = await prisma.conversation.findFirst({ where: { id: conversationId, companyId }, select: SELECT_CICLO })
      if (!conv) return { enviar: true }
      const agora = new Date()
      const ultima = await prisma.message.findFirst({
        where: { conversationId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      })
      const conversando = estaConversando(
        {
          ultimaMensagemEm: ultima?.createdAt ?? null,
          status: conv.status,
          transferredTo: conv.transferredTo,
          iaPausada: isAiPausedNow(conv.client, agora),
        },
        agora
      )
      const d = decidirEnvio(campos(conv), conversando, agora)
      // Janela aberta antes desta versao: o fluxo ja espera resposta; nao mexe na espera.
      const legado = estadoDaAvaliacao(campos(conv), agora) === 'legado'

      if (!d.inicia) {
        if (d.acao === 'enviar' && d.estende) {
          await prisma.conversation.updateMany({
            where: { id: conversationId, companyId, evaluationStatus: 'ativa' },
            data: { resumeUrlExpiresAt: prazoEstendido(conv.resumeUrlExpiresAt, HORAS_DA_AVALIACAO, agora) },
          })
        }
        return d.acao === 'enviar' ? { enviar: true } : { enviar: false, motivo: d.motivo }
      }

      // Comeco de ciclo: so grava se ninguem mexeu desde a leitura.
      const ganhou = await prisma.conversation.updateMany({
        where: {
          id: conversationId,
          companyId,
          evaluationStatus: conv.evaluationStatus,
          evaluationStartedAt: conv.evaluationStartedAt,
        },
        data:
          d.acao === 'enviar'
            ? {
                evaluationStatus: 'ativa',
                evaluationStartedAt: agora,
                evaluationEndedAt: null,
                evaluationEndReason: null,
                // Espera velha de outro ciclo nao pode receber a resposta deste.
                ...(legado ? {} : { resumeUrl: null }),
                resumeUrlExpiresAt: prazoEstendido(legado ? conv.resumeUrlExpiresAt : null, HORAS_DA_AVALIACAO, agora),
              }
            : {
                evaluationStatus: 'pulada',
                evaluationStartedAt: agora,
                evaluationEndedAt: null,
                evaluationEndReason: null,
              },
      })
      if (ganhou.count === 0) continue

      await avisarTela(companyId, conversationId)
      if (d.acao === 'pular') {
        await notaNaConversa(
          companyId,
          conversationId,
          'Avaliação não enviada: o cliente estava conversando com o restaurante (ou com a equipe) na hora. ' +
            'A IA de atendimento segue com ele normalmente.'
        )
        console.log(`[avaliacao] ciclo pulado na conversa ${conversationId}: cliente em atendimento`)
        return { enviar: false, motivo: d.motivo }
      }
      console.log(`[avaliacao] ciclo iniciado na conversa ${conversationId}`)
      return { enviar: true }
    }
    return { enviar: true }
  } catch (err) {
    console.error('[avaliacao] falha ao preparar o envio (segue enviando):', (err as Error)?.message)
    return { enviar: true }
  }
}

export interface ResultadoDaEspera {
  /** true = nao grava a espera (ciclo pulado ou encerrado pela equipe). */
  ignorar: boolean
  /** Prazo a gravar junto com a resume_url (sem ele, a rota usa o de sempre). */
  prazo?: Date
}

/**
 * O fluxo avisou que espera a resposta do cliente (resume_url). Ciclo pulado
 * ou encerrado pela equipe: ignora. Senao a avaliacao fica (ou volta a ficar)
 * ativa, com o prazo que nunca encurta. Nunca lanca.
 */
export async function registrarEsperaDaAvaliacao(
  companyId: string,
  conversationId: string,
  ttlSegundos: number
): Promise<ResultadoDaEspera> {
  try {
    if (!(await avaliacaoLigada(companyId))) return { ignorar: false }
    const conv = await prisma.conversation.findFirst({ where: { id: conversationId, companyId }, select: SELECT_CICLO })
    if (!conv) return { ignorar: false }
    const agora = new Date()
    const decisao = decidirEspera(campos(conv), agora)
    if (decisao === 'ignorar') {
      console.log(`[avaliacao] espera ignorada na conversa ${conversationId}: ciclo pulado ou encerrado pela equipe`)
      return { ignorar: true }
    }
    const horas = ttlSegundos / 3600
    if (decisao === 'registrar') return { ignorar: false, prazo: prazoEstendido(conv.resumeUrlExpiresAt, horas, agora) }

    const prazo = prazoEstendido(decisao === 'reabrir' ? conv.resumeUrlExpiresAt : null, horas, agora)
    await prisma.conversation.updateMany({
      where: { id: conversationId, companyId },
      data: {
        evaluationStatus: 'ativa',
        ...(decisao === 'iniciar' ? { evaluationStartedAt: agora } : {}),
        evaluationEndedAt: null,
        evaluationEndReason: null,
      },
    })
    await avisarTela(companyId, conversationId)
    return { ignorar: false, prazo }
  } catch (err) {
    console.error('[avaliacao] falha ao registrar a espera (segue como antes):', (err as Error)?.message)
    return { ignorar: false }
  }
}

/**
 * Encerra a avaliacao agora: o Maestro volta para o cliente na hora, e a
 * mensagem dele que ficou sem resposta vai para o Maestro. Devolve se havia
 * avaliacao em andamento. Nunca lanca.
 */
export async function encerrarAvaliacao(companyId: string, conversationId: string, motivo: MotivoDoFim): Promise<boolean> {
  try {
    const agora = new Date()
    const r = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        companyId,
        OR: [
          { evaluationStatus: 'ativa' },
          // Janela antiga do n8n, sem o ciclo marcado.
          { evaluationStatus: null, resumeUrlExpiresAt: { gt: agora } },
        ],
      },
      data: {
        evaluationStatus: 'encerrada',
        evaluationEndedAt: agora,
        evaluationEndReason: motivo,
        resumeUrl: null,
        resumeUrlExpiresAt: agora,
      },
    })
    if (!r.count) return false
    console.log(`[avaliacao] encerrada na conversa ${conversationId}: ${ROTULO_DO_FIM[motivo]}`)
    await avisarTela(companyId, conversationId)
    await entregarPendentesAoMaestro(companyId, conversationId)
    return true
  } catch (err) {
    console.error('[avaliacao] falha ao encerrar:', (err as Error)?.message)
    return false
  }
}

/**
 * O fluxo salvou a avaliacao: fechamento suave. A conversa ainda fica com o
 * fluxo por alguns minutos (agradecimento, link do Google). Se ele voltar a
 * esperar resposta, reabre; senao, a varredura encerra no prazo. Nunca lanca.
 */
export async function avaliacaoSalva(companyId: string, conversationId: string | null, clientId: string | null): Promise<void> {
  try {
    const agora = new Date()
    const emAndamento = {
      OR: [{ evaluationStatus: 'ativa' }, { evaluationStatus: null, resumeUrlExpiresAt: { gt: agora } }],
    }
    const conv = conversationId
      ? await prisma.conversation.findFirst({
          where: { id: conversationId, companyId, ...emAndamento },
          select: { id: true, resumeUrlExpiresAt: true, evaluationStartedAt: true },
        })
      : clientId
        ? await prisma.conversation.findFirst({
            where: { clientId, companyId, ...emAndamento },
            orderBy: { updatedAt: 'desc' },
            select: { id: true, resumeUrlExpiresAt: true, evaluationStartedAt: true },
          })
        : null
    if (!conv) return
    await prisma.conversation.update({
      where: { id: conv.id },
      data: {
        evaluationStatus: 'ativa',
        evaluationStartedAt: conv.evaluationStartedAt ?? agora,
        evaluationEndReason: 'avaliacao_salva',
        resumeUrlExpiresAt: prazoDoFechamentoSuave(conv.resumeUrlExpiresAt, agora),
      },
    })
    await avisarTela(companyId, conv.id)
  } catch (err) {
    console.error('[avaliacao] falha no fechamento apos salvar:', (err as Error)?.message)
  }
}

/** Varredura (cron de minuto em minuto): fecha o que passou do prazo. Nunca lanca. */
export async function finalizarAvaliacoesVencidas(): Promise<number> {
  try {
    const agora = new Date()
    const vencidas = await prisma.conversation.findMany({
      where: { evaluationStatus: 'ativa', resumeUrlExpiresAt: { lte: agora } },
      select: { id: true, companyId: true, evaluationEndReason: true, resumeUrlExpiresAt: true },
      take: 200,
    })
    let fechadas = 0
    for (const c of vencidas) {
      const motivo = (c.evaluationEndReason as MotivoDoFim | null) ?? 'sem_atividade'
      const r = await prisma.conversation.updateMany({
        where: { id: c.id, evaluationStatus: 'ativa', resumeUrlExpiresAt: { lte: agora } },
        data: {
          evaluationStatus: 'encerrada',
          evaluationEndedAt: c.resumeUrlExpiresAt ?? agora,
          evaluationEndReason: motivo,
          resumeUrl: null,
        },
      })
      if (!r.count) continue
      fechadas++
      await avisarTela(c.companyId, c.id)
      await entregarPendentesAoMaestro(c.companyId, c.id)
    }
    if (fechadas) console.log(`[avaliacao] ${fechadas} avaliacao(oes) encerrada(s) pelo prazo`)
    return fechadas
  } catch (err) {
    console.error('[avaliacao] falha na varredura:', (err as Error)?.message)
    return 0
  }
}

/**
 * A ultima mensagem da conversa e do cliente e nao foi para o fluxo? Vai para
 * o Maestro (se ele atende esse WhatsApp). Assim nada fica sem resposta quando
 * a avaliacao acaba no meio. Nunca lanca.
 */
export async function entregarPendentesAoMaestro(companyId: string, conversationId: string): Promise<void> {
  try {
    const ultima = await prisma.message.findFirst({
      where: { conversationId, conversation: { companyId } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, senderType: true, createdAt: true, metadata: true },
    })
    if (!ultima || ultima.senderType !== 'client') return
    if (Date.now() - ultima.createdAt.getTime() > HORAS_DA_AVALIACAO * 60 * 60 * 1000) return
    const meta = (ultima.metadata ?? {}) as Record<string, unknown>
    if (meta.n8n_enviado_em) return

    // Import tardio: despacho importa as filas, que importam os workers.
    const { resolverAgenteDaConversa } = await import('@/lib/maestro/agente')
    const agente = await resolverAgenteDaConversa(companyId, conversationId)
    if (!agente || agente.engine !== 'maestro' || !agente.isActive) return
    const { despacharParaIA } = await import('@/lib/maestro/despacho')
    await despacharParaIA({ companyId, conversationId, messageId: ultima.id, doCliente: true, destino: 'maestro' })
    console.log(`[avaliacao] mensagem ${ultima.id} entregue ao Maestro apos o fim da avaliacao`)
  } catch (err) {
    console.error('[avaliacao] falha ao entregar ao Maestro:', (err as Error)?.message)
  }
}

/** Estado da avaliacao de uma conversa (para quem roteia as mensagens do cliente). */
export async function estadoDaAvaliacaoDaConversa(companyId: string, conversationId: string): Promise<EstadoDaAvaliacao> {
  const conv = await prisma.conversation.findFirst({ where: { id: conversationId, companyId }, select: SELECT_CICLO })
  return conv ? estadoDaAvaliacao(campos(conv)) : 'livre'
}

export interface AvaliacaoAtrasada {
  /** Quando a pesquisa foi enviada. */
  enviadaEm: Date
  linkGoogle: string | null
  linkTripadvisor: string | null
}

/**
 * A conversa teve uma avaliacao que acabou sem nota (ultimos 7 dias)? O
 * Maestro recebe o aviso e a ferramenta para salvar a nota atrasada. Nunca lanca.
 */
export async function avaliacaoAtrasadaDaConversa(companyId: string, conversationId: string): Promise<AvaliacaoAtrasada | null> {
  try {
    const [conv, ajustes] = await Promise.all([
      prisma.conversation.findFirst({
        where: { id: conversationId, companyId },
        select: {
          evaluationStatus: true,
          evaluationStartedAt: true,
          evaluationEndedAt: true,
          evaluationEndReason: true,
          resumeUrlExpiresAt: true,
        },
      }),
      prisma.reviewSettings.findUnique({ where: { companyId }, select: { enabled: true, googleUrl: true, tripadvisorUrl: true } }),
    ])
    if (!conv?.evaluationStartedAt || !ajustes?.enabled) return null
    const salva = await prisma.review.findFirst({
      where: { companyId, conversationId, createdAt: { gte: conv.evaluationStartedAt } },
      select: { id: true },
    })
    if (!temAvaliacaoSemResposta(conv, !!salva)) return null
    return {
      enviadaEm: conv.evaluationStartedAt,
      linkGoogle: ajustes.googleUrl?.trim() || null,
      linkTripadvisor: ajustes.tripadvisorUrl?.trim() || null,
    }
  } catch (err) {
    console.error('[avaliacao] falha ao ler a avaliacao atrasada:', (err as Error)?.message)
    return null
  }
}
