/**
 * v1.105 - Agenda da Casa pelo MCP (Hermes) igual à tela:
 *  - programação numa data fechada no Reserve Maya é recusada já na prévia
 *    (o lote inteiro numa conferência; as outras operações não pesam);
 *  - o choque de assunto já diz a saída: assunto próprio (com o nome sugerido
 *    pelo texto) ou editar a regra que existe; a tela recebe a frase sem
 *    nome de ferramenta;
 *  - regra de toda semana vem com as próximas datas na prévia;
 *  - consultar_agenda do MCP vem com o Reserve Maya, como a IA (o calendário
 *    em si é consultado no MCP do Reserve Maya).
 */

import { NextRequest } from 'next/server'

const mockRegras = jest.fn()
const mockCategorias = jest.fn()
const mockTransacao = jest.fn()
jest.mock('@/lib/db', () => ({
  get prisma() {
    return { agendaRule: { findMany: mockRegras }, agendaCategory: { findMany: mockCategorias }, $transaction: mockTransacao }
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))

const mockFechadas = jest.fn()
const mockDiasDoPeriodo = jest.fn()
const mockRestaurante = jest.fn()
jest.mock('@/lib/reserve-maya/calendario', () => ({
  datasFechadasNoReserveMaya: (...a: unknown[]) => mockFechadas(...a),
  diasDoPeriodo: (...a: unknown[]) => mockDiasDoPeriodo(...a),
  restauranteDaEmpresa: (...a: unknown[]) => mockRestaurante(...a),
}))

// A guarda das rotas (autenticação, Comercial) tem teste próprio; aqui, o restaurante emp-1.
jest.mock('@/lib/mcp-crm/rota', () => {
  const { NextResponse } = jest.requireActual('next/server')
  const { ErroAgenda } = jest.requireActual('@/lib/agenda/servico') as typeof import('@/lib/agenda/servico')
  return {
    autorizar: async () => ({ companyId: 'emp-1' }),
    semAgendaNoComercial: async () => null,
    dadosInvalidos: () => NextResponse.json({ error: 'Dados invalidos' }, { status: 400 }),
    responderErro: (e: unknown) =>
      e instanceof ErroAgenda
        ? NextResponse.json({ error: e.message }, { status: e.status })
        : NextResponse.json({ error: 'Erro interno do servidor' }, { status: 500 }),
  }
})

import { POST as alterar } from '@/app/api/mcp-config/agenda/route'
import { GET as consultar } from '@/app/api/mcp-config/agenda/consultar/route'
import { alterarAgenda, alterarAgendaSchema, ErroAgenda } from '@/lib/agenda/servico'

/** Linha do banco (AgendaRule) como o Prisma devolve. */
const linha = (l: { id: string; category: string; kind: string; start?: string; end?: string; weekdays?: number[]; text: string }) => ({
  id: l.id,
  companyId: 'emp-1',
  category: l.category,
  kind: l.kind,
  startDate: l.start ? new Date(`${l.start}T00:00:00.000Z`) : null,
  endDate: l.end ? new Date(`${l.end}T00:00:00.000Z`) : null,
  weekdays: l.weekdays ?? [],
  clientText: l.text,
  internalNote: null,
  isActive: true,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
})

const ALMOCO = linha({ id: '11111111-1111-4111-8111-111111111111', category: 'entrada', kind: 'semanal', weekdays: [1, 2, 3, 4, 5], text: 'Almoço executivo: R$ 59,90' })
const HAPPY = { acao: 'criar', categoria: 'entrada', tipo: 'semanal', dias_semana: ['segunda', 'terça', 'quarta'], texto_cliente: 'Happy Hour: chope R$ 9,90' }

const post = (corpo: Record<string, unknown>) =>
  alterar(new NextRequest('http://localhost/api/mcp-config/agenda', { method: 'POST', body: JSON.stringify(corpo), headers: { 'Content-Type': 'application/json' } }))

beforeEach(() => {
  jest.clearAllMocks()
  mockRegras.mockResolvedValue([])
  mockCategorias.mockResolvedValue([])
  mockTransacao.mockResolvedValue([])
  mockFechadas.mockResolvedValue(new Map())
})

describe('alterar_agenda com dia fechado no Reserve Maya', () => {
  const lote = {
    motivo: 'Programação de fim de ano',
    operacoes: [
      { acao: 'criar', categoria: 'atracao', tipo: 'data', data: '2027-12-25', texto_cliente: 'DJ Fulano' },
      { acao: 'criar', categoria: 'atracao', tipo: 'semanal', dias_semana: ['sexta'], texto_cliente: 'Banda X' },
      { acao: 'criar', categoria: 'entrada', tipo: 'data', data: '2027-12-26', texto_cliente: 'R$ 30,00 por pessoa' },
    ],
  }

  it('recusa já na prévia, diz qual operação e o motivo; nada é gravado', async () => {
    mockFechadas.mockResolvedValue(new Map([['2027-12-25', 'Recesso de Natal']]))
    const r = await post({ ...lote, simular: false })
    expect(r.status).toBe(409)
    const { error } = await r.json()
    expect(error).toContain('operação 1: 25/12/2027 está fechado no Reserve Maya (Recesso de Natal)')
    expect(error).toContain('o dia precisa ser aberto lá primeiro')
    expect(error).not.toContain('operação 3')
    // Uma conferência para o lote: só as datas com programação nova (a de toda semana não entra).
    expect(mockFechadas).toHaveBeenCalledTimes(1)
    expect(mockFechadas).toHaveBeenCalledWith('emp-1', ['2027-12-25', '2027-12-26'])
    expect(mockTransacao).not.toHaveBeenCalled()
  })

  it('dias abertos: a prévia volta e nada é gravado', async () => {
    const r = await post(lote)
    expect(r.status).toBe(200)
    const corpo = await r.json()
    expect(corpo.simulado).toBe(true)
    expect(corpo.passos).toHaveLength(3)
    expect(mockTransacao).not.toHaveBeenCalled()
  })

  it('aplicar com os dias abertos: grava', async () => {
    const r = await post({ ...lote, simular: false })
    expect(r.status).toBe(200)
    expect(mockTransacao).toHaveBeenCalledTimes(1)
  })

  it('regra de toda semana vem com as próximas datas', async () => {
    const r = await post({ motivo: 'Banda de sexta', operacoes: [lote.operacoes[1]] })
    const { passos } = await r.json()
    expect(passos[0].proximas).toHaveLength(4)
    for (const d of passos[0].proximas) expect(d).toMatch(/^sexta-feira, \d{2}\/\d{2}$/)
    expect(mockFechadas).not.toHaveBeenCalled()
  })

  it('"não vale neste dia" num dia fechado não é programação: passa', async () => {
    mockFechadas.mockResolvedValue(new Map([['2027-12-25', null]]))
    const r = await post({ motivo: 'Sem DJ no Natal', operacoes: [{ acao: 'criar', categoria: 'atracao', tipo: 'data', data: '2027-12-25', nao_vale: true }] })
    expect(r.status).toBe(200)
    expect(mockFechadas).not.toHaveBeenCalled()
  })
})

describe('choque de assunto com a saída', () => {
  it('MCP: sugere um assunto próprio com o nome tirado do texto', async () => {
    mockRegras.mockResolvedValue([ALMOCO])
    const r = await post({ motivo: 'Happy Hour', operacoes: [HAPPY] })
    expect(r.status).toBe(400)
    const { error } = await r.json()
    expect(error).toContain('"Valor de Entrada, toda segunda, terça, quarta, quinta e sexta: Almoço executivo: R$ 59,90"')
    expect(error).toContain('no mesmo assunto e no mesmo tipo de data')
    expect(error).toContain('crie um assunto próprio com alterar_categoria_agenda (acao criar, sugestão de nome: "Happy Hour")')
    expect(error).toContain('se for o MESMO assunto, edite ou desative a regra existente')
    expect(mockFechadas).not.toHaveBeenCalled()
  })

  it('MCP: assunto com esse nome já existe: não sugere o nome de novo', async () => {
    mockRegras.mockResolvedValue([ALMOCO])
    mockCategorias.mockResolvedValue([{ key: 'happy_hour', name: 'Happy Hour' }])
    const { error } = await (await post({ motivo: 'Happy Hour', operacoes: [HAPPY] })).json()
    expect(error).toContain('crie um assunto próprio com alterar_categoria_agenda (acao criar)')
    expect(error).not.toContain('sugestão de nome')
  })

  it('tela: a mesma saída, sem nome de ferramenta', async () => {
    mockRegras.mockResolvedValue([ALMOCO])
    const entrada = alterarAgendaSchema.parse({ motivo: 'Alterado na tela Agenda da Casa', operacoes: [HAPPY] })
    const erro = await alterarAgenda('emp-1', entrada, 'tela').catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(ErroAgenda)
    expect((erro as Error).message).toContain('Se for outro assunto, salve num assunto próprio; se for o mesmo, edite a regra existente.')
    expect((erro as Error).message).not.toContain('alterar_categoria_agenda')
  })
})

describe('consultar_agenda do MCP com o Reserve Maya (igual à IA)', () => {
  const ver = (q: string) => consultar(new NextRequest(`http://localhost/api/mcp-config/agenda/consultar?${q}`))

  it('dia fechado lá: a IA diz que a casa estará fechada; o MCP vê o motivo e a programação do Chat', async () => {
    mockRestaurante.mockResolvedValue('rm-1')
    mockRegras.mockResolvedValue([linha({ id: 'r-dj', category: 'atracao', kind: 'data', start: '2027-12-24', text: 'DJ Fulano' })])
    mockDiasDoPeriodo.mockResolvedValue(
      new Map([['2027-12-24', { data: '2027-12-24', aberto: false, motivo: 'Fechado para evento privado', horarioPortas: null, faixas: [], eventos: [] }]])
    )
    const r = await (await ver('data=2027-12-24')).json()
    expect(mockDiasDoPeriodo).toHaveBeenCalledWith('rm-1', '2027-12-24', '2027-12-24')
    expect(r.reserveMaya.fechados).toEqual({ '2027-12-24': 'Fechado para evento privado' })
    expect(r.paraIA).toContain('fechada')
    expect(r.paraIA).not.toContain('DJ Fulano')
    expect(r.dias[0].itens.map((i: { texto: string }) => i.texto)).toEqual(['DJ Fulano'])
  })

  it('evento especial de dia aberto entra no que a IA recebe', async () => {
    mockRestaurante.mockResolvedValue('rm-1')
    const noite = { nome: 'Noite Italiana', inicio: '20:00', fim: '23:00', exigePagamento: false, valorPorPessoa: null, maxGrupo: 15, esgotado: false, aceitaReservasNormais: false, mensagem: null }
    mockDiasDoPeriodo.mockResolvedValue(new Map([['2027-02-18', { data: '2027-02-18', aberto: true, motivo: null, horarioPortas: null, faixas: [], eventos: [noite] }]]))
    const r = await (await ver('data=2027-02-18')).json()
    expect(r.reserveMaya.eventos['2027-02-18'][0].nome).toBe('Noite Italiana')
    expect(r.paraIA).toContain('Noite Italiana')
  })

  it('conexão sem o ID do Reserve Maya: a resposta de sempre', async () => {
    mockRestaurante.mockResolvedValue(null)
    const r = await (await ver('data=2027-12-24')).json()
    expect(mockDiasDoPeriodo).not.toHaveBeenCalled()
    expect(r.reserveMaya).toEqual({ fechados: {}, eventos: {} })
  })
})
