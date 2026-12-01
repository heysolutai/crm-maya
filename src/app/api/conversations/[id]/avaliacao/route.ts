import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { encerrarAvaliacao } from '@/lib/avaliacao/ciclo'

/**
 * POST: a equipe encerra a avaliacao (n8n) da conversa. O cliente volta para
 * a IA principal na hora, e o resto do ciclo do fluxo nao sai para ele.
 * So quem esta logado (a chave de API e o proprio fluxo).
 */

type Ctx = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, { params }: Ctx) {
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    if (!auth.agentId) return NextResponse.json({ error: 'Apenas a equipe pode encerrar a avaliacao' }, { status: 403 })

    const { id } = await params
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Nao encontrado' }, { status: 404 })

    // IDOR: so conversa deste restaurante.
    const conversa = await prisma.conversation.findFirst({ where: { id, companyId: auth.companyId }, select: { id: true } })
    if (!conversa) return NextResponse.json({ error: 'Nao encontrado' }, { status: 404 })

    const encerrada = await encerrarAvaliacao(auth.companyId, conversa.id, 'equipe')
    return NextResponse.json({ success: true, encerrada })
  } catch (error) {
    return handleApiError(error, 'Erro ao encerrar a avaliacao')
  }
}
