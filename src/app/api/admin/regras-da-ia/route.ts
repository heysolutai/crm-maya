import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { regrasGlobaisDaIA, TIPOS_DAS_REGRAS, type TipoDasRegras } from '@/lib/maestro/regras-globais'

/**
 * Regras globais da IA da plataforma (v1.113): o que vale para todas as
 * empresas de um tipo, montado pelo mesmo código do atendimento. Só leitura.
 * Super-admin (tela Regras da IA) ou o MCP do super-admin (Hermes).
 *   GET ?tipo=restaurante_reserve_maya | restaurante | comercial
 */

const tipoSchema = z.enum(TIPOS_DAS_REGRAS.map((t) => t.valor) as [TipoDasRegras, ...TipoDasRegras[]])

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    let permitido = !!auth.viaMcpAdmin || !!auth.isSuperAdmin
    if (!permitido && auth.agentId) {
      permitido = !!(await prisma.userRole.findFirst({ where: { userId: auth.agentId, role: 'super_admin' }, select: { id: true } }))
    }
    if (!permitido) return NextResponse.json({ error: 'Acesso negado' }, { status: 403 })

    const tipo = tipoSchema.safeParse(req.nextUrl.searchParams.get('tipo') ?? 'restaurante_reserve_maya')
    if (!tipo.success) {
      return NextResponse.json({ error: `Tipo inválido. Use: ${TIPOS_DAS_REGRAS.map((t) => t.valor).join(', ')}.` }, { status: 400 })
    }
    return NextResponse.json({ ...regrasGlobaisDaIA(tipo.data), tipos: TIPOS_DAS_REGRAS })
  } catch (error) {
    return handleApiError(error, 'Erro ao montar as regras globais da IA')
  }
}
