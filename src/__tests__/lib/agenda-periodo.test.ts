/**
 * v1.96 - Agenda da casa pelo Maestro: período de até 60 dias (era 7).
 *
 *  - uma data só nunca teve limite de distância (continua assim);
 *  - período: até 60 dias no Maestro; o n8n segue com 7 (definição e limite);
 *  - até 7 dias a resposta é a mesma de sempre (todos os dias, inclusive vazios);
 *  - acima de 7, só os dias com programação, com a contagem dos outros.
 */

const mockRegras = jest.fn()
const mockCategorias = jest.fn()
jest.mock('@/lib/db', () => ({
  get prisma() {
    return { agendaRule: { findMany: mockRegras }, agendaCategory: { findMany: mockCategorias } }
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))

import { consultarAgendaParaIA } from '@/lib/agenda/servico'
import { MAX_DIAS_CONSULTA, MAX_DIAS_CONSULTA_N8N, respostaDaConsulta, resolverDia, somarDias, type RegraAgenda } from '@/lib/agenda/regras'
import { consultarAgenda } from '@/lib/ai-tools/agenda'
import { NATIVE_TOOLS } from '@/lib/ai-tools/native'
import { toFunctions, type ResolvedTool } from '@/lib/ai-tools/registry'

// Segunda, 07/12/2026, 10h em Brasília.
const AGORA = new Date('2026-12-07T13:00:00Z')

/** DJ toda sexta (linha do banco). */
const djDeSexta = {
  id: 'r-dj',
  category: 'atracao',
  kind: 'semanal',
  startDate: null,
  endDate: null,
  weekdays: [5],
  clientText: 'DJ Fulano a partir das 20h',
  internalNote: null,
  isActive: true,
  updatedAt: new Date('2026-11-01T00:00:00Z'),
}

beforeEach(() => {
  jest.clearAllMocks()
  mockRegras.mockResolvedValue([djDeSexta])
  mockCategorias.mockResolvedValue([])
})

describe('limite do período', () => {
  it('Maestro: 60 dias passam; 61 não', async () => {
    const ok = await consultarAgendaParaIA('c1', { data_inicio: '2026-12-07', data_fim: somarDias('2026-12-07', 59) }, AGORA)
    expect(ok.ok).toBe(true)
    expect(ok.dias).toHaveLength(60)

    const longo = await consultarAgendaParaIA('c1', { data_inicio: '2026-12-07', data_fim: somarDias('2026-12-07', 60) }, AGORA)
    expect(longo.ok).toBe(false)
    expect(longo.result).toBe('Período longo demais (no máximo 60 dias). Pergunte ao cliente qual data ou semana interessa.')
  })

  it('n8n: continua com 7 dias, mesma mensagem de antes', async () => {
    const sete = await consultarAgendaParaIA('c1', { data_inicio: '2026-12-07', data_fim: '2026-12-13' }, AGORA, 'n8n')
    expect(sete.ok).toBe(true)
    const oito = await consultarAgendaParaIA('c1', { data_inicio: '2026-12-07', data_fim: '2026-12-14' }, AGORA, 'n8n')
    expect(oito.ok).toBe(false)
    expect(oito.result).toBe('Período longo demais (no máximo 7 dias). Pergunte ao cliente qual data ou semana interessa.')
  })

  it('uma data só, longe: continua sem limite de distância', async () => {
    const r = await consultarAgendaParaIA('c1', { data: '2027-06-04' }, AGORA)
    expect(r.ok).toBe(true)
    expect(r.dias?.[0].itens[0].texto).toBe('DJ Fulano a partir das 20h') // 04/06/2027 é sexta
  })

  it('a ferramenta do Maestro roda com o limite novo; a do n8n, com o antigo', async () => {
    const ctx = { empresa: { id: 'c1' } } as Parameters<typeof consultarAgenda.run>[0]
    const args = { data_inicio: '2026-12-07', data_fim: '2027-01-20' }
    expect((await consultarAgenda.run(ctx, args)).ok).toBe(true)
    expect((await consultarAgenda.run({ ...ctx, n8n: true }, args)).ok).toBe(false)
  })
})

describe('resposta do período longo', () => {
  const regra: RegraAgenda = {
    id: 'r-dj', categoria: 'atracao', tipo: 'semanal', inicio: null, fim: null, diasSemana: [5],
    textoCliente: 'DJ Fulano a partir das 20h', notaInterna: 'cachê pago na hora', ativa: true, atualizadaEm: '2026-11-01T00:00:00.000Z',
  }
  const dias = (inicio: string, n: number, regras: RegraAgenda[] = [regra]) =>
    Array.from({ length: n }, (_, i) => resolverDia(regras, somarDias(inicio, i), []))

  it('até 7 dias: igual a sempre (todos os dias, inclusive os vazios)', () => {
    const r = JSON.parse(respostaDaConsulta(dias('2026-12-07', 7)))
    expect(r.dias).toHaveLength(7)
    expect(r.periodo).toBeUndefined()
    expect(r.instruction).toContain('Nos dias sem itens (segunda-feira, 07/12,')
  })

  it('60 dias: só as sextas vão, com a contagem dos outros e o pedido de não mandar tudo', () => {
    const r = JSON.parse(respostaDaConsulta(dias('2026-12-07', 60)))
    expect(r.dias.map((d: { date_label: string }) => d.date_label.split(',')[0])).toEqual(Array(r.dias.length).fill('sexta-feira'))
    expect(r.dias).toHaveLength(8) // 11/12 a 29/01 (05/02 já fica fora)
    expect(r.periodo).toEqual({ inicio: '2026-12-07', fim: '2027-02-04', dias_no_periodo: 60, dias_com_programacao: 8 })
    expect(r.dias[0]).toEqual({
      date: '2026-12-11',
      date_label: 'sexta-feira, 11/12',
      itens: [{ categoria: 'atracao', nome_categoria: 'atracao', texto: 'DJ Fulano a partir das 20h' }],
      nota_interna_NAO_DIZER_AO_CLIENTE: ['cachê pago na hora'],
    })
    expect(r.instruction).toContain('Período de segunda-feira, 07/12 a quinta-feira, 04/02')
    expect(r.instruction).toContain('Nas outras 52 datas do período não há programação especial')
    expect(r.instruction).toContain('cite as mais próximas e pergunte se ele quer saber de outra data')
    expect(r.instruction).toContain('Nunca diga ao cliente o que vier em nota_interna_NAO_DIZER_AO_CLIENTE.')
  })

  it('período longo sem nada: frase de sem programação, citando o período', () => {
    const r = respostaDaConsulta(dias('2026-12-07', 30, []))
    expect(r).toContain('Não há programação especial para o período de segunda-feira, 07/12 a terça-feira, 05/01.')
  })
})

describe('o que o modelo recebe como definição da ferramenta', () => {
  const resolvidas: ResolvedTool[] = NATIVE_TOOLS.map((t) => ({
    name: t.name, label: t.label, description: t.description, promptHint: t.promptHint,
    parameters: t.parameters, isWrite: t.isWrite, source: 'native', native: t,
  }))
  const agendaDe = (defs: ReturnType<typeof toFunctions>) => JSON.stringify(defs.find((d) => JSON.stringify(d).includes('consultar_agenda')))

  it('Maestro: até 60 dias', () => {
    expect(MAX_DIAS_CONSULTA).toBe(60)
    const def = agendaDe(toFunctions(resolvidas))
    expect(def).toContain('um período de até 60 dias (data_inicio e data_fim)')
    expect(def).toContain('Início de um período (até 60 dias)')
    expect(def).not.toContain('7 dias')
  })

  it('n8n: a definição de antes, intacta (até 7 dias)', () => {
    expect(MAX_DIAS_CONSULTA_N8N).toBe(7)
    const def = agendaDe(toFunctions(resolvidas, { n8n: true }))
    expect(def).toContain(
      'Consulta a Agenda da casa: o que vale numa data (valor de entrada ou de rodízio, atração, DJ, banda, observação do dia). ' +
        'Informe a data que o cliente disse (data, AAAA-MM-DD) ou um período de até 7 dias (data_inicio e data_fim). ' +
        'Não serve para horário, vaga, dia fechado ou reserva: isso é do sistema de reservas.'
    )
    expect(def).toContain('Início de um período (até 7 dias)')
    expect(def).not.toContain('60 dias')
  })

  it('as outras ferramentas são iguais para os dois motores', () => {
    const outras = (defs: ReturnType<typeof toFunctions>) => defs.filter((d) => !JSON.stringify(d).includes('consultar_agenda'))
    expect(outras(toFunctions(resolvidas, { n8n: true }))).toEqual(outras(toFunctions(resolvidas)))
  })
})
