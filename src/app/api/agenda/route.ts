import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticate } from '@/lib/api/auth'
import { podeConfigurarIA } from '@/lib/api/company-admin'
import { handleApiError } from '@/lib/api/errors'
import { prisma } from '@/lib/db'
import { enabledNativeNames } from '@/lib/ai-tools/native'
import { alterarAgenda, ErroAgenda, listarAgenda, mesDaAgenda, operacaoAgendaSchema } from '@/lib/agenda/servico'
import { calendarioNaTela, diaFechadoNoReserveMaya } from '@/lib/reserve-maya/calendario'

/**
 * Agenda da casa (tela do restaurante).
 *   GET  ?mes=AAAA-MM -> o mes resolvido (calendario), as regras (todas, com as
 *        encerradas marcadas), as categorias e se a IA ja consulta a agenda
 *   POST { operacao } -> cria, edita ou remove UMA regra (so o administrador).
 *        Mesmas regras do MCP: conflito na mesma categoria e tipo e recusado.
 */

const mesSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês inválido (use AAAA-MM).')
const postSchema = z.object({ operacao: operacaoAgendaSchema })

/** Frase da recusa sem o prefixo do lote ("Nada foi gravado. operação 1: "). */
function fraseDaRecusa(msg: string): string {
  return msg.replace(/^Nada foi gravado\.\s*/, '').replace(/operação \d+:\s*/g, '').replace(/ \| /g, '; ')
}

export async function GET(req: NextRequest) {
  // authenticate lanca AuthError sem sessao: dentro do try, vira 401 (handleApiError).
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })
    const mes = mesSchema.safeParse(req.nextUrl.searchParams.get('mes') ?? '')
    if (!mes.success) return NextResponse.json({ error: 'Mês inválido (use AAAA-MM).' }, { status: 400 })
    const [calendario, lista, empresa, reserveMaya] = await Promise.all([
      mesDaAgenda(auth.companyId, mes.data),
      listarAgenda(auth.companyId, { incluirVencidas: true }),
      prisma.company.findFirst({ where: { id: auth.companyId }, select: { settings: true } }),
      // v1.99: o calendario oficial (dias fechados, horarios), lido do Reserve Maya.
      calendarioNaTela(auth.companyId, mes.data),
    ])
    return NextResponse.json({
      ...calendario,
      reserveMaya,
      regras: lista.regras,
      categorias: lista.categorias,
      // A IA so usa a agenda com consultar_agenda ligada (Agente de IA > Ferramentas).
      iaConsulta: enabledNativeNames(empresa?.settings).includes('consultar_agenda'),
    })
  } catch (error) {
    if (error instanceof ErroAgenda) return NextResponse.json({ error: error.message }, { status: error.status })
    return handleApiError(error, 'Erro ao carregar a agenda')
  }
}

export async function POST(req: NextRequest) {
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
    // A tela mostra os avisos (horário, fechado, vaga...) enquanto o dono digita: salvar já é a confirmação.
    const r = await alterarAgenda(
      auth.companyId,
      { motivo: 'Alterado na tela Agenda da Casa', simular: false, confirmar_avisos: true, operacoes: [parsed.data.operacao] },
      'tela'
    )
    // v1.99: programacao num dia fechado no Reserve Maya grava, mas avisa (a IA nao a informa).
    const passo = r.passos[0] ?? null
    const depois = passo?.depois
    const fechado =
      depois?.tipo === 'data' && depois.inicio && depois.textoCliente.trim() ? await diaFechadoNoReserveMaya(auth.companyId, depois.inicio) : null
    const avisoReserveMaya = fechado
      ? `Este dia está fechado no Reserve Maya${fechado.motivo ? ` (${fechado.motivo})` : ''}. A IA não vai informar esta programação enquanto ele estiver fechado.`
      : null
    return NextResponse.json(passo ? { ...passo, ...(avisoReserveMaya ? { avisoReserveMaya } : {}) } : null, {
      status: parsed.data.operacao.acao === 'criar' ? 201 : 200,
    })
  } catch (error) {
    if (error instanceof ErroAgenda) return NextResponse.json({ error: fraseDaRecusa(error.message) }, { status: error.status })
    return handleApiError(error, 'Erro ao alterar a agenda')
  }
}
