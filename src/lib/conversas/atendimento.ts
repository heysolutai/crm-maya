/**
 * Quem está atendendo a conversa agora (v1.112): uma regra só para o selo da
 * lista, o filtro e a contagem. Arquivo puro (sem banco): roda no navegador e
 * no servidor.
 *
 *   encerrada   conversa fechada;
 *   avaliacao   o fluxo de avaliação (n8n) está conversando;
 *   equipe      um atendente assumiu (transferida a alguém) ou alguém da
 *               equipe pausou a IA para conversar (pelo painel ou pelo celular);
 *   aguardando  ninguém da equipe assumiu e a IA não está respondendo: a IA
 *               passou para a equipe (pausa automática), está pausada, desligada
 *               na conexão ou ligada só para números de teste. É a fila que
 *               pede ação;
 *   ia          a IA está respondendo.
 *
 * A ordem acima é a precedência: uma conversa fechada é "encerrada" mesmo com
 * a IA pausada, por exemplo.
 */

export type EstadoAtendimento = 'ia' | 'aguardando' | 'equipe' | 'avaliacao' | 'encerrada'

/** A IA da conexão responde este cliente? (calculado no servidor; vem pronto na lista) */
export type IaDaConexao = 'ligada' | 'desligada' | 'fora_do_teste'

export interface DadosDoAtendimento {
  status: string | null | undefined
  /** Atribuída a alguém da equipe (transferredTo). */
  transferida: boolean
  /** Avaliação (n8n) conversando: evaluationStatus 'ativa'. */
  avaliacaoAtiva: boolean
  /** Sem valor = ligada (conversa nova que chegou pelo tempo real, antes de recarregar). */
  iaDaConexao?: IaDaConexao | null
  pausa?: { pausada: boolean | null | undefined; ate: string | Date | null | undefined; por: string | null | undefined } | null
}

export interface Atendimento {
  estado: EstadoAtendimento
  /** Por quê, em uma frase curta (null quando o selo já diz tudo). */
  motivo: string | null
  /** Até quando a pausa vale (ISO), quando é por pausa com prazo. */
  pausadaAte: string | null
}

/** Pausas que o próprio sistema faz (a IA transferiu, limite de mensagens...): não é alguém da equipe atendendo. */
const PAUSA_AUTOMATICA = new Set(['ai', 'system'])

export function pausadaAgora(p: DadosDoAtendimento['pausa'], agora: number = Date.now()): boolean {
  if (!p?.pausada) return false
  if (!p.ate) return true
  const ate = new Date(p.ate).getTime()
  return Number.isNaN(ate) ? true : ate > agora
}

export function quemAtende(d: DadosDoAtendimento, agora: number = Date.now()): Atendimento {
  if (d.status === 'closed') return { estado: 'encerrada', motivo: null, pausadaAte: null }
  if (d.avaliacaoAtiva) return { estado: 'avaliacao', motivo: 'O fluxo de avaliação está conversando', pausadaAte: null }
  if (d.transferida) return { estado: 'equipe', motivo: null, pausadaAte: null }

  const pausada = pausadaAgora(d.pausa, agora)
  const pausadaAte = pausada && d.pausa?.ate ? new Date(d.pausa.ate).toISOString() : null
  const por = d.pausa?.por ?? null
  if (pausada && por && !PAUSA_AUTOMATICA.has(por)) {
    return { estado: 'equipe', motivo: por === 'phone' ? 'Respondida pelo celular' : 'A equipe pausou a IA', pausadaAte }
  }
  if (d.iaDaConexao === 'desligada') return { estado: 'aguardando', motivo: 'IA desligada nesta conexão', pausadaAte: null }
  if (d.iaDaConexao === 'fora_do_teste') return { estado: 'aguardando', motivo: 'IA ligada só para números de teste', pausadaAte: null }
  if (pausada) {
    return { estado: 'aguardando', motivo: d.status === 'pending' ? 'A IA passou para a equipe' : 'IA pausada', pausadaAte }
  }
  return { estado: 'ia', motivo: null, pausadaAte: null }
}

export const ROTULO_ATENDIMENTO: Record<EstadoAtendimento, string> = {
  ia: 'Com a IA',
  aguardando: 'Aguardando equipe',
  equipe: 'Com a equipe',
  avaliacao: 'Avaliação',
  encerrada: 'Encerrada',
}

export const ESTADOS_ATENDIMENTO: EstadoAtendimento[] = ['ia', 'aguardando', 'equipe', 'avaliacao', 'encerrada']

export function ehEstadoAtendimento(v: unknown): v is EstadoAtendimento {
  return typeof v === 'string' && (ESTADOS_ATENDIMENTO as string[]).includes(v)
}
