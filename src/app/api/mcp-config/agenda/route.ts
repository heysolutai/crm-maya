import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { alterarAgenda, alterarAgendaSchema, listarAgenda } from '@/lib/agenda/servico'
import { autorizar, dadosInvalidos, responderErro, semAgendaNoComercial } from '@/lib/mcp-crm/rota'

/**
 * Agenda da casa pelo MCP (Hermes).
 *   GET ?categoria=&de=&ate=&vencidas=1 -> regras (id, versao, quando, texto, nota) e categorias
 *   POST { motivo, simular?, confirmar_avisos?, operacoes: [...] } -> cria, edita ou remove (em
 *        lote, todas ou nenhuma); sem simular=false so devolve a previa (com os avisos de cada
 *        regra). Gravar com aviso exige confirmar_avisos=true.
 */

const filtrosSchema = z.object({
  categoria: z.string().trim().max(60).optional(),
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use AAAA-MM-DD').optional(),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use AAAA-MM-DD').optional(),
  vencidas: z.enum(['0', '1']).optional(),
})

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const sp = req.nextUrl.searchParams
    const parsed = filtrosSchema.safeParse({
      categoria: sp.get('categoria') ?? undefined,
      de: sp.get('de') ?? undefined,
      ate: sp.get('ate') ?? undefined,
      vencidas: sp.get('vencidas') ?? undefined,
    })
    if (!parsed.success) return dadosInvalidos(parsed.error)
    const f = parsed.data
    return NextResponse.json(
      await listarAgenda(r.companyId, { categoria: f.categoria, de: f.de, ate: f.ate, incluirVencidas: f.vencidas === '1' })
    )
  } catch (error) {
    return responderErro(error, 'Erro ao listar a agenda')
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const parsed = alterarAgendaSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    return NextResponse.json(await alterarAgenda(r.companyId, parsed.data, 'mcp'))
  } catch (error) {
    return responderErro(error, 'Erro ao alterar a agenda')
  }
}
