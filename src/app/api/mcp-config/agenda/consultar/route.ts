import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { consultarAgendaParaIA } from '@/lib/agenda/servico'
import { autorizar, dadosInvalidos, responderErro, semAgendaNoComercial } from '@/lib/mcp-crm/rota'
import { restauranteDaEmpresa } from '@/lib/reserve-maya/calendario'

/**
 * O que a IA recebe de consultar_agenda numa data (auditoria do Hermes).
 *   GET ?data=AAAA-MM-DD  ou  ?inicio=&fim= (ate 60 dias, como o Maestro)
 *
 * v1.105: com o calendario do Reserve Maya do restaurante, igual a IA: dia
 * fechado la vence a programacao do Chat e o evento especial entra no dia.
 */

const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use AAAA-MM-DD').optional()
const querySchema = z.object({ data, inicio: data, fim: data })

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const sp = req.nextUrl.searchParams
    const parsed = querySchema.safeParse({
      data: sp.get('data') ?? undefined,
      inicio: sp.get('inicio') ?? undefined,
      fim: sp.get('fim') ?? undefined,
    })
    if (!parsed.success) return dadosInvalidos(parsed.error)
    const q = parsed.data
    const restaurante = await restauranteDaEmpresa(r.companyId)
    const resposta = await consultarAgendaParaIA(
      r.companyId,
      { data: q.data, data_inicio: q.inicio, data_fim: q.fim },
      new Date(),
      'maestro',
      restaurante
    )
    return NextResponse.json({
      ok: resposta.ok,
      paraIA: resposta.result,
      dias: resposta.dias ?? [],
      reserveMaya: resposta.reserveMaya ?? { fechados: {}, eventos: {} },
    })
  } catch (error) {
    return responderErro(error, 'Erro ao consultar a agenda')
  }
}
