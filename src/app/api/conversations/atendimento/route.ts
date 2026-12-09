import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import {
  contarPorAtendimento,
  lerQueryDaLista,
  MAX_CONTAGEM,
  montarFiltroDaLista,
  SELECT_DO_ATENDIMENTO,
} from '@/lib/conversas/filtro-da-lista'

/**
 * Quantas conversas em cada "quem atende" (v1.112): Com a IA, Aguardando
 * equipe, Com a equipe, Avaliação e Encerradas. Usa os mesmos filtros da
 * lista (período, conexão, departamento, responsável, busca, etiquetas e a
 * visibilidade de cada pessoa), menos o próprio status.
 *   GET ?inboxId=&departmentId=&assignedTo=&startDate=&search=&tag=
 */
export async function GET(req: NextRequest) {
  try {
    const { companyId, agentId, isSuperAdmin } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })

    const parsed = lerQueryDaLista(req.nextUrl.searchParams)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Parametros invalidos', details: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const where = await montarFiltroDaLista(parsed.data, { companyId, agentId, isSuperAdmin }, { semStatus: true })
    const linhas = await prisma.conversation.findMany({
      where,
      select: SELECT_DO_ATENDIMENTO,
      orderBy: { updatedAt: 'desc' },
      take: MAX_CONTAGEM,
    })
    const contagem = contarPorAtendimento(linhas)
    return NextResponse.json({
      ...contagem,
      abertas: contagem.ia + contagem.aguardando + contagem.equipe + contagem.avaliacao,
      /** true = passou do teto: os números são das conversas mais recentes. */
      parcial: linhas.length >= MAX_CONTAGEM,
    })
  } catch (error) {
    return handleApiError(error, 'Erro ao contar as conversas')
  }
}
