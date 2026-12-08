import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  alterarAgenda,
  alterarAgendaSchema,
  ErroAgenda,
  listarAgenda,
  recusaPorDiaFechado,
  type PassoAgenda,
} from '@/lib/agenda/servico'
import { hojeNaCasa, proximasDatas, rotuloDoDia } from '@/lib/agenda/regras'
import { autorizar, dadosInvalidos, responderErro, semAgendaNoComercial } from '@/lib/mcp-crm/rota'

/**
 * Agenda da casa pelo MCP (Hermes).
 *   GET ?categoria=&de=&ate=&vencidas=1 -> regras (id, versao, quando, texto, nota) e categorias
 *   POST { motivo, simular?, confirmar_avisos?, operacoes: [...] } -> cria, edita ou remove (em
 *        lote, todas ou nenhuma); sem simular=false so devolve a previa (com os avisos de cada
 *        regra). Gravar com aviso exige confirmar_avisos=true.
 *        v1.105: como na tela, data fechada no Reserve Maya nao recebe programacao (409, ja
 *        na previa); regra de toda semana ou de periodo vem com as proximas datas em que vale.
 */

/** As próximas datas em que a regra vale (só semanal e período: conferência da prévia). */
function comProximasDatas(p: PassoAgenda, hoje: string): PassoAgenda & { proximas?: string[] } {
  if (!p.depois || p.depois.tipo === 'data' || !p.depois.ativa) return p
  const datas = proximasDatas(p.depois, hoje, 4)
  return datas.length ? { ...p, proximas: datas.map(rotuloDoDia) } : p
}

const filtrosSchema = z.object({
  categoria: z.string().trim().max(60).optional(),
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use AAAA-MM-DD').optional(),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use AAAA-MM-DD').optional(),
  vencidas: z.enum(['0', '1']).optional(),
})

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const sp = req.nextUrl.searchParams
    const parsed = filtrosSchema.safeParse({
      categoria: sp.get('categoria') ?? undefined,
      de: sp.get('de') ?? undefined,
      ate: sp.get('ate') ?? undefined,
      vencidas: sp.get('vencidas') ?? undefined,
    })
    if (!parsed.success) return dadosInvalidos(parsed.error)
    const f = parsed.data
    return NextResponse.json(
      await listarAgenda(r.companyId, { categoria: f.categoria, de: f.de, ate: f.ate, incluirVencidas: f.vencidas === '1' })
    )
  } catch (error) {
    return responderErro(error, 'Erro ao listar a agenda')
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const semAgenda = await semAgendaNoComercial(r.companyId)
    if (semAgenda) return semAgenda
    const parsed = alterarAgendaSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    const entrada = parsed.data
    // A prévia confere tudo (inclusive o choque de assunto); depois, o calendário
    // do Reserve Maya. Só então grava (Reserve Maya fora do ar: grava, como na tela).
    const previa = await alterarAgenda(r.companyId, { ...entrada, simular: true }, 'mcp')
    const recusa = await recusaPorDiaFechado(r.companyId, previa.passos)
    if (recusa) throw new ErroAgenda(recusa, 409)
    const resultado = entrada.simular ? previa : await alterarAgenda(r.companyId, entrada, 'mcp')
    const hoje = hojeNaCasa()
    return NextResponse.json({ ...resultado, passos: resultado.passos.map((p) => comProximasDatas(p, hoje)) })
  } catch (error) {
    return responderErro(error, 'Erro ao alterar a agenda')
  }
}
