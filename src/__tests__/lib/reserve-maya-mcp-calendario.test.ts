/**
 * v1.105 - Calendário do Reserve Maya para o MCP (Hermes).
 *  - conferência de várias datas de uma vez: uma consulta por mês, não por data;
 *  - sem datas ou com o calendário desligado: não consulta nada;
 *  - Reserve Maya fora do ar: nenhuma fechada (como na tela, grava).
 */

const mockSetting = jest.fn()
jest.mock('@/lib/system-settings', () => ({ getSystemSetting: (...a: unknown[]) => mockSetting(...a) }))
jest.mock('@/lib/db', () => ({
  prisma: { inbox: { findMany: async () => [{ channelConfig: { restaurantId: 'rm-1' } }] } },
}))
jest.mock('@/lib/api/utils', () => ({
  restaurantIdDaInbox: (c: { restaurantId?: string } | null) => c?.restaurantId ?? null,
}))

const loja = new Map<string, string>()
const fakeRedis = {
  get: jest.fn(async (k: string) => loja.get(k) ?? null),
  set: jest.fn(async (k: string, v: string) => {
    loja.set(k, v)
    return 'OK'
  }),
}
jest.mock('@/lib/queue/connection', () => ({ getRedisConnection: () => fakeRedis }))
jest.mock('@/lib/queue/distributed-lock', () => ({ pegarTravaEsperando: async () => async () => {} }))

import { datasFechadasNoReserveMaya } from '@/lib/reserve-maya/calendario'

const dia = (data: string, aberto: boolean, extra: Record<string, unknown> = {}) => ({
  data,
  aberto,
  motivo_fechamento: null,
  horario_portas: aberto ? '19:00 às 23:30' : null,
  faixas: [],
  eventos_especiais: [],
  ...extra,
})

const DIAS = [
  dia('2027-01-05', true),
  dia('2027-01-20', false, { motivo_fechamento: 'Dedetização' }),
  dia('2027-01-31', true),
  dia('2027-02-03', false),
  dia('2027-02-10', true),
]

const mockFetch = jest.fn()
const fetchOriginal = global.fetch
const semResposta = new Set<string>()

beforeAll(() => {
  global.fetch = mockFetch as unknown as typeof fetch
})
afterAll(() => {
  global.fetch = fetchOriginal
})

beforeEach(() => {
  jest.clearAllMocks()
  loja.clear()
  semResposta.clear()
  mockSetting.mockImplementation(async (k: string) =>
    k === 'reserve_maya_calendar_url' ? 'https://rm.exemplo/functions/v1/calendar-query' : k === 'reserve_maya_calendar_token' ? 'token-teste' : undefined
  )
  mockFetch.mockImplementation(async (url: string) => {
    const mes = (new URL(url).searchParams.get('data_inicio') ?? '').slice(0, 7)
    if (semResposta.has(mes)) throw new Error('Reserve Maya fora do ar')
    return { ok: true, status: 200, json: async () => ({ dias: DIAS.filter((d) => d.data.startsWith(mes)) }) }
  })
})

describe('várias datas de uma vez (lote do MCP)', () => {
  it('uma consulta por mês; volta só as fechadas, com o motivo', async () => {
    const fechadas = await datasFechadasNoReserveMaya('emp-1', ['2027-01-05', '2027-01-20', '2027-02-03', '2027-01-20'])
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(fechadas).toEqual(
      new Map([
        ['2027-01-20', 'Dedetização'],
        ['2027-02-03', null],
      ])
    )
  })

  it('sem datas: nem consulta', async () => {
    expect((await datasFechadasNoReserveMaya('emp-1', [])).size).toBe(0)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('calendário desligado no Sistema: nenhuma fechada, sem consultar', async () => {
    mockSetting.mockResolvedValue(undefined)
    expect((await datasFechadasNoReserveMaya('emp-1', ['2027-01-20'])).size).toBe(0)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('Reserve Maya fora do ar e sem resposta guardada: nenhuma fechada (grava, como na tela)', async () => {
    semResposta.add('2027-01')
    expect((await datasFechadasNoReserveMaya('emp-1', ['2027-01-20'])).size).toBe(0)
  })
})
