import { MOTIVOS } from './motivos'
import { motivoIaNaoAtende } from './so-um-numero'

/**
 * Por que a mensagem do cliente ficou sem destino na fila de entrega ao n8n
 * (nem a avaliacao esperando, nem IA de atendimento). v1.90.
 *
 * Antes a fila gravava sempre "sem fluxo de IA configurado", que a tela trata
 * como PROBLEMA ("fale com o suporte para ligar a IA"). No restaurante que usa
 * so a avaliacao (IA desligada no atendimento), toda mensagem depois da
 * avaliacao virava um problema falso. Agora vale a mesma regra do webhook:
 *   - IA desligada / so para numeros de teste -> motivo normal (a equipe atende);
 *   - numero da equipe (recebe os avisos do CRM) -> motivo normal;
 *   - IA LIGADA e mesmo assim sem destino -> "sem fluxo" (configuracao quebrada).
 *
 * Imports tardios: agente e avisos puxam modulos que importam as filas, que
 * importam os workers (mesmo cuidado de src/lib/avaliacao/ciclo.ts). Nunca lanca.
 */
export async function motivoSemDestino(
  companyId: string,
  conversationId: string,
  telefone: string | null | undefined
): Promise<string> {
  try {
    const { resolverAgenteDaConversa } = await import('@/lib/maestro/agente')
    const agente = await resolverAgenteDaConversa(companyId, conversationId)
    if (agente) {
      const motivo = motivoIaNaoAtende(agente, telefone)
      if (motivo) return motivo
    }
    if (telefone) {
      const { ehNumeroDaEquipe } = await import('@/lib/solicitacoes/avisos')
      if (await ehNumeroDaEquipe(companyId, telefone, agente?.onlyPhone)) return MOTIVOS.NUMERO_DA_EQUIPE
    }
  } catch (err) {
    console.error('[motivo-sem-destino] falha ao ler a IA da conversa:', (err as Error)?.message)
  }
  return MOTIVOS.SEM_FLUXO
}
