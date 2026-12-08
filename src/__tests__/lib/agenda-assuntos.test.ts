/**
 * v1.104 - Assuntos da Agenda (no código: categorias).
 *  - os de fábrica podem trocar de nome (não podem ser apagados);
 *  - nome repetido é recusado; o nome trocado não conta no limite;
 *  - a sugestão de nome vem do começo do texto ("Happy Hour: ..." -> "Happy Hour");
 *  - o n8n continua com os nomes da v1.77, mesmo com o nome trocado.
 */

const mockCategorias = { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() }
jest.mock('@/lib/db', () => ({ get prisma() { return { agendaCategory: mockCategorias } } }))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))

import { alterarCategoria, categoriasDaCasa, ErroAgenda } from '@/lib/agenda/servico'
import { resolverDia, sugerirAssunto, type RegraAgenda } from '@/lib/agenda/regras'
import { respostaDaConsultaN8n } from '@/lib/agenda/texto-n8n'

const linha = (key: string, name: string) => ({ id: `id-${key}`, companyId: 'c1', key, name })
const simular = (alteracao: Record<string, unknown>) =>
  alterarCategoria('c1', { motivo: 'teste da v1.104', simular: true, alteracao } as Parameters<typeof alterarCategoria>[1])

beforeEach(() => {
  jest.clearAllMocks()
  mockCategorias.findMany.mockResolvedValue([])
  mockCategorias.findFirst.mockResolvedValue(null)
  mockCategorias.count.mockResolvedValue(0)
})

describe('nome trocado dos assuntos de fábrica', () => {
  it('a lista usa o nome trocado e não repete o assunto como próprio', async () => {
    mockCategorias.findMany.mockResolvedValue([linha('entrada', 'Entrada do almoço e jantar'), linha('entrada_do_brunch', 'Entrada do brunch')])
    const cats = await categoriasDaCasa('c1')
    expect(cats.slice(0, 1)).toEqual([{ chave: 'entrada', nome: 'Entrada do almoço e jantar', padrao: true }])
    expect(cats.filter((c) => !c.padrao)).toEqual([{ chave: 'entrada_do_brunch', nome: 'Entrada do brunch', padrao: false }])
  })

  it('renomear um de fábrica: antes o nome atual, depois o novo', async () => {
    const r = await simular({ acao: 'renomear', chave: 'entrada', nome: 'Entrada do almoço e jantar' })
    expect(r).toMatchObject({ simulado: true, acao: 'renomear', chave: 'entrada', antes: { nome: 'Valor de Entrada' }, depois: { nome: 'Entrada do almoço e jantar' } })
  })

  it('de fábrica não pode ser apagado', async () => {
    await expect(simular({ acao: 'apagar', chave: 'atracao' })).rejects.toThrow('não podem ser apagados')
  })

  it('nome repetido é recusado (mesmo sem acento ou com outra caixa)', async () => {
    await expect(simular({ acao: 'renomear', chave: 'rodizio', nome: 'valor de entrada' })).rejects.toThrow('Já existe o assunto "Valor de Entrada"')
    mockCategorias.findMany.mockResolvedValue([linha('entrada', 'Entrada do almoço e jantar')])
    await expect(simular({ acao: 'criar', nome: 'Entrada do Almoco e Jantar' })).rejects.toBeInstanceOf(ErroAgenda)
  })

  it('criar: o nome trocado de fábrica não conta no limite de assuntos próprios', async () => {
    const r = await simular({ acao: 'criar', nome: 'Entrada do brunch' })
    expect(r).toMatchObject({ acao: 'criar', chave: 'entrada_do_brunch' })
    expect(mockCategorias.count.mock.calls[0][0].where.key).toEqual({ notIn: ['entrada', 'rodizio', 'atracao', 'observacao'] })
  })
})

describe('nome sugerido para o assunto novo', () => {
  it.each([
    ['Happy Hour: 16h30 às 19h (Double Drink + 20% nos petiscos)', 'Happy Hour'],
    ['- Almoço executivo: 11h30 às 15h - Café da tarde: 15h às 18h', 'Almoço executivo'],
    ['Brunch (R$ 89 por pessoa)', 'Brunch'],
    ['entrada do brunch - R$ 89', 'Entrada do brunch'],
    ['', ''],
  ])('%p -> %p', (texto, esperado) => {
    expect(sugerirAssunto(texto)).toBe(esperado)
  })
})

describe('n8n com nome trocado', () => {
  it('continua com os nomes da v1.77', () => {
    const dj: RegraAgenda = {
      id: 'r1', categoria: 'atracao', tipo: 'data', inicio: '2026-12-18', fim: null, diasSemana: [],
      textoCliente: 'DJ Fulano', notaInterna: null, ativa: true, atualizadaEm: '2026-11-01T00:00:00.000Z',
    }
    const dia = resolverDia([dj], '2026-12-18', [{ chave: 'atracao', nome: 'Shows da casa', padrao: true }])
    expect(dia.itens[0].nomeCategoria).toBe('Shows da casa')
    expect(respostaDaConsultaN8n([dia])).toContain('Atração / DJ: DJ Fulano')
    expect(respostaDaConsultaN8n([dia])).not.toContain('Shows da casa')
  })
})
