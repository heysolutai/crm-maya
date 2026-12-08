import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { alterarPersonalidade, alterarPersonalidadeSchema, verPersonalidade } from '@/lib/mcp-crm/configuracao'
import { autorizar, dadosInvalidos, responderErro } from '@/lib/mcp-crm/rota'
import { tipoDaEmpresa } from '@/lib/tipoNegocio.server'

/**
 * Personalidade do agente pelo MCP (v1.105): o jeito de falar da IA, igual à
 * aba Personalidade (restaurante e Comercial).
 *   GET  ?agente_id=   -> escolhas, versão, "como hoje" (tom e tamanho do modo simples) e opções
 *   POST { agente_id, versao, motivo, simular?, mudancas } -> só o que muda (null = "Não definir");
 *        sem simular=false devolve a prévia. Histórico e desfazer como o resto.
 */

const querySchema = z.object({ agente_id: z.string().uuid() })

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const parsed = querySchema.safeParse({ agente_id: req.nextUrl.searchParams.get('agente_id') ?? undefined })
    if (!parsed.success) return dadosInvalidos(parsed.error)
    return NextResponse.json(await verPersonalidade(r.companyId, parsed.data.agente_id))
  } catch (error) {
    return responderErro(error, 'Erro ao ler a personalidade')
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const parsed = alterarPersonalidadeSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    return NextResponse.json(await alterarPersonalidade(r.companyId, parsed.data, await tipoDaEmpresa(r.companyId)))
  } catch (error) {
    return responderErro(error, 'Erro ao alterar a personalidade')
  }
}
