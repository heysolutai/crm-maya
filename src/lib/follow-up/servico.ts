import { prisma } from '@/lib/db'
import { publishEvent } from '@/lib/realtime'
import { motivoIaNaoAtende } from '@/lib/ai/so-um-numero'
import {
  CANAIS_COM_FOLLOW_UP,
  MOTIVOS_FOLLOW_UP as M,
  aplicarVariaveis,
  dentroDoHorario,
  etapasLigadas,
  horariosDasEtapas,
  proximoHorarioPermitido,
  semEtiquetaFollowUp,
  temEtiquetaFollowUp,
} from './regras'

/**
 * Follow-up por etiqueta (v1.86): o que mexe no banco. A regra em si está em
 * ./regras.ts. Nada aqui lança erro para quem chamou: falha de follow-up nunca
 * derruba a gravação da conversa, o webhook ou o robô de envio.
 */

/** O que a tela recebe depois de mexer na etiqueta ou encerrar a conversa. */
export interface RespostaFollowUp {
  acao: 'iniciado' | 'nao_iniciado' | 'parado'
  /** Mensagens agendadas (iniciado). */
  agendadas?: number
  /** Quando sai a primeira, ISO (iniciado). */
  primeira?: string | null
  /** Por que não começou (nao_iniciado). */
  motivo?: string | null
  /** Mensagens que deixaram de sair (parado). */
  canceladas?: number
}

interface ResultadoInicio {
  agendadas: number
  primeira: string | null
  motivo: string | null
}

const naoInicia = (motivo: string): ResultadoInicio => ({ agendadas: 0, primeira: null, motivo })

/**
 * Agenda as etapas ligadas da conexão da conversa, contadas a partir de
 * `agora` (o momento da etiqueta). O que estava pendente na conversa é
 * cancelado antes: colocar a etiqueta de novo recomeça a sequência.
 */
export async function iniciarFollowUp(p: { companyId: string; conversationId: string; agora?: Date }): Promise<ResultadoInicio> {
  const agora = p.agora ?? new Date()
  const conversa = await prisma.conversation.findFirst({
    where: { id: p.conversationId, companyId: p.companyId },
    select: {
      status: true,
      clientId: true,
      inboxId: true,
      client: { select: { phone: true } },
      inbox: { select: { channelType: true, aiAgentId: true } },
    },
  })
  if (!conversa) return naoInicia('Conversa não encontrada.')
  if (conversa.status === 'closed') return naoInicia(M.conversaEncerrada)
  if (!conversa.clientId) return naoInicia(M.semCliente)
  if (!conversa.inboxId || !conversa.inbox) return naoInicia(M.semConexao)
  if (!CANAIS_COM_FOLLOW_UP.includes(conversa.inbox.channelType)) return naoInicia(M.canalSemFollowUp)
  if (!conversa.inbox.aiAgentId) return naoInicia(M.semAgente)

  const agente = await prisma.aiAgent.findFirst({
    where: { id: conversa.inbox.aiAgentId, companyId: p.companyId },
    select: { isActive: true, onlyPhone: true, followUpEnabled: true, followUpStages: true },
  })
  if (!agente) return naoInicia(M.semAgente)
  if (motivoIaNaoAtende(agente, conversa.client?.phone)) {
    return naoInicia(agente.isActive ? M.soNumeroTeste : M.iaDesligada)
  }
  if (!agente.followUpEnabled) return naoInicia(M.desligado)
  const etapas = etapasLigadas(agente.followUpStages)
  if (etapas.length === 0) return naoInicia(M.semEtapas)

  await prisma.followUpJob.updateMany({
    where: { companyId: p.companyId, conversationId: p.conversationId, status: 'pending' },
    data: { status: 'cancelled', errorMessage: M.reiniciado },
  })
  const horarios = horariosDasEtapas(agora, etapas)
  await prisma.followUpJob.createMany({
    data: horarios.map((h) => ({
      companyId: p.companyId,
      conversationId: p.conversationId,
      clientId: conversa.clientId,
      inboxId: conversa.inboxId,
      stageOrder: h.etapa.order,
      scheduledFor: h.quando,
      // Só registro: o texto que sai é o da etapa na hora do envio (ver conferirEnvio).
      messageText: h.etapa.message,
      status: 'pending',
    })),
  })
  return { agendadas: horarios.length, primeira: horarios[0].quando.toISOString(), motivo: null }
}

/** Tira a etiqueta de follow-up da conversa (se tiver) e avisa as telas. */
export async function tirarEtiquetaFollowUp(companyId: string, conversationId: string): Promise<boolean> {
  const conversa = await prisma.conversation.findFirst({
    where: { id: conversationId, companyId },
    select: { tags: true },
  })
  if (!conversa || !temEtiquetaFollowUp(conversa.tags)) return false
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { tags: semEtiquetaFollowUp(conversa.tags) },
  })
  await publishEvent(companyId, { type: 'conversation:update', conversationId })
  return true
}

/** Cancela o que estava agendado na conversa e, se pedir, tira a etiqueta. */
export async function pararFollowUp(p: {
  companyId: string
  conversationId: string
  motivo: string
  tirarEtiqueta: boolean
}): Promise<number> {
  const { count } = await prisma.followUpJob.updateMany({
    where: { companyId: p.companyId, conversationId: p.conversationId, status: 'pending' },
    data: { status: 'cancelled', errorMessage: p.motivo },
  })
  if (p.tirarEtiqueta) await tirarEtiquetaFollowUp(p.companyId, p.conversationId)
  return count
}

/**
 * Chamado pela gravação da conversa (PUT /api/conversations) quando as
 * etiquetas mudam ou a conversa é encerrada. Só uma PESSOA logada inicia o
 * follow-up: etiqueta posta por integração (chave de API, MCP) não agenda nada.
 */
export async function aoAtualizarConversa(p: {
  companyId: string
  conversationId: string
  tagsAntes: string[]
  /** undefined = a gravação não mexeu nas etiquetas. */
  tagsDepois: string[] | undefined
  encerrou: boolean
  porPessoa: boolean
}): Promise<RespostaFollowUp | null> {
  try {
    if (p.encerrou) {
      const tinha = temEtiquetaFollowUp(p.tagsDepois ?? p.tagsAntes)
      const canceladas = await pararFollowUp({
        companyId: p.companyId,
        conversationId: p.conversationId,
        motivo: M.conversaEncerrada,
        tirarEtiqueta: true,
      })
      return tinha || canceladas > 0 ? { acao: 'parado', canceladas } : null
    }
    if (p.tagsDepois === undefined) return null

    const antes = temEtiquetaFollowUp(p.tagsAntes)
    const depois = temEtiquetaFollowUp(p.tagsDepois)
    if (!antes && depois) {
      if (!p.porPessoa) return { acao: 'nao_iniciado', agendadas: 0, primeira: null, motivo: M.porIntegracao }
      const r = await iniciarFollowUp({ companyId: p.companyId, conversationId: p.conversationId })
      return r.motivo ? { acao: 'nao_iniciado', ...r } : { acao: 'iniciado', ...r }
    }
    if (antes && !depois) {
      const canceladas = await pararFollowUp({
        companyId: p.companyId,
        conversationId: p.conversationId,
        motivo: M.etiquetaRetirada,
        tirarEtiqueta: false,
      })
      return { acao: 'parado', canceladas }
    }
    return null
  } catch (err) {
    console.error('[follow-up] falha ao aplicar a etiqueta:', (err as Error)?.message)
    return null
  }
}

/**
 * Mensagem nova do cliente: a sequência (se havia) termina aqui e a etiqueta
 * sai. Nunca agenda nada (antes, TODA mensagem de cliente agendava as etapas).
 */
export async function clienteRespondeu(companyId: string, conversationId: string): Promise<void> {
  try {
    await pararFollowUp({ companyId, conversationId, motivo: M.clienteRespondeu, tirarEtiqueta: true })
  } catch (err) {
    console.error('[follow-up] falha ao encerrar a sequência na resposta do cliente:', (err as Error)?.message)
  }
}

/** Depois de um envio: se não sobrou nada agendado, a sequência terminou e a etiqueta sai. */
export async function encerrarSeTerminou(companyId: string, conversationId: string): Promise<void> {
  try {
    const restantes = await prisma.followUpJob.count({
      where: { companyId, conversationId, status: { in: ['pending', 'processing'] } },
    })
    if (restantes === 0) await tirarEtiquetaFollowUp(companyId, conversationId)
  } catch (err) {
    console.error('[follow-up] falha ao encerrar a sequência:', (err as Error)?.message)
  }
}

export type Conferencia =
  | { texto: string }
  | { adiarPara: Date }
  /** pararSequencia: cancela as outras etapas da conversa também (e tira a etiqueta, se pedir). */
  | { cancelar: string; pararSequencia?: boolean; tirarEtiqueta?: boolean }

/**
 * Confere, NA HORA DO ENVIO, se a etapa ainda deve sair e com qual texto. A
 * configuração ATUAL do agente e a etiqueta da conversa são a fonte da verdade:
 * desligou, tirou a etiqueta, o cliente respondeu ou a conversa fechou, não sai.
 */
export async function conferirEnvio(
  job: { companyId: string; conversationId: string | null; inboxId: string | null; stageOrder: number; createdAt: Date },
  cliente: { firstName: string | null; phone: string | null },
  agora: Date = new Date()
): Promise<Conferencia> {
  if (!job.conversationId) return { cancelar: 'Follow-up sem conversa' }
  if (!job.inboxId) return { cancelar: M.semConexao }

  const inbox = await prisma.inbox.findFirst({
    where: { id: job.inboxId, companyId: job.companyId },
    select: { aiAgentId: true },
  })
  const agente = inbox?.aiAgentId
    ? await prisma.aiAgent.findFirst({
        where: { id: inbox.aiAgentId, companyId: job.companyId },
        select: { isActive: true, onlyPhone: true, followUpEnabled: true, followUpStages: true },
      })
    : null
  if (!agente) return { cancelar: M.semAgente, pararSequencia: true }
  if (!agente.followUpEnabled) return { cancelar: M.desligado, pararSequencia: true }
  if (motivoIaNaoAtende(agente, cliente.phone)) {
    return { cancelar: agente.isActive ? M.soNumeroTeste : M.iaDesligada, pararSequencia: true }
  }
  const etapa = etapasLigadas(agente.followUpStages).find((e) => e.order === job.stageOrder)
  if (!etapa) return { cancelar: `Etapa ${job.stageOrder} removida ou desligada` }

  const conversa = await prisma.conversation.findFirst({
    where: { id: job.conversationId, companyId: job.companyId },
    select: { status: true, tags: true, resumeUrlExpiresAt: true, company: { select: { name: true, tradeName: true } } },
  })
  if (!conversa) return { cancelar: 'Conversa não encontrada' }
  if (conversa.status === 'closed') return { cancelar: M.conversaEncerrada, pararSequencia: true, tirarEtiqueta: true }
  if (!temEtiquetaFollowUp(conversa.tags)) return { cancelar: M.etiquetaRetirada, pararSequencia: true }

  // Cliente escreveu depois que a sequência começou (vale para qualquer canal,
  // inclusive os que não passam pelo webhook que já encerra na hora).
  const resposta = await prisma.message.findFirst({
    where: { conversationId: job.conversationId, senderType: 'client', createdAt: { gt: job.createdAt } },
    select: { id: true },
  })
  if (resposta) return { cancelar: M.clienteRespondeu, pararSequencia: true, tirarEtiqueta: true }

  // Fluxo externo (avaliação) esteve na conversa depois do agendamento: a
  // conversa passou a ser do fluxo. `resumeUrlExpiresAt` não é limpo junto
  // com a url, então continua marcando a janela mesmo depois de vencer.
  if (conversa.resumeUrlExpiresAt && conversa.resumeUrlExpiresAt > job.createdAt) {
    return { cancelar: 'Conversa entrou em fluxo externo (avaliação) depois do agendamento', pararSequencia: true, tirarEtiqueta: true }
  }
  const avaliacao = await prisma.review.findFirst({
    where: { conversationId: job.conversationId, companyId: job.companyId },
    select: { id: true },
  })
  if (avaliacao) return { cancelar: 'Conversa de avaliação', pararSequencia: true, tirarEtiqueta: true }

  if (!dentroDoHorario(agora)) return { adiarPara: proximoHorarioPermitido(agora) }

  return {
    texto: aplicarVariaveis(etapa.message, {
      clienteNome: cliente.firstName,
      clienteTelefone: cliente.phone,
      empresaNome: conversa.company?.tradeName || conversa.company?.name,
      agora,
    }),
  }
}
