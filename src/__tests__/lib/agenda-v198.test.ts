/**
 * v1.98 - Agenda da Casa: mudança de um dia só, "Não vale neste dia" e aviso
 * de regra de data escrita no prompt ou na base.
 *
 *  - toda terça "Chope em dobro"; em 15/12 "Caipirinha em dobro" (mesma
 *    categoria) vale só naquele dia; em 22/12 "não vale" cala a categoria;
 *  - "não vale" é regra de data SEM texto (sem coluna nova no banco) e só é
 *    aceita quando pedida (nao_vale); texto vazio por engano continua recusado;
 *  - a tela recebe as mudanças de cada dia (excecoesDoDia);
 *  - o detector acha "toda terça tem chope em dobro" no texto, e não acha
 *    horário de funcionamento.
 */

const mockRegras = jest.fn()
const mockCategorias = jest.fn()
jest.mock('@/lib/db', () => ({
  get prisma() {
    return { agendaRule: { findMany: mockRegras }, agendaCategory: { findMany: mockCategorias } }
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))

import {
  excecoesDoDia,
  naoVale,
  proximasDatas,
  resolverDia,
  respostaDaConsulta,
  type Categoria,
  type RegraAgenda,
} from '@/lib/agenda/regras'
import { respostaDaConsultaN8n } from '@/lib/agenda/texto-n8n'
import { alterarAgenda, alterarAgendaSchema, ErroAgenda } from '@/lib/agenda/servico'
import { avisoDeAgendaNoTexto, trechosQueSaoDaAgenda } from '@/lib/agenda/detector'
import { buildPromptCompleto, normalizeSimpleForm } from '@/lib/agentSimpleConfig'
import { montarSystemPrompt } from '@/lib/maestro/prompt'

const CATEGORIAS: Categoria[] = [
  { chave: 'atracao', nome: 'Atração / DJ', padrao: true },
  { chave: 'promocao', nome: 'Promoção', padrao: false },
]

const regra = (r: Partial<RegraAgenda> & Pick<RegraAgenda, 'id' | 'categoria' | 'tipo'>): RegraAgenda => ({
  inicio: null,
  fim: null,
  diasSemana: [],
  textoCliente: '',
  notaInterna: null,
  ativa: true,
  atualizadaEm: '2026-11-01T00:00:00.000Z',
  ...r,
})

const chope = regra({ id: 'r-chope', categoria: 'promocao', tipo: 'semanal', diasSemana: [2], textoCliente: 'Chope em dobro' })
const caipirinha = regra({ id: 'r-caipi', categoria: 'promocao', tipo: 'data', inicio: '2026-12-15', textoCliente: 'Caipirinha em dobro' })
const semPromocao = regra({ id: 'r-nv', categoria: 'promocao', tipo: 'data', inicio: '2026-12-22', textoCliente: '' })
const REGRAS = [chope, caipirinha, semPromocao]

const textos = (iso: string, regras = REGRAS) => resolverDia(regras, iso, CATEGORIAS).itens.map((i) => i.texto)

describe('mudança de um dia só e "Não vale neste dia"', () => {
  it('terça normal: chope; 15/12: só a caipirinha; 22/12: nada da promoção', () => {
    expect(textos('2026-12-08')).toEqual(['Chope em dobro'])
    expect(textos('2026-12-15')).toEqual(['Caipirinha em dobro'])
    expect(textos('2026-12-22')).toEqual([])
    expect(textos('2026-12-29')).toEqual(['Chope em dobro'])
  })

  it('"não vale" é só regra de data sem texto', () => {
    expect(naoVale(semPromocao)).toBe(true)
    expect(naoVale(caipirinha)).toBe(false)
    expect(naoVale({ tipo: 'semanal', textoCliente: '' })).toBe(false)
  })

  it('"não vale" desativado: a regra de sempre volta a valer', () => {
    expect(textos('2026-12-22', [chope, { ...semPromocao, ativa: false }])).toEqual(['Chope em dobro'])
  })

  it('a IA recebe o dia vazio (Maestro e n8n), sem texto em branco', () => {
    const dia = resolverDia(REGRAS, '2026-12-22', CATEGORIAS)
    expect(JSON.parse(respostaDaConsulta([dia])).instruction).toContain('Não há programação especial para terça-feira, 22/12.')
    expect(respostaDaConsultaN8n([dia])).toContain('Sem programação especial cadastrada para esta data.')
  })

  it('outra categoria no mesmo dia continua aparecendo', () => {
    const dj = regra({ id: 'r-dj', categoria: 'atracao', tipo: 'semanal', diasSemana: [2], textoCliente: 'DJ às 22h' })
    expect(textos('2026-12-22', [...REGRAS, dj])).toEqual(['DJ às 22h'])
    expect(textos('2026-12-15', [...REGRAS, dj])).toEqual(['DJ às 22h', 'Caipirinha em dobro'])
  })
})

describe('mudanças de cada dia (para a tela)', () => {
  it('15/12: a caipirinha no lugar do chope', () => {
    expect(excecoesDoDia(REGRAS, '2026-12-15')).toEqual([
      { categoria: 'promocao', regraId: 'r-caipi', naoVale: false, substitui: { regraId: 'r-chope', texto: 'Chope em dobro', quando: 'toda terça' } },
    ])
  })

  it('22/12: não vale, com a regra de sempre que ficou de fora', () => {
    expect(excecoesDoDia(REGRAS, '2026-12-22')).toEqual([
      { categoria: 'promocao', regraId: 'r-nv', naoVale: true, substitui: { regraId: 'r-chope', texto: 'Chope em dobro', quando: 'toda terça' } },
    ])
  })

  it('terça normal e data específica sozinha: nenhuma mudança', () => {
    const banda = regra({ id: 'r-banda', categoria: 'atracao', tipo: 'data', inicio: '2026-12-18', textoCliente: 'Banda X' })
    expect(excecoesDoDia(REGRAS, '2026-12-08')).toEqual([])
    expect(excecoesDoDia([...REGRAS, banda], '2026-12-18')).toEqual([])
  })

  it('"não vale" sem regra de sempre embaixo ainda aparece (para voltar ao normal)', () => {
    expect(excecoesDoDia([semPromocao], '2026-12-22')).toEqual([{ categoria: 'promocao', regraId: 'r-nv', naoVale: true, substitui: null }])
  })
})

describe('próximas datas (prévia do formulário)', () => {
  const terca = { tipo: 'semanal' as const, inicio: null, fim: null, diasSemana: [2] }

  it('toda terça, a partir de segunda 07/12', () => {
    expect(proximasDatas(terca, '2026-12-07')).toEqual(['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'])
  })

  it('respeita o fim e o início da vigência', () => {
    expect(proximasDatas({ ...terca, fim: '2026-12-20' }, '2026-12-07')).toEqual(['2026-12-08', '2026-12-15'])
    expect(proximasDatas({ ...terca, inicio: '2027-01-01' }, '2026-12-07', 1)).toEqual(['2027-01-05'])
  })
})

describe('gravar "não vale" (só quando pedido)', () => {
  const linhaDoChope = {
    id: '11111111-1111-4111-8111-111111111111',
    companyId: 'c1',
    category: 'promocao',
    kind: 'semanal',
    startDate: null,
    endDate: null,
    weekdays: [2],
    clientText: 'Chope em dobro',
    internalNote: null,
    isActive: true,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockCategorias.mockResolvedValue([{ key: 'promocao', name: 'Promoção' }])
    mockRegras.mockResolvedValue([linhaDoChope])
  })

  const simular = (operacao: Record<string, unknown>) =>
    alterarAgenda('c1', alterarAgendaSchema.parse({ motivo: 'teste da v1.98', simular: true, operacoes: [operacao] }))

  it('nao_vale numa data: grava sem texto', async () => {
    const r = await simular({ acao: 'criar', categoria: 'promocao', tipo: 'data', data: '2026-12-22', nao_vale: true })
    expect(r.passos[0].depois).toMatchObject({ tipo: 'data', inicio: '2026-12-22', textoCliente: '' })
    expect(r.passos[0].avisos).toBeUndefined()
  })

  it('nao_vale ignora um texto que tenha vindo junto', async () => {
    const r = await simular({ acao: 'criar', categoria: 'promocao', tipo: 'data', data: '2026-12-22', nao_vale: true, texto_cliente: 'algo' })
    expect(r.passos[0].depois?.textoCliente).toBe('')
  })

  it('data sem texto e sem nao_vale: recusada como antes', async () => {
    await expect(simular({ acao: 'criar', categoria: 'promocao', tipo: 'data', data: '2026-12-22' })).rejects.toThrow('informe o texto para o cliente')
    await expect(simular({ acao: 'criar', categoria: 'promocao', tipo: 'data', data: '2026-12-22' })).rejects.toBeInstanceOf(ErroAgenda)
  })

  it('nao_vale só vale para data específica', async () => {
    await expect(simular({ acao: 'criar', categoria: 'promocao', tipo: 'semanal', dias_semana: ['quarta'], nao_vale: true })).rejects.toThrow(
      'só para data específica'
    )
  })

  it('editar um "não vale" (ex.: desativar) não pede texto', async () => {
    const naoVale = { ...linhaDoChope, id: '22222222-2222-4222-8222-222222222222', kind: 'data', startDate: new Date('2026-12-22T00:00:00Z'), weekdays: [], clientText: '' }
    mockRegras.mockResolvedValue([linhaDoChope, naoVale])
    const r = await simular({ acao: 'editar', id: naoVale.id, versao: naoVale.updatedAt.toISOString(), ativa: false })
    expect(r.passos[0].depois).toMatchObject({ textoCliente: '', ativa: false })
  })

  it('"Mudar só neste dia" (data na mesma categoria) é aceito ao lado da regra de toda semana', async () => {
    const r = await simular({ acao: 'criar', categoria: 'promocao', tipo: 'data', data: '2026-12-15', texto_cliente: 'Caipirinha em dobro' })
    expect(r.passos[0].depois?.textoCliente).toBe('Caipirinha em dobro')
  })
})

describe('regra de data escrita no prompt ou na base', () => {
  it.each([
    'Toda terça tem chope em dobro.',
    'Às sextas temos DJ a partir das 22h',
    'No dia 15/12 a entrada é R$ 30 por pessoa',
    'No Natal o rodízio custa R$ 120',
    'Sábado tem feijoada',
    'Música ao vivo de quinta a sábado',
    'Happy hour de segunda a sexta, das 17h às 20h',
    'Em dezembro o couvert artístico é R$ 15',
  ])('acha: %p', (texto) => {
    expect(trechosQueSaoDaAgenda(texto)).toEqual([texto])
  })

  it.each([
    'Funcionamos de terça a domingo, das 18h às 23h.',
    'A entrada fica na Rua das Flores, 100.',
    'Couvert artístico de R$ 15.',
    'Aceitamos reservas para sábado e domingo.',
    'Estacionamento gratuito.',
  ])('não acha: %p', (texto) => {
    expect(trechosQueSaoDaAgenda(texto)).toEqual([])
  })

  it('separa as frases e devolve só a da regra', () => {
    expect(trechosQueSaoDaAgenda('Abrimos às 18h. Toda sexta tem DJ.\n- Aceitamos cartão')).toEqual(['Toda sexta tem DJ.'])
  })

  it('aviso do MCP: com o trecho e o caminho; texto limpo, nada', () => {
    expect(avisoDeAgendaNoTexto('Abrimos às 18h.')).toBeNull()
    const aviso = avisoDeAgendaNoTexto('Toda terça tem chope em dobro.')
    expect(aviso).toContain('"Toda terça tem chope em dobro."')
    expect(aviso).toContain('Agenda da Casa (alterar_agenda)')
  })

  it('o texto do modo simples sozinho não dispara o aviso', () => {
    const form = normalizeSimpleForm({ aiName: 'Maya', restaurantName: 'Casa Teste', hours: 'Terça a domingo, das 18h às 23h' })
    expect(trechosQueSaoDaAgenda(buildPromptCompleto(form))).toEqual([])
  })
})

describe('dia da semana e data que não batem', () => {
  it('a IA pergunta antes de chamar ferramenta', () => {
    const prompt = montarSystemPrompt({
      config: { promptBase: 'Você é a Maya.', usarEmojis: false },
      empresaNome: 'Casa Teste',
      clienteNome: 'Ana',
      codigoConversa: null,
      capacidades: '',
      agora: new Date('2026-12-07T13:00:00Z'),
    })
    expect(prompt).toContain(
      '- Se o cliente disser um dia da semana e uma data que não batem no calendário (ex.: "terça, dia 16" e o dia 16 cai em outro dia da semana), pergunte qual dos dois ele quis antes de chamar qualquer ferramenta.'
    )
  })
})
