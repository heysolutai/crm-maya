/**
 * v1.113 - "Tem open wine?" sem data: a IA acha o que está só na Agenda.
 *  1. o roteiro lista os assuntos que a casa tem na Agenda (só os nomes);
 *  2. consultar_agenda sem data e com assunto procura nos próximos 30 dias,
 *     já com "não vale", mudança de um dia e dia fechado no Reserve Maya;
 *  3. o roteiro manda conferir a Agenda pelo assunto antes de desistir;
 *  4. buscar_conhecimento traz junto o que a Agenda tem quando a pergunta cita
 *     um assunto dela (rede de segurança).
 *  E as regras globais (Super-admin › Regras da IA) saem do mesmo código.
 */

const mockRegras = jest.fn()
const mockCategorias = jest.fn()
const mockEmpresa = jest.fn()
jest.mock('@/lib/db', () => ({
  get prisma() {
    return {
      agendaRule: { findMany: mockRegras },
      agendaCategory: { findMany: mockCategorias },
      company: { findFirst: mockEmpresa, findUnique: mockEmpresa },
    }
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
const mockDiasDoPeriodo = jest.fn()
jest.mock('@/lib/reserve-maya/calendario', () => ({
  diasDoPeriodo: (...a: unknown[]) => mockDiasDoPeriodo(...a),
  datasFechadasNoReserveMaya: jest.fn(async () => new Map()),
}))
jest.mock('@/lib/ai/embeddings', () => ({ resolveOpenAiKey: jest.fn(async () => 'sk-teste'), generateEmbedding: jest.fn(async () => [0.1]) }))
jest.mock('@/lib/vector-db', () => ({ searchFaq: jest.fn(async () => []) }))

import { assuntosDaAgenda, buscarAssuntoNaAgenda, consultarAgendaParaIA, palavrasDaBusca } from '@/lib/agenda/servico'
import { getNativeTool } from '@/lib/ai-tools/native'
import { montarRoteiro } from '@/lib/ai-tools/roteiro'
import { regrasGlobaisDaIA } from '@/lib/maestro/regras-globais'

// Quarta, 09/12/2026 (meio-dia em São Paulo).
const AGORA = new Date('2026-12-09T15:00:00Z')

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

const OPEN_WINE = linha({ id: 'r-ow', category: 'open_wine', kind: 'semanal', weekdays: [4], text: 'Open Wine: R$ 89 por pessoa, das 19h às 22h' })
const SEM_OW_NATAL = linha({ id: 'r-nv', category: 'open_wine', kind: 'data', start: '2026-12-24', text: '' })
const DJ = linha({ id: 'r-dj', category: 'atracao', kind: 'semanal', weekdays: [5, 6], text: 'DJ Fulano a partir das 21h' })

beforeEach(() => {
  jest.clearAllMocks()
  mockRegras.mockResolvedValue([OPEN_WINE, SEM_OW_NATAL, DJ])
  mockCategorias.mockResolvedValue([{ key: 'open_wine', name: 'Open Wine' }])
  mockDiasDoPeriodo.mockResolvedValue(new Map())
  mockEmpresa.mockResolvedValue({ settings: { ai_native_tools: ['buscar_conhecimento', 'consultar_agenda'] } })
})

describe('busca por assunto, sem data', () => {
  it('as palavras que dizem o assunto ("tem", "vocês"... ficam de fora)', () => {
    expect(palavrasDaBusca('Vocês têm open wine?')).toEqual(['open', 'wine'])
  })

  it('acha o Open Wine: quando vale e as próximas quintas (sem a do "não vale" de 24/12)', async () => {
    const r = await buscarAssuntoNaAgenda('emp-1', 'open wine', AGORA, null)
    expect(r.achados).toHaveLength(1)
    expect(r.achados[0]).toMatchObject({ assunto: 'Open Wine', quando: 'toda quinta', texto: 'Open Wine: R$ 89 por pessoa, das 19h às 22h' })
    expect(r.achados[0].proximas).toEqual(['quinta-feira, 10/12', 'quinta-feira, 17/12', 'quinta-feira, 31/12', 'quinta-feira, 07/01'])
  })

  it('dia fechado no Reserve Maya fica fora', async () => {
    mockDiasDoPeriodo.mockResolvedValue(new Map([['2026-12-10', { data: '2026-12-10', aberto: false, motivo: 'Manutenção' }]]))
    const r = await buscarAssuntoNaAgenda('emp-1', 'open wine', AGORA, 'rm-1')
    expect(r.achados[0].proximas[0]).toBe('quinta-feira, 17/12')
    expect(r.fechados.get('2026-12-10')).toBe('Manutenção')
  })

  it('consultar_agenda com só o assunto (Maestro); o n8n continua pedindo a data', async () => {
    const maestro = await consultarAgendaParaIA('emp-1', { assunto: 'open wine' }, AGORA)
    const json = JSON.parse(maestro.result)
    expect(json.encontrado[0]).toMatchObject({ assunto: 'Open Wine', quando: 'toda quinta' })
    expect(json.instruction).toContain('Não fale em agenda')
    const n8n = await consultarAgendaParaIA('emp-1', { assunto: 'open wine' }, AGORA, 'n8n')
    expect(n8n.ok).toBe(false)
  })

  it('nada achado: não diz que a casa não tem', async () => {
    const r = await consultarAgendaParaIA('emp-1', { assunto: 'karaokê' }, AGORA)
    expect(JSON.parse(r.result).instruction).toContain('não quer dizer que a casa não tem')
  })
})

describe('o roteiro sabe o que a Agenda tem', () => {
  it('assuntos com regra que ainda vale (só os nomes)', async () => {
    expect(await assuntosDaAgenda('emp-1', AGORA)).toEqual(['Atração / DJ', 'Open Wine'])
  })

  it('a linha dos assuntos e a regra "sem data, pelo assunto" entram no roteiro', () => {
    const agenda = getNativeTool('consultar_agenda')!
    const busca = getNativeTool('buscar_conhecimento')!
    const roteiro = montarRoteiro([
      { name: busca.name, label: busca.label, promptHint: busca.promptHint, isWrite: false, source: 'native' },
      {
        name: agenda.name,
        label: agenda.label,
        promptHint: agenda.promptHint,
        isWrite: false,
        source: 'native',
        roteiro: ['- Assuntos que a casa tem na agenda: Open Wine.'],
      },
    ])
    expect(roteiro).toContain('- Assuntos que a casa tem na agenda: Open Wine.')
    expect(roteiro).toContain('para saber se a casa tem algo, consulte pelo assunto')
    expect(roteiro).toContain('Antes de dizer que vai confirmar com a equipe, confira a agenda pelo assunto.')
  })
})

describe('rede de segurança na base de conhecimento', () => {
  const contexto = {
    empresa: { id: 'emp-1', nome: 'Uva & Alma' },
    conversa: { id: 'c-1', codigo: null },
    cliente: { id: 'cl-1', nome: 'Maria', telefone: '5541999999999' },
    inbox: { id: 'in-1', nome: 'WhatsApp', restaurant_id: '' },
    config: {},
    agora: { data: '09/12/2026', hora: '12:00', amanha: '10/12/2026', iso: '2026-12-09' },
    knowledge: 'kb_emp1',
  }

  it('"Tem open wine?" sem nada na base: vem o que a Agenda tem', async () => {
    const r = await getNativeTool('buscar_conhecimento')!.run!(contexto, { pergunta: 'Tem open wine?' })
    expect(r.result).toContain('Também na programação da casa')
    expect(r.result).toContain('Open Wine (toda quinta): "Open Wine: R$ 89 por pessoa, das 19h às 22h"')
  })

  it('pergunta de outro assunto: só a base', async () => {
    const r = await getNativeTool('buscar_conhecimento')!.run!(contexto, { pergunta: 'Aceita cartão?' })
    expect(r.result).not.toContain('programação da casa')
  })

  it('Agenda desligada na empresa: só a base', async () => {
    mockEmpresa.mockResolvedValue({ settings: { ai_native_tools: ['buscar_conhecimento'] } })
    const r = await getNativeTool('buscar_conhecimento')!.run!(contexto, { pergunta: 'Tem open wine?' })
    expect(r.result).not.toContain('programação da casa')
  })
})

describe('regras globais (Super-admin › Regras da IA)', () => {
  it('restaurante com Reserve Maya: regras de conversa, roteiro com as ferramentas e os [trechos de cada casa]', () => {
    const r = regrasGlobaisDaIA('restaurante_reserve_maya', AGORA)
    expect(r.regras).toContain('## Como responder')
    expect(r.ferramentas).toContain('### Reservas')
    expect(r.ferramentas).toContain('[os assuntos de cada casa')
    expect(r.ferramentas).toContain('[Aqui entram as regras de atendimento humano de cada casa')
    expect(r.origem.map((o) => o.escopo)).toContain('Global')
  })

  it('Comercial: roteiro do SDR, sem reserva', () => {
    const r = regrasGlobaisDaIA('comercial', AGORA)
    expect(r.ferramentas).toContain('[Aqui entram a qualificação e os especialistas de cada empresa')
    expect(r.ferramentas).not.toContain('### Reservas')
  })
})
