import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticate } from '@/lib/api/auth'
import { podeConfigurarIA } from '@/lib/api/company-admin'
import { handleApiError } from '@/lib/api/errors'
import { alteracaoCategoriaSchema, alterarCategoria, ErroAgenda } from '@/lib/agenda/servico'

/**
 * Categorias proprias da Agenda da casa (tela). So o administrador.
 *   POST { alteracao: { acao: criar|renomear|apagar, ... } }
 */

const postSchema = z.object({ alteracao: alteracaoCategoriaSchema })

export async function POST(req: NextRequest) {
  // authenticate lanca AuthError sem sessao: dentro do try, vira 401 (handleApiError).
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })
    if (!(await podeConfigurarIA(auth))) {
      return NextResponse.json({ error: 'Só o administrador (ou o gerente liberado) altera a agenda.' }, { status: 403 })
    }
    const parsed = postSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Dados inválidos', details: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const r = await alterarCategoria(
      auth.companyId,
      { motivo: 'Alterado na tela Agenda da Casa', simular: false, alteracao: parsed.data.alteracao },
      'tela'
    )
    return NextResponse.json(r, { status: r.acao === 'criar' ? 201 : 200 })
  } catch (error) {
    if (error instanceof ErroAgenda) return NextResponse.json({ error: error.message }, { status: error.status })
    return handleApiError(error, 'Erro ao alterar a categoria')
  }
}
