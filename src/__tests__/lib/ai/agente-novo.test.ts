/**
 * v1.94 - Agente de canal novo nasce no Maestro com GPT-5.6 Luna, raciocínio baixo.
 *
 * O que importa garantir:
 *  - todo caminho que cria agente grava o motor e o modelo novos;
 *  - o Maestro usa MESMO esse modelo (não cai no padrão por falta do fornecedor);
 *  - agentes que já existem e o padrão da plataforma não mudam.
 */

const mockPrisma = {
  inbox: { findUnique: jest.fn(), update: jest.fn(), findFirst: jest.fn() },
  company: { findUnique: jest.fn(), findFirst: jest.fn() },
  aiAgent: { create: jest.fn() },
}
const mockAuth = jest.fn()

jest.mock('@/lib/db', () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/api/auth', () => ({ authenticate: (...a: unknown[]) => mockAuth(...a) }))
jest.mock('@/lib/security-log', () => ({ logSecurityEvent: jest.fn() }))

import { NextRequest } from 'next/server'
import { ensureInboxAiAgent } from '@/lib/api/inbox-ai-agent'
import { COMPORTAMENTO_DO_AGENTE_NOVO, comportamentoDoAgenteNovo } from '@/lib/ai/agente-novo'
import { lerConfigMaestro } from '@/lib/maestro/config'
import { AI_MODELS, DEFAULT_BEHAVIOR_SETTINGS, situacaoDoModelo } from '@/lib/aiConfig'
import { POST } from '@/app/api/ai-configurations/route'

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.company.findUnique.mockResolvedValue({ name: 'Casa Nova' })
  mockPrisma.company.findFirst.mockResolvedValue({ name: 'Casa Nova' })
  mockPrisma.aiAgent.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
})

describe('canal novo', () => {
  it('o agente nasce no Maestro com GPT-5.6 Luna e raciocínio baixo', async () => {
    mockPrisma.inbox.findUnique.mockResolvedValue({ aiAgentId: null })

    await ensureInboxAiAgent('inbox-1', 'company-1', 'WhatsApp da Casa')

    const data = mockPrisma.aiAgent.create.mock.calls[0][0].data
    expect(data.engine).toBe('maestro')
    expect(data.behaviorSettings).toEqual({ preferred_model: 'gpt-5.6-luna', model_provider: 'openai', reasoning_effort: 'low' })
    expect(data.companyId).toBe('company-1')
    expect(mockPrisma.inbox.update).toHaveBeenCalledWith({ where: { id: 'inbox-1' }, data: { aiAgentId: data.id } })
  })

  it('espelho (IA desligada) também nasce no Maestro, só com a IA desligada', async () => {
    mockPrisma.inbox.findUnique.mockResolvedValue({ aiAgentId: null })
    await ensureInboxAiAgent('inbox-2', 'company-1', 'Espelho', { iaLigada: false })
    const data = mockPrisma.aiAgent.create.mock.calls[0][0].data
    expect(data.engine).toBe('maestro')
    expect(data.isActive).toBe(false)
  })

  it('inbox que já tem agente: nada é criado nem mudado', async () => {
    mockPrisma.inbox.findUnique.mockResolvedValue({ aiAgentId: 'agente-antigo' })
    await ensureInboxAiAgent('inbox-3', 'company-1', 'Antigo')
    expect(mockPrisma.aiAgent.create).not.toHaveBeenCalled()
    expect(mockPrisma.inbox.update).not.toHaveBeenCalled()
  })
})

describe('o Maestro usa esse modelo de verdade', () => {
  it('GPT-5.6 Luna com raciocínio baixo (pela Responses API), sem cair no padrão', () => {
    const config = lerConfigMaestro({ prompts: {}, behaviorSettings: comportamentoDoAgenteNovo(), apiKeys: {} })
    expect(config.modelo).toBe('gpt-5.6-luna')
    expect(config.fornecedor).toBe('openai')
    expect(config.raciocinio).toBe('low')
    expect(config.formato).toBe('responses')
    expect(config.temperatura).toBeNull()
  })

  it('o modelo existe na lista, aceita raciocínio baixo e não tem data para sair', () => {
    const modelo = AI_MODELS.find((m) => m.value === COMPORTAMENTO_DO_AGENTE_NOVO.preferred_model)
    expect(modelo?.raciocinio).toContain('low')
    expect(situacaoDoModelo(modelo)).toBeNull()
  })
})

describe('o que já existe não muda', () => {
  it('agente sem modelo salvo continua no padrão da plataforma', () => {
    expect(DEFAULT_BEHAVIOR_SETTINGS.preferred_model).toBe('gpt-4.1-mini-2025-04-14')
    expect(lerConfigMaestro({ prompts: {}, behaviorSettings: {}, apiKeys: {} }).modelo).toBe('gpt-4.1-mini-2025-04-14')
  })

  it('o que vier explícito na criação vale por cima do padrão', () => {
    expect(comportamentoDoAgenteNovo({ preferred_model: 'gpt-5.6-terra', use_emojis: false })).toEqual({
      preferred_model: 'gpt-5.6-terra',
      model_provider: 'openai',
      reasoning_effort: 'low',
      use_emojis: false,
    })
  })
})

describe('criação pela API (POST /api/ai-configurations)', () => {
  const post = (body: unknown) =>
    POST(new NextRequest('http://localhost/api/ai-configurations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))

  it('também nasce no Maestro com o modelo novo; settings do corpo valem por cima', async () => {
    mockAuth.mockResolvedValue({ companyId: 'company-1', agentId: 'user-1', isSuperAdmin: false })
    const res = await post({ name: 'Agente', behavior_settings: { use_emojis: false } })
    expect(res.status).toBe(200)
    const data = mockPrisma.aiAgent.create.mock.calls[0][0].data
    expect(data.engine).toBe('maestro')
    expect(data.companyId).toBe('company-1')
    expect(data.behaviorSettings).toEqual({ preferred_model: 'gpt-5.6-luna', model_provider: 'openai', reasoning_effort: 'low', use_emojis: false })
  })

  it('sem empresa: 403 e nada criado', async () => {
    mockAuth.mockResolvedValue({ companyId: null, agentId: 'user-1' })
    expect((await post({ name: 'Agente' })).status).toBe(403)
    expect(mockPrisma.aiAgent.create).not.toHaveBeenCalled()
  })
})
