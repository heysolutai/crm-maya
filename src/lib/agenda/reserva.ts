import { prisma } from '@/lib/db'
import { enabledNativeNames } from '@/lib/ai-tools/native'
import { papelDe } from '@/lib/ai-tools/roteiro'
import { blocoDaReserva, dataValida } from './regras'
import { diaDaAgenda, type FormatoDaConsulta } from './servico'
import { blocoDaReservaN8n } from './texto-n8n'

/**
 * Programacao do dia junto da confirmacao de reserva: quando a criacao de
 * reserva confirma e a casa usa a Agenda (consultar_agenda ligada), o proprio
 * sistema cola no fim do resultado o que vale naquele dia. A IA conta uma
 * unica vez, sem precisar de outra busca (e sem poder esquecer).
 *
 * O texto do sistema de reservas nao muda: so ganha o bloco embaixo. Qualquer
 * falha aqui devolve o resultado como veio (a reserva nunca e afetada).
 * O n8n recebe o bloco congelado da v1.77 (texto-n8n.ts).
 */

/** A resposta e de reserva confirmada? JSON do MCP: success/confirmation_text. Texto livre (HTTP): ok ja diz. */
function reservaConfirmada(texto: string): boolean {
  try {
    const j: unknown = JSON.parse(texto)
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      const o = j as Record<string, unknown>
      if (o.success === false || o.ok === false) return false
      return (typeof o.confirmation_text === 'string' && o.confirmation_text.trim() !== '') || o.success === true
    }
  } catch {
    // texto livre
  }
  return true
}

/** A data da reserva nos argumentos (o nome varia por sistema: date, data, reservation_date...). */
function dataDaReserva(args: Record<string, unknown>): string | null {
  const chaves = Object.keys(args)
  const chave = chaves.find((k) => /^(date|data|dia)$/i.test(k)) ?? chaves.find((k) => /date|data/i.test(k))
  const v = chave ? args[chave] : null
  return dataValida(v) ? v : null
}

export async function comProgramacaoDoDia<T extends { ok: boolean; result: string }>(
  companyId: string,
  tool: { name: string; source?: 'native' | 'integration'; mcp?: { toolName: string } | null },
  args: Record<string, unknown>,
  r: T,
  formato: FormatoDaConsulta = 'maestro'
): Promise<T> {
  try {
    if (!r.ok) return r
    if (papelDe({ name: tool.name, source: tool.source, mcp: tool.mcp ? { toolName: tool.mcp.toolName } : undefined }) !== 'criar') return r
    if (!reservaConfirmada(r.result)) return r
    const data = dataDaReserva(args)
    if (!data) return r
    const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
    if (!enabledNativeNames(empresa?.settings).includes('consultar_agenda')) return r
    const dia = await diaDaAgenda(companyId, data)
    const bloco = formato === 'n8n' ? blocoDaReservaN8n(dia) : blocoDaReserva(dia)
    return bloco ? { ...r, result: `${r.result}${bloco}` } : r
  } catch (err) {
    console.error('[agenda] falha ao juntar a programação na reserva:', (err as Error)?.message)
    return r
  }
}
