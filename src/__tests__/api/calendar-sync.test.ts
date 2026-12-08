/**
 * v1.99 - Aviso de mudança do Reserve Maya e a IA com o calendário oficial.
 *  - o aviso exige segredo configurado (503) e assinatura válida (401);
 *  - aviso válido apaga os meses guardados e recarrega as telas da empresa;
 *  - a IA (Maestro) diz "fechada" no dia fechado; o n8n não muda; Reserve
 *    Maya fora do ar = a resposta de sempre.
 */

import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'

const mockSegredo = jest.fn()
jest.mock('@/lib/system-settings', () => ({
  getSystemSettingFresh: (...a: unknown[]) => mockSegredo(...a),
  getSystemSetting: async () => undefined,
}))

const mockEsquecer = jest.fn()
const mockDiasDoPeriodo = jest.fn()
jest.mock('@/lib/reserve-maya/calendario', () => ({
  ...jest.requireActual('@/lib/reserve-maya/calendario'),
  esquecerCalendario: (...a: unknown[]) => mockEsquecer(...a),
  registrarAviso: async () => {},
  diasDoPeriodo: (...a: unknown[]) => mockDiasDoPeriodo(...a),
}))

const mockInboxes = jest.fn()
const mockRegras = jest.fn()
jest.mock('@/lib/db', () => ({
  get prisma() {
    return {
      inbox: { findMany: mockInboxes },
      agendaRule: { findMany: mockRegras },
      agendaCategory: { findMany: async () => [] },
    }
  },
}))
const mockPublicar = jest.fn()
jest.mock('@/lib/realtime', () => ({ publishEvent: (...a: unknown[]) => mockPublicar(...a) }))

import { POST } from '@/app/api/webhooks/calendar-sync/route'
import { consultarAgendaParaIA } from '@/lib/agenda/servico'

const corpo = JSON.stringify({
  evento: 'calendario.atualizado',
  restaurante_id: 'c1db2d6b-7323-42e7-94ff-bfcbfead1514',
  tipo_operacao: 'individual',
  datas_afetadas: ['2026-12-19', '2026-12-24'],
})
const assinar = (texto: string, segredo = 'segredo-123') => `sha256=${createHmac('sha256', segredo).update(texto).digest('hex')}`
const aviso = (texto: string, assinatura?: string) =>
  new NextRequest('http://localhost/api/webhooks/calendar-sync', {
    method: 'POST',
    body: texto,
    headers: { 'Content-Type': 'application/json', ...(assinatura ? { 'X-Maya-Signature': assinatura } : {}) },
  })

beforeEach(() => {
  jest.clearAllMocks()
  mockSegredo.mockResolvedValue('segredo-123')
  mockEsquecer.mockResolvedValue(1)
  mockInboxes.mockResolvedValue([{ companyId: 'emp-1' }, { companyId: 'emp-1' }, { companyId: 'emp-2' }])
  mockPublicar.mockResolvedValue(undefined)
})

describe('aviso de mudança (calendar-sync)', () => {
  it('sem segredo configurado: 503 e nada acontece', async () => {
    mockSegredo.mockResolvedValue(undefined)
    expect((await POST(aviso(corpo, assinar(corpo)))).status).toBe(503)
    expect(mockEsquecer).not.toHaveBeenCalled()
  })

  it('sem assinatura ou com assinatura errada: 401', async () => {
    expect((await POST(aviso(corpo))).status).toBe(401)
    expect((await POST(aviso(corpo, assinar(corpo, 'outro')))).status).toBe(401)
    expect(mockEsquecer).not.toHaveBeenCalled()
  })

  it('válido: apaga as datas e recarrega a Agenda de cada empresa uma vez', async () => {
    const r = await POST(aviso(corpo, assinar(corpo)))
    expect(r.status).toBe(200)
    expect(mockEsquecer).toHaveBeenCalledWith('c1db2d6b-7323-42e7-94ff-bfcbfead1514', ['2026-12-19', '2026-12-24'])
    expect(mockInboxes.mock.calls[0][0].where).toEqual({ channelConfig: { path: ['restaurantId'], equals: 'c1db2d6b-7323-42e7-94ff-bfcbfead1514' } })
    expect(mockPublicar.mock.calls.map((c) => c[0])).toEqual(['emp-1', 'emp-2'])
    expect(mockPublicar).toHaveBeenCalledWith('emp-1', { type: 'agenda:atualizada' })
  })

  it('sem datas (mudança sem data final): apaga todos os meses do restaurante', async () => {
    const semDatas = JSON.stringify({ restaurante_id: 'rm-1' })
    expect((await POST(aviso(semDatas, assinar(semDatas)))).status).toBe(200)
    expect(mockEsquecer).toHaveBeenCalledWith('rm-1', [])
  })

  it('corpo inválido (assinado): 400', async () => {
    const ruim = JSON.stringify({ datas_afetadas: ['24/12/2026'] })
    expect((await POST(aviso(ruim, assinar(ruim)))).status).toBe(400)
  })
})

describe('a IA com o calendário do Reserve Maya', () => {
  const AGORA = new Date('2026-12-07T13:00:00Z')
  const djQuinta = {
    id: 'r-dj', category: 'atracao', kind: 'semanal', startDate: null, endDate: null, weekdays: [4],
    clientText: 'DJ Fulano às 22h', internalNote: null, isActive: true, updatedAt: new Date('2026-11-01T00:00:00Z'),
  }

  beforeEach(() => {
    mockRegras.mockResolvedValue([djQuinta])
    mockDiasDoPeriodo.mockResolvedValue(new Map([['2026-12-24', { data: '2026-12-24', aberto: false, motivo: 'Natal', horarioPortas: null, faixas: [], eventos: [] }]]))
  })

  it('Maestro: dia fechado vira "a casa estará fechada" (sem o DJ)', async () => {
    const r = await consultarAgendaParaIA('emp-1', { data: '2026-12-24' }, AGORA, 'maestro', 'rm-1')
    expect(mockDiasDoPeriodo).toHaveBeenCalledWith('rm-1', '2026-12-24', '2026-12-24')
    expect(r.result).toContain('A casa estará fechada em quinta-feira, 24/12 (Natal)')
    expect(r.result).not.toContain('DJ Fulano')
  })

  it('v1.102: evento especial num dia aberto entra para a IA (e não "sem programação")', async () => {
    mockRegras.mockResolvedValue([])
    mockDiasDoPeriodo.mockResolvedValue(
      new Map([
        [
          '2027-02-18',
          {
            data: '2027-02-18', aberto: true, motivo: null, horarioPortas: null, faixas: [],
            eventos: [{ nome: 'Noite Italiana', inicio: '20:00', fim: '20:00', exigePagamento: false, valorPorPessoa: null, maxGrupo: 15, esgotado: false, aceitaReservasNormais: false, mensagem: null }],
          },
        ],
      ])
    )
    const r = await consultarAgendaParaIA('emp-1', { data: '2027-02-18' }, AGORA, 'maestro', 'rm-1')
    const json = JSON.parse(r.result)
    expect(json.dias[0].itens).toEqual([{ categoria: 'evento_reserve_maya', nome_categoria: 'Evento (sistema de reservas)', texto: 'Noite Italiana às 20:00' }])
    expect(json.instruction).toContain('valor, vagas e reserva desse evento só por ele')
    expect(r.result).not.toContain('Não há programação especial')
  })

  it('sem o ID do Reserve Maya: não consulta e responde como sempre', async () => {
    const r = await consultarAgendaParaIA('emp-1', { data: '2026-12-24' }, AGORA, 'maestro')
    expect(mockDiasDoPeriodo).not.toHaveBeenCalled()
    expect(r.result).toContain('DJ Fulano')
  })

  it('n8n: nada muda (não consulta o Reserve Maya)', async () => {
    const r = await consultarAgendaParaIA('emp-1', { data: '2026-12-24' }, AGORA, 'n8n', 'rm-1')
    expect(mockDiasDoPeriodo).not.toHaveBeenCalled()
    expect(r.result).toContain('DJ Fulano')
  })

  it('Reserve Maya fora do ar: a resposta de sempre, sem erro', async () => {
    mockDiasDoPeriodo.mockRejectedValue(new Error('fora do ar'))
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await consultarAgendaParaIA('emp-1', { data: '2026-12-24' }, AGORA, 'maestro', 'rm-1')
    expect(r.ok).toBe(true)
    expect(r.result).toContain('DJ Fulano')
    aviso.mockRestore()
  })
})
