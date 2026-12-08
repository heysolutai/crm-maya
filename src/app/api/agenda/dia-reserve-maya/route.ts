import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { diaFechadoNoReserveMaya } from '@/lib/reserve-maya/calendario'

/**
 * GET /api/agenda/dia-reserve-maya?data=AAAA-MM-DD (v1.101)
 *
 * O formulário da Agenda pergunta, assim que a data é escolhida, se ela está
 * fechada no Reserve Maya (para avisar antes de salvar). Usa o mês guardado
 * (barato); a conferência que vale é a do salvar, direta. Calendário
 * desligado ou fora do ar: { fechado: false }.
 */

const dataSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })
    const data = dataSchema.safeParse(req.nextUrl.searchParams.get('data') ?? '')
    if (!data.success) return NextResponse.json({ error: 'Data inválida (use AAAA-MM-DD).' }, { status: 400 })
    const fechado = await diaFechadoNoReserveMaya(auth.companyId, data.data, { fresco: false })
    return NextResponse.json({ fechado: !!fechado, motivo: fechado?.motivo ?? null })
  } catch (error) {
    return handleApiError(error, 'Erro ao conferir o dia no Reserve Maya')
  }
}
