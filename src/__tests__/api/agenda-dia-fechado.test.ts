/**
 * v1.101 - Dia fechado no Reserve Maya fica só para consulta na Agenda.
 *  - programação nova numa data fechada é recusada ANTES de gravar (409);
 *  - desativar ou mexer só na nota de uma regra antiga continua livre;
 *  - regra de toda semana e de período não são barradas;
 *  - Reserve Maya fora do ar ou desligado: grava como sempre.
 */

import { NextRequest } from 'next/server'

jest.mock('@/lib/api/auth', () => ({ authenticate: async () => ({ companyId: 'emp-1' }) }))
jest.mock('@/lib/api/company-admin', () => ({ podeConfigurarIA: async () => true }))
jest.mock('@/lib/db', () => ({ prisma: {} }))
jest.mock('@/lib/ai-tools/native', () => ({ enabledNativeNames: () => [] }))

const mockAlterar = jest.fn()
jest.mock('@/lib/agenda/servico', () => ({
  ...jest.requireActual('@/lib/agenda/servico'),
  alterarAgenda: (...a: unknown[]) => mockAlterar(...a),
}))
const mockFechado = jest.fn()
jest.mock('@/lib/reserve-maya/calendario', () => ({
  calendarioNaTela: async () => ({ situacao: 'desligado', dias: {} }),
  diaFechadoNoReserveMaya: (...a: unknown[]) => mockFechado(...a),
}))

import { POST } from '@/app/api/agenda/route'
import { dataDeProgramacaoNova, type FotoRegra } from '@/lib/agenda/servico'

const foto = (f: Partial<FotoRegra> = {}): FotoRegra => ({
  categoria: 'atracao', tipo: 'data', inicio: '2026-12-25', fim: null, diasSemana: [], textoCliente: 'DJ Fulano', notaInterna: null, ativa: true, ...f,
})

const salvar = (operacao: Record<string, unknown>) =>
  POST(new NextRequest('http://localhost/api/agenda', { method: 'POST', body: JSON.stringify({ operacao }), headers: { 'Content-Type': 'application/json' } }))

beforeEach(() => {
  jest.clearAllMocks()
  mockFechado.mockResolvedValue({ motivo: 'A casa não abre nesta data.' })
})

describe('o que conta como programação nova numa data', () => {
  it('criar uma data com texto: confere a data', () => {
    expect(dataDeProgramacaoNova('criar', null, foto())).toBe('2026-12-25')
  })

  it('"não vale neste dia" (sem texto), desativada ou de toda semana: não confere', () => {
    expect(dataDeProgramacaoNova('criar', null, foto({ textoCliente: '' }))).toBeNull()
    expect(dataDeProgramacaoNova('criar', null, foto({ ativa: false }))).toBeNull()
    expect(dataDeProgramacaoNova('criar', null, foto({ tipo: 'semanal', inicio: null, diasSemana: [5] }))).toBeNull()
  })

  it('editar: só confere se mudou a data, o texto ou reativou', () => {
    expect(dataDeProgramacaoNova('editar', foto(), foto({ notaInterna: 'nova nota' }))).toBeNull()
    expect(dataDeProgramacaoNova('editar', foto(), foto({ inicio: '2026-12-26' }))).toBe('2026-12-26')
    expect(dataDeProgramacaoNova('editar', foto(), foto({ textoCliente: 'Banda X' }))).toBe('2026-12-25')
    expect(dataDeProgramacaoNova('editar', foto({ ativa: false }), foto())).toBe('2026-12-25')
  })
})

describe('salvar na Agenda com o dia fechado no Reserve Maya', () => {
  it('programação nova num dia fechado: 409 com o motivo, e nada é gravado', async () => {
    mockAlterar.mockResolvedValue({ simulado: true, passos: [{ acao: 'criar', id: null, antes: null, depois: foto() }] })
    const r = await salvar({ acao: 'criar', categoria: 'atracao', tipo: 'data', data: '2026-12-25', texto_cliente: 'DJ Fulano' })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe('Este dia está fechado no Reserve Maya (A casa não abre nesta data.). Para cadastrar programação, abra o dia lá primeiro.')
    expect(mockFechado).toHaveBeenCalledWith('emp-1', '2026-12-25')
    expect(mockAlterar).toHaveBeenCalledTimes(1)
    expect(mockAlterar.mock.calls[0][1].simular).toBe(true)
  })

  it('dia aberto: grava (prévia + gravação)', async () => {
    mockFechado.mockResolvedValue(null)
    mockAlterar
      .mockResolvedValueOnce({ simulado: true, passos: [{ acao: 'criar', id: null, antes: null, depois: foto() }] })
      .mockResolvedValueOnce({ simulado: false, passos: [{ acao: 'criar', id: 'r1', antes: null, depois: foto() }] })
    const r = await salvar({ acao: 'criar', categoria: 'atracao', tipo: 'data', data: '2026-12-25', texto_cliente: 'DJ Fulano' })
    expect(r.status).toBe(201)
    expect(mockAlterar).toHaveBeenCalledTimes(2)
    expect(mockAlterar.mock.calls[1][1].simular).toBe(false)
  })

  it('regra de toda semana: não confere o Reserve Maya', async () => {
    const semanal = foto({ tipo: 'semanal', inicio: null, diasSemana: [5] })
    mockAlterar.mockResolvedValue({ simulado: false, passos: [{ acao: 'criar', id: 'r2', antes: null, depois: semanal }] })
    const r = await salvar({ acao: 'criar', categoria: 'atracao', tipo: 'semanal', dias_semana: [5], texto_cliente: 'DJ Fulano' })
    expect(r.status).toBe(201)
    expect(mockFechado).not.toHaveBeenCalled()
  })
})
