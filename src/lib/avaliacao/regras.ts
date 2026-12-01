/**
 * Ciclo da avaliacao (fluxo do n8n) numa conversa: regras puras, sem banco.
 *
 * O n8n e exclusivo da avaliacao e e o unico que manda mensagem pela chave de
 * API do restaurante. Entao mensagem que entra por ela, num restaurante com
 * avaliacao ligada, e avaliacao: o CRM marca a conversa e decide quem responde.
 *
 *   ativa      a avaliacao esta conversando com o cliente. So o fluxo recebe as
 *              mensagens dele; o Maestro fica de fora. Prazo: 24h desde a
 *              ultima atividade do fluxo (Conversation.resumeUrlExpiresAt).
 *   pulada     o cliente estava conversando quando a avaliacao ia comecar: o
 *              CRM nao entregou e ignora o resto do ciclo (24h).
 *   encerrada  acabou (avaliacao salva, fluxo encerrou, prazo, equipe...).
 *
 * Avaliacao salva nao encerra na hora: o fluxo costuma ainda mandar o
 * agradecimento e o link do Google. Fica um fechamento suave de 5 minutos
 * (evaluationEndReason preenchido com a conversa ainda 'ativa').
 */

export const HORAS_DA_AVALIACAO = 24
export const MINUTOS_CONVERSANDO = 60
export const HORAS_DO_PULO = 24
export const MINUTOS_FECHAMENTO_SUAVE = 5
/** Depois de encerrada (salva ou fluxo encerrou), mensagens do fluxo nessa janela ainda sao do mesmo ciclo. */
export const HORAS_MESMO_CICLO = 2
/** Avaliacao que acabou sem nota: o Maestro entende a resposta atrasada por esses dias. */
export const DIAS_RESPOSTA_ATRASADA = 7

const HORA = 60 * 60 * 1000
const MINUTO = 60 * 1000

export type MotivoDoFim =
  | 'avaliacao_salva'
  | 'fluxo_encerrado'
  | 'sem_atividade'
  | 'fluxo_nao_retomou'
  | 'equipe'

export const ROTULO_DO_FIM: Record<MotivoDoFim, string> = {
  avaliacao_salva: 'avaliação salva',
  fluxo_encerrado: 'o fluxo encerrou',
  sem_atividade: `${HORAS_DA_AVALIACAO} horas sem atividade`,
  fluxo_nao_retomou: 'o fluxo não voltou a responder',
  equipe: 'encerrada pela equipe',
}

export interface CamposDaAvaliacao {
  evaluationStatus: string | null
  evaluationStartedAt: Date | null
  evaluationEndedAt: Date | null
  evaluationEndReason: string | null
  resumeUrl: string | null
  resumeUrlExpiresAt: Date | null
}

export type EstadoDaAvaliacao =
  /** O fluxo e dono da conversa agora. */
  | 'ativa'
  /** Ciclo pulado (cliente estava conversando) ou encerrado pela equipe: nada do fluxo sai. */
  | 'bloqueada'
  /** Encerrou ha pouco (salva/fluxo encerrou): mensagens do fluxo ainda saem, sem travar o Maestro. */
  | 'recem_encerrada'
  /** Janela antiga do n8n sem o ciclo marcado (antes desta versao): segue como era. */
  | 'legado'
  /** Nada em andamento. */
  | 'livre'

export function estadoDaAvaliacao(c: CamposDaAvaliacao, agora: Date = new Date()): EstadoDaAvaliacao {
  const t = agora.getTime()
  const prazo = c.resumeUrlExpiresAt?.getTime() ?? null
  const inicio = c.evaluationStartedAt?.getTime() ?? null

  if (c.evaluationStatus === 'ativa') {
    if (prazo !== null && prazo > t) return 'ativa'
    // Prazo vencido e a varredura ainda nao fechou: ja nao segura ninguem.
    return c.evaluationEndReason && c.evaluationEndReason !== 'equipe' ? 'recem_encerrada' : 'livre'
  }
  if (c.evaluationStatus === 'pulada') {
    return inicio !== null && t - inicio < HORAS_DO_PULO * HORA ? 'bloqueada' : 'livre'
  }
  if (c.evaluationStatus === 'encerrada') {
    if (c.evaluationEndReason === 'equipe') {
      return inicio !== null && t - inicio < HORAS_DA_AVALIACAO * HORA ? 'bloqueada' : 'livre'
    }
    const fim = c.evaluationEndedAt?.getTime() ?? null
    if (fim !== null && t - fim < HORAS_MESMO_CICLO * HORA) return 'recem_encerrada'
    return 'livre'
  }
  // Sem ciclo marcado, mas com a janela do n8n aberta (registrada antes desta versao).
  if (prazo !== null && prazo > t) return 'legado'
  return 'livre'
}

/** O fluxo e dono da conversa (ativa ou janela antiga): o Maestro e o atendimento ficam de fora. */
export function avaliacaoSegura(estado: EstadoDaAvaliacao): boolean {
  return estado === 'ativa' || estado === 'legado'
}

export interface SinaisDeConversa {
  /** Ultima mensagem da conversa (de qualquer um). */
  ultimaMensagemEm: Date | null
  status: string
  transferredTo: string | null
  /** IA pausada agora para o cliente (por alguem da equipe ou pelo sistema). */
  iaPausada: boolean
}

/**
 * O cliente esta conversando agora? Mensagem nos ultimos 60 minutos, ou a
 * conversa esta com a equipe (pendente, com atendente ou com a IA pausada).
 */
export function estaConversando(s: SinaisDeConversa, agora: Date = new Date()): boolean {
  if (s.status === 'pending' || s.transferredTo || s.iaPausada) return true
  if (!s.ultimaMensagemEm) return false
  return agora.getTime() - s.ultimaMensagemEm.getTime() < MINUTOS_CONVERSANDO * MINUTO
}

/** O que fazer com uma mensagem que o fluxo pediu para enviar. */
export type DecisaoDoEnvio =
  | { acao: 'enviar'; inicia: boolean; estende: boolean }
  | { acao: 'pular'; inicia: boolean; motivo: 'cliente_em_atendimento' | 'ciclo_pulado' | 'encerrada_pela_equipe' }

export function decidirEnvio(c: CamposDaAvaliacao, conversando: boolean, agora: Date = new Date()): DecisaoDoEnvio {
  const estado = estadoDaAvaliacao(c, agora)
  if (estado === 'ativa') {
    // Fechamento suave (avaliacao salva): o agradecimento sai, mas nao estica o prazo.
    return { acao: 'enviar', inicia: false, estende: !c.evaluationEndReason }
  }
  if (estado === 'bloqueada') {
    return { acao: 'pular', inicia: false, motivo: c.evaluationStatus === 'pulada' ? 'ciclo_pulado' : 'encerrada_pela_equipe' }
  }
  if (estado === 'recem_encerrada') return { acao: 'enviar', inicia: false, estende: false }
  if (estado === 'legado') return { acao: 'enviar', inicia: true, estende: true }
  // Livre: comeca um ciclo novo, se o cliente nao estiver no meio de uma conversa.
  return conversando
    ? { acao: 'pular', inicia: true, motivo: 'cliente_em_atendimento' }
    : { acao: 'enviar', inicia: true, estende: true }
}

/** O fluxo avisou que esta esperando a resposta (resume_url). O que vale. */
export type DecisaoDaEspera = 'ignorar' | 'registrar' | 'reabrir' | 'iniciar'

export function decidirEspera(c: CamposDaAvaliacao, agora: Date = new Date()): DecisaoDaEspera {
  const estado = estadoDaAvaliacao(c, agora)
  if (estado === 'bloqueada') return 'ignorar'
  if (estado === 'ativa') return c.evaluationEndReason ? 'reabrir' : 'registrar'
  if (estado === 'recem_encerrada') return 'reabrir'
  return 'iniciar'
}

/** Prazo novo: nunca encurta o que ja vale. */
export function prazoEstendido(atual: Date | null, horas: number, agora: Date = new Date()): Date {
  const novo = agora.getTime() + horas * HORA
  return new Date(Math.max(novo, atual?.getTime() ?? 0))
}

export function prazoDoFechamentoSuave(atual: Date | null, agora: Date = new Date()): Date {
  const suave = agora.getTime() + MINUTOS_FECHAMENTO_SUAVE * MINUTO
  return new Date(Math.min(suave, atual?.getTime() ?? suave))
}

/** Nota de 1 a 5 vira o sentimento, como na rota de avaliacoes. */
export function sentimentoDaNota(nota: number): 'positivo' | 'neutro' | 'negativo' {
  return nota >= 4 ? 'positivo' : nota === 3 ? 'neutro' : 'negativo'
}

/**
 * A conversa teve uma avaliacao que acabou sem nota (o cliente nao respondeu a
 * tempo)? Se sim, o Maestro recebe o aviso e pode salvar a nota atrasada.
 */
export function temAvaliacaoSemResposta(
  c: Pick<CamposDaAvaliacao, 'evaluationStatus' | 'evaluationStartedAt' | 'evaluationEndedAt' | 'evaluationEndReason'> & {
    resumeUrlExpiresAt?: Date | null
  },
  avaliacaoSalvaNoCiclo: boolean,
  agora: Date = new Date()
): boolean {
  if (avaliacaoSalvaNoCiclo || !c.evaluationStartedAt) return false
  const venceuSemFechar = c.evaluationStatus === 'ativa' && !!c.resumeUrlExpiresAt && c.resumeUrlExpiresAt <= agora
  const encerrou = c.evaluationStatus === 'encerrada' && c.evaluationEndReason !== 'equipe'
  if (!venceuSemFechar && !encerrou) return false
  const fim = (c.evaluationEndedAt ?? c.resumeUrlExpiresAt ?? c.evaluationStartedAt).getTime()
  return agora.getTime() - fim < DIAS_RESPOSTA_ATRASADA * 24 * HORA
}
