import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { getSystemSettingFresh } from '@/lib/system-settings'
import { publishEvent } from '@/lib/realtime'
import { assinaturaValida, CHAVE_SEGREDO_AVISO, comPrazo, esquecerCalendario, registrarAviso } from '@/lib/reserve-maya/calendario'

/**
 * Aviso de mudança do calendário do Reserve Maya (v1.99).
 *
 * O aviso não traz os dias: só diz qual restaurante e quais datas mudaram. O
 * Chat apaga os meses guardados dessas datas (lib/reserve-maya/calendario.ts)
 * e avisa as telas abertas da Agenda; na próxima vez que alguém precisar, o
 * Chat consulta o Reserve Maya de novo. Nada do aviso vira dado do calendário:
 * só fica anotado o último aviso aceito ou recusado (o teste do Sistema mostra).
 *
 * Segurança: sem segredo configurado, recusa (503); sem assinatura ou com
 * assinatura errada, recusa (401). HMAC-SHA256 do corpo bruto, comparação em
 * tempo constante. Responde rápido (o Reserve Maya espera até 2 s).
 */

const avisoSchema = z.object({
  evento: z.string().max(80).optional(),
  restaurante_id: z.string().trim().min(1).max(120),
  nome_restaurante: z.string().max(200).optional(),
  datas_afetadas: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(1000).optional(),
})

export async function POST(req: NextRequest) {
  const segredo = await getSystemSettingFresh(CHAVE_SEGREDO_AVISO)
  if (!segredo) return NextResponse.json({ error: 'Webhook nao configurado' }, { status: 503 })

  const corpo = await req.text()
  if (!req.headers.get('x-maya-signature')) return NextResponse.json({ error: 'Assinatura ausente' }, { status: 401 })
  if (!assinaturaValida(segredo, corpo, req.headers.get('x-maya-signature'))) {
    // Anotado para o teste do Sistema mostrar "segredo diferente" (no maximo 1 s de espera).
    await comPrazo(registrarAviso('recusado', { evento: 'assinatura_invalida' }), 1000)
    return NextResponse.json({ error: 'Assinatura invalida' }, { status: 401 })
  }

  try {
    let json: unknown
    try {
      json = JSON.parse(corpo)
    } catch {
      return NextResponse.json({ error: 'Dados invalidos' }, { status: 400 })
    }
    const aviso = avisoSchema.safeParse(json)
    if (!aviso.success) return NextResponse.json({ error: 'Dados invalidos', details: aviso.error.flatten().fieldErrors }, { status: 400 })

    const { restaurante_id, nome_restaurante, evento, datas_afetadas = [] } = aviso.data
    // Sem datas = mudança sem data final (ex.: horário semanal): todos os meses do restaurante.
    // Com prazo: o Reserve Maya espera ate 2 s; Redis lento nao pode prender o aviso.
    await comPrazo(esquecerCalendario(restaurante_id, datas_afetadas), 1200)
    await comPrazo(registrarAviso('aceito', { restaurante: restaurante_id, nome: nome_restaurante ?? null, evento: evento ?? null }), 300)

    // Telas abertas da Agenda das empresas ligadas a esse restaurante recarregam.
    const conexoes = await prisma.inbox.findMany({
      where: { channelConfig: { path: ['restaurantId'], equals: restaurante_id } },
      select: { companyId: true },
    })
    for (const companyId of new Set(conexoes.map((c) => c.companyId))) {
      await publishEvent(companyId, { type: 'agenda:atualizada' }).catch(() => {})
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[webhooks/calendar-sync] falha ao processar o aviso:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Erro interno do servidor' }, { status: 500 })
  }
}
