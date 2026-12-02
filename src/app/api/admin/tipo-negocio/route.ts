import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { TIPO_COMERCIAL, tipoNegocio } from '@/lib/tipoNegocio'

/**
 * Tipo de negocio da empresa (Restaurante / Comercial): SO o super-admin.
 *
 * Trocar o tipo:
 *   - grava Company.settings.segment ("comercial"; restaurante = sem a chave,
 *     como todas as empresas que ja existiam);
 *   - volta as ferramentas nativas ao padrao do novo tipo (as listas sao
 *     diferentes: no Comercial o funil e uma chave so);
 *   - se a empresa ainda NAO tem nenhum card no CRM, troca as regras de
 *     encaminhamento pelas padrao do novo tipo (recriadas na proxima leitura).
 *     Com cards, as regras ficam como estao (a equipe ajusta na tela).
 */

const patchSchema = z.object({
  companyId: z.string().uuid(),
  tipo: z.enum(['restaurante', 'comercial']),
})

function comoObjeto(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Acesso negado' }, { status: 403 })
    const parsed = z.string().uuid().safeParse(req.nextUrl.searchParams.get('companyId'))
    if (!parsed.success) return NextResponse.json({ error: 'companyId invalido' }, { status: 400 })

    const company = await prisma.company.findUnique({ where: { id: parsed.data }, select: { id: true, settings: true } })
    if (!company) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 404 })

    const cards = await prisma.handoffRequest.count({ where: { companyId: company.id } })
    return NextResponse.json({ companyId: company.id, tipo: tipoNegocio(company.settings), temCards: cards > 0 })
  } catch (error) {
    return handleApiError(error, 'Erro ao consultar o tipo de negocio')
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Acesso negado' }, { status: 403 })
    const validation = patchSchema.safeParse(await req.json())
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Dados invalidos', details: validation.error.flatten().fieldErrors },
        { status: 400 }
      )
    }
    const { companyId, tipo } = validation.data

    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true, settings: true } })
    if (!company) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 404 })

    const atual = tipoNegocio(company.settings)
    if (atual === tipo) return NextResponse.json({ companyId, tipo, mudou: false, regrasTrocadas: false })

    const settings = { ...comoObjeto(company.settings) }
    if (tipo === 'comercial') settings.segment = TIPO_COMERCIAL
    else delete settings.segment
    delete settings.ai_native_tools

    const cards = await prisma.handoffRequest.count({ where: { companyId } })
    const trocarRegras = cards === 0

    await prisma.$transaction([
      prisma.company.update({ where: { id: companyId }, data: { settings: settings as Prisma.InputJsonValue } }),
      // Sem cards: as regras padrao do novo tipo nascem na proxima leitura (garantirRegras).
      ...(trocarRegras ? [prisma.handoffRule.deleteMany({ where: { companyId } })] : []),
    ])

    return NextResponse.json({ companyId, tipo, mudou: true, regrasTrocadas: trocarRegras })
  } catch (error) {
    return handleApiError(error, 'Erro ao trocar o tipo de negocio')
  }
}
