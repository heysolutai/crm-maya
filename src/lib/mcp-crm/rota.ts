import { NextRequest, NextResponse } from 'next/server'
import type { z } from 'zod'
import { authenticate } from '@/lib/api/auth'
import { isCompanyAdmin } from '@/lib/api/company-admin'
import { handleApiError } from '@/lib/api/errors'
import { ErroConfig } from './configuracao'
import { ErroAgenda } from '@/lib/agenda/servico'
import { tipoDaEmpresa } from '@/lib/tipoNegocio.server'

/**
 * Guarda das rotas /api/mcp-config (configuracao que o MCP do Hermes altera).
 *
 * Ler: qualquer chamada autenticada do restaurante (sessao, chave de API, MCP).
 * Escrever: so o MCP do super-admin (token completo, pelo loopback) ou o admin
 * do restaurante logado. A chave de API do restaurante (n8n) NAO escreve aqui.
 */
export async function autorizar(
  req: NextRequest,
  escrita: boolean
): Promise<{ companyId: string } | { erro: NextResponse }> {
  const auth = await authenticate(req)
  if (!auth.companyId) return { erro: NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 }) }
  if (escrita && !auth.viaMcpAdmin && !(await isCompanyAdmin(auth))) {
    return {
      erro: NextResponse.json(
        { error: 'Só o MCP do super-admin ou o administrador do restaurante altera esta configuração.' },
        { status: 403 }
      ),
    }
  }
  return { companyId: auth.companyId }
}

/** Erros de validacao numa frase so (o Hermes le e corrige). */
export function dadosInvalidos(error: z.ZodError): NextResponse {
  const problemas = error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
  return NextResponse.json({ error: `Dados invalidos. ${problemas.join(' | ')}` }, { status: 400 })
}

/** ErroConfig/ErroAgenda trazem frase nossa (pode ir pro cliente); o resto vira erro generico. */
export function responderErro(error: unknown, contexto: string): NextResponse {
  if (error instanceof ErroConfig || error instanceof ErroAgenda) return NextResponse.json({ error: error.message }, { status: error.status })
  return handleApiError(error, contexto)
}

/**
 * A Agenda da casa (o que vale em cada data) e do restaurante: no tipo
 * Comercial ela nao existe, e as rotas de agenda do MCP recusam (null = segue).
 */
export async function semAgendaNoComercial(companyId: string): Promise<NextResponse | null> {
  if ((await tipoDaEmpresa(companyId)) !== 'comercial') return null
  return NextResponse.json(
    {
      error:
        'A Agenda da Casa não existe para empresas do tipo Comercial (SDR). Informações gerais vão na base de conhecimento (alterar_base_conhecimento); quando qualificar e encaminhar, na qualificação (alterar_qualificacao) e nas regras (alterar_regra).',
    },
    { status: 409 }
  )
}
