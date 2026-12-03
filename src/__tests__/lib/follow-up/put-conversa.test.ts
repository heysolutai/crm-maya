/**
 * v1.86 - PUT /api/conversations liga a etiqueta à regra do follow-up e
 * devolve o resultado em `followUp` (a tela usa para o aviso).
 */

import { NextRequest } from 'next/server'

const mockPrisma = {
  conversation: { findFirst: jest.fn(), update: jest.fn() },
}
const mockAoAtualizar = jest.fn()
const mockAuth = jest.fn()

jest.mock('@/lib/db', () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/api/auth', () => ({ authenticate: (...a: unknown[]) => mockAuth(...a) }))
jest.mock('@/lib/services/audit', () => ({ logAction: jest.fn() }))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
jest.mock('@/lib/solicitacoes/servico', () => ({ concluirAtendimentosDaConversa: jest.fn() }))
jest.mock('@/lib/follow-up/servico', () => ({ aoAtualizarConversa: (...a: unknown[]) => mockAoAtualizar(...a) }))

import { PUT } from '@/app/api/conversations/route'

const ID = '11111111-1111-4111-8111-111111111111'

function put(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/conversations', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.conversation.findFirst.mockResolvedValue({ id: ID, status: 'active', tags: ['Interessado'], transferredTo: null })
  mockPrisma.conversation.update.mockResolvedValue({ id: ID, status: 'active', tags: ['Interessado', 'Follow-up'] })
})

it('atendente colocou a etiqueta: chama a regra como pessoa e devolve o aviso', async () => {
  mockAuth.mockResolvedValue({ agentId: 'user-1', companyId: 'company-1', isSuperAdmin: false })
  mockAoAtualizar.mockResolvedValue({ acao: 'iniciado', agendadas: 2, primeira: '2026-12-04T15:00:00.000Z', motivo: null })

  const res = await PUT(put({ id: ID, tags: ['Interessado', 'Follow-up'] }))
  const corpo = await res.json()

  expect(res.status).toBe(200)
  expect(mockAoAtualizar).toHaveBeenCalledWith({
    companyId: 'company-1',
    conversationId: ID,
    tagsAntes: ['Interessado'],
    tagsDepois: ['Interessado', 'Follow-up'],
    encerrou: false,
    porPessoa: true,
  })
  expect(corpo.followUp).toEqual({ acao: 'iniciado', agendadas: 2, primeira: '2026-12-04T15:00:00.000Z', motivo: null })
  expect(corpo.tags).toEqual(['Interessado', 'Follow-up'])
})

it('chave de API: chama a regra como integração (não é pessoa)', async () => {
  mockAuth.mockResolvedValue({ agentId: null, companyId: 'company-1', isSuperAdmin: false })
  mockAoAtualizar.mockResolvedValue(null)

  const res = await PUT(put({ id: ID, tags: ['Interessado', 'Follow-up'] }))
  const corpo = await res.json()

  expect(mockAoAtualizar).toHaveBeenCalledWith(expect.objectContaining({ porPessoa: false }))
  expect(corpo).not.toHaveProperty('followUp')
})

it('encerrar a conversa avisa a regra', async () => {
  mockAuth.mockResolvedValue({ agentId: 'user-1', companyId: 'company-1', isSuperAdmin: false })
  mockPrisma.conversation.update.mockResolvedValue({ id: ID, status: 'closed', tags: ['Interessado'] })
  mockAoAtualizar.mockResolvedValue(null)

  await PUT(put({ id: ID, status: 'closed' }))

  expect(mockAoAtualizar).toHaveBeenCalledWith(expect.objectContaining({ encerrou: true, tagsDepois: undefined }))
})
