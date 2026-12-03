import type { RespostaFollowUp } from './servico'
import { diaEHora } from './regras'

/**
 * O aviso que o atendente vê ao colocar ou tirar a etiqueta "Follow-up" (ou ao
 * encerrar a conversa): o que foi agendado, por que não foi, ou o que deixou
 * de sair. null = nada a dizer além do aviso normal da etiqueta.
 */
export function avisoDoFollowUp(
  f: RespostaFollowUp | null | undefined
): { title: string; description?: string } | null {
  if (!f) return null
  if (f.acao === 'iniciado') {
    const n = f.agendadas ?? 0
    const primeira = f.primeira ? ` A primeira sai ${diaEHora(new Date(f.primeira))}.` : ''
    return {
      title: 'Follow-up agendado',
      description: `${n} ${n === 1 ? 'mensagem' : 'mensagens'}.${primeira} Se o cliente responder, a sequência para sozinha.`,
    }
  }
  if (f.acao === 'nao_iniciado') {
    return {
      title: 'Etiqueta adicionada, mas o follow-up não foi agendado',
      description: f.motivo ?? undefined,
    }
  }
  const n = f.canceladas ?? 0
  if (n === 0) return null
  return {
    title: 'Follow-up cancelado',
    description: `${n} ${n === 1 ? 'mensagem agendada não será enviada' : 'mensagens agendadas não serão enviadas'}.`,
  }
}
