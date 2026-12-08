/**
 * v1.99 - Botão "Testar Reserve Maya" (Super-admin > Sistema): MCP, consulta
 * do calendário e aviso, com mensagens que dizem o que fazer.
 */

import { NextRequest } from 'next/server'

const mockAuth = jest.fn()
jest.mock('@/lib/api/auth', () => ({ authenticate: (...a: unknown[]) => mockAuth(...a) }))
jest.mock('@/lib/system-settings', () => ({ getSystemSettingFresh: async () => 'segredo' }))
const mockPlataforma = jest.fn()
jest.mock('@/lib/ai-tools/reserve-maya-mcp', () => ({ mcpReserveMayaDaPlataforma: () => mockPlataforma() }))
const mockListar = jest.fn()
jest.mock('@/lib/ai-tools/mcp', () => ({ mcpListarFerramentas: (...a: unknown[]) => mockListar(...a) }))
const mockConsulta = jest.fn()
const mockAvisos = jest.fn()
jest.mock('@/lib/reserve-maya/calendario', () => ({
  CHAVE_SEGREDO_AVISO: 'reserve_maya_webhook_secret',
  configuracaoDoCalendario: async () => ({ url: 'https://rm/calendar-query', token: 't' }),
  testarConsultaDoCalendario: (...a: unknown[]) => mockConsulta(...a),
  ultimosAvisos: () => mockAvisos(),
}))
jest.mock('@/lib/db', () => ({
  prisma: {
    inbox: {
      findMany: async () => [
        { channelConfig: {}, company: { name: 'Sem ID' } },
        { channelConfig: { restaurantId: 'a7b5f7e0' }, company: { name: 'Aspas Restaurante' } },
      ],
    },
  },
}))

import { GET } from '@/app/api/admin/system-settings/test-reserve-maya/route'
import { IntegrationHttpError } from '@/lib/ai-tools/http'

const pedir = async () => (await GET(new NextRequest('http://localhost/api/admin/system-settings/test-reserve-maya'))).json()

beforeEach(() => {
  jest.clearAllMocks()
  mockAuth.mockResolvedValue({ isSuperAdmin: true })
  mockPlataforma.mockResolvedValue({ endereco: 'https://mcp', chave: 'c' })
  mockListar.mockResolvedValue([{ name: 'check_availability' }, { name: 'create_reservation' }])
  mockConsulta.mockResolvedValue({ status: 200, dias: [{ aberto: true }, { aberto: false }, { aberto: true }] })
  mockAvisos.mockResolvedValue({ aceito: null, recusado: null })
})

it('só super-admin', async () => {
  mockAuth.mockResolvedValue({ isSuperAdmin: false })
  expect((await GET(new NextRequest('http://localhost/x'))).status).toBe(403)
})

it('tudo certo: MCP, leitura do mês do primeiro restaurante com ID e aviso ainda não recebido', async () => {
  const r = await pedir()
  expect(r.mcp).toEqual({ estado: 'ok', mensagem: 'Conectou: 2 ferramentas no MCP.' })
  expect(mockConsulta.mock.calls[0][0]).toBe('a7b5f7e0')
  expect(r.calendario.estado).toBe('ok')
  expect(r.calendario.mensagem).toMatch(/de Aspas Restaurante: 3 dias, 1 fechado\.$/)
  expect(r.aviso.estado).toBe('pendente')
})

it('chave do MCP recusada e consulta com chave errada: dizem o que conferir', async () => {
  mockListar.mockRejectedValue(new IntegrationHttpError('HTTP 401', 401))
  mockConsulta.mockResolvedValue({ status: 401, dias: [] })
  const r = await pedir()
  expect(r.mcp.mensagem).toBe('O MCP recusou a chave. Confira a chave do MCP.')
  expect(r.calendario.mensagem).toContain('MAYA_CHAT_TOKEN')
})

it('aviso: último aceito mostra quando; recusa mais recente aponta o segredo diferente', async () => {
  mockAvisos.mockResolvedValue({ aceito: { em: '2026-12-08T13:05:00Z', nome: 'Aspas Restaurante' }, recusado: null })
  expect((await pedir()).aviso).toEqual({ estado: 'ok', mensagem: 'Último aviso recebido em 08/12 às 10:05 (Aspas Restaurante).' })

  mockAvisos.mockResolvedValue({ aceito: { em: '2026-12-08T13:05:00Z' }, recusado: { em: '2026-12-08T14:00:00Z' } })
  const r = await pedir()
  expect(r.aviso.estado).toBe('erro')
  expect(r.aviso.mensagem).toContain('MAYA_CHAT_WEBHOOK_SECRET')
})
