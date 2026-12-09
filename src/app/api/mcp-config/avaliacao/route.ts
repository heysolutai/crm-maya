import { NextRequest, NextResponse } from 'next/server'
import { alterarAvaliacao, alterarAvaliacaoSchema, verAvaliacao } from '@/lib/mcp-crm/configuracao'
import { autorizar, dadosInvalidos, responderErro } from '@/lib/mcp-crm/rota'

/**
 * Módulo de avaliação pelo MCP (v1.106): os textos e os links do fluxo de
 * avaliação, os mesmos da tela Avaliações › Configurações (o n8n lê em
 * /api/evaluation-config, no mesmo formato de sempre).
 *   GET  -> textos, links, versão e, só para leitura, se o módulo está ligado,
 *           hora do envio, conexão, espera e resumo semanal
 *   POST { versao, motivo, simular?, confirmar_avisos?, mudancas } -> só o que muda
 *        ("" ou null limpa); sem simular=false devolve a prévia com os avisos.
 */

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    return NextResponse.json(await verAvaliacao(r.companyId))
  } catch (error) {
    return responderErro(error, 'Erro ao ler a configuração da avaliação')
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const parsed = alterarAvaliacaoSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    return NextResponse.json(await alterarAvaliacao(r.companyId, parsed.data))
  } catch (error) {
    return responderErro(error, 'Erro ao alterar a configuração da avaliação')
  }
}
