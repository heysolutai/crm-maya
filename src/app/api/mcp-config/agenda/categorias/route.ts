import { NextRequest, NextResponse } from 'next/server'
import { alterarCategoria, alterarCategoriaSchema, categoriasDaCasa } from '@/lib/agenda/servico'
import { autorizar, dadosInvalidos, responderErro, semAgendaNoComercial } from '@/lib/mcp-crm/rota'

/**
 * Categorias da Agenda da casa pelo MCP (Hermes).
 *   GET  -> padrao (entrada, rodizio, atracao, observacao) e as do restaurante
 *   POST { motivo, simular?, alteracao: { acao: criar|renomear|apagar, ... } }
 */

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    return NextResponse.json({ categorias: await categoriasDaCasa(r.companyId) })
  } catch (error) {
    return responderErro(error, 'Erro ao listar as categorias da agenda')
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const parsed = alterarCategoriaSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    return NextResponse.json(await alterarCategoria(r.companyId, parsed.data, 'mcp'))
  } catch (error) {
    return responderErro(error, 'Erro ao alterar a categoria da agenda')
  }
}
