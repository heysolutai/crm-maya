/**
 * v1.83 - Comercial "Conectar depois": conexao criada sem numero para
 * configurar e testar a IA antes; o numero entra depois (/provisionar).
 *
 * O que importa garantir:
 *  - so o Comercial cria sem numero, e nada e criado no provedor;
 *  - o restaurante e recusado nesse modo ('create' segue provisionando);
 *  - /provisionar so age em conexao pendente e tira a marca de pendente;
 *  - o QR de conexao pendente responde 409 sem chamar o provedor.
 */

import { NextRequest } from 'next/server'

const mockPrisma = {
  inbox: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() },
  channelCredential: { findUnique: jest.fn(), upsert: jest.fn() },
  aiAgent: { findFirst: jest.fn(), create: jest.fn() },
}
const mockAdapter = { provision: jest.fn(), getQrCode: jest.fn(), remove: jest.fn() }
const mockTipo = jest.fn()
const mockEnsureAgent = jest.fn()

jest.mock('@/lib/db', () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/api/auth', () => ({
  authenticate: jest.fn().mockResolvedValue({ agentId: 'user-1', companyId: 'company-1', isSuperAdmin: false }),
}))
jest.mock('@/lib/tipoNegocio.server', () => ({ tipoDaEmpresa: (...a: unknown[]) => mockTipo(...a) }))
jest.mock('@/lib/api/inbox-ai-agent', () => ({ ensureInboxAiAgent: (...a: unknown[]) => mockEnsureAgent(...a) }))
jest.mock('@/lib/channels/registry', () => ({
  getAdapter: () => mockAdapter,
  hasAdapter: () => true,
}))

import { POST as criarConexao, DELETE as removerConexao } from '@/app/api/agents/route'
import { POST as provisionar } from '@/app/api/agents/[id]/provisionar/route'
import { GET as buscarQr } from '@/app/api/agents/[id]/qr/route'

function pedido(url: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const PENDENTE = {
  id: 'inbox-1',
  companyId: 'company-1',
  channelType: 'uazapi',
  instanceName: 'pendente-abc',
  displayName: 'Comercial',
  phoneNumber: null,
  apiUrl: null,
  instanceApiKey: null,
  channelConfig: { pendente: true, outro: 'fica' },
  metadata: null,
  status: 'disconnected',
}

beforeEach(() => {
  jest.clearAllMocks()
  mockEnsureAgent.mockResolvedValue(undefined)
  mockPrisma.inbox.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'inbox-1', ...data }))
  mockPrisma.inbox.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...PENDENTE, ...data }))
  mockPrisma.channelCredential.findUnique.mockResolvedValue(null)
  mockAdapter.provision.mockResolvedValue({
    providerInstanceName: 'inst-real',
    instanceApiKey: 'token-real',
    apiUrl: 'https://uazapi.exemplo',
    channelConfig: { webhook: 'ok' },
    metadata: {},
    qrCode: 'data:image/png;base64,QR',
    status: 'connecting',
  })
})

describe('criar conexao com "Conectar depois"', () => {
  it('Comercial: cria sem numero e nao chama o provedor', async () => {
    mockTipo.mockResolvedValue('comercial')
    mockPrisma.inbox.findUnique.mockImplementation(async () => ({ ...PENDENTE, channelConfig: { pendente: true } }))

    const res = await criarConexao(
      pedido('http://localhost/api/agents', 'POST', { channelType: 'uazapi', displayName: 'Comercial', mode: 'depois' })
    )
    const corpo = await res.json()

    expect(res.status).toBe(201)
    expect(mockAdapter.provision).not.toHaveBeenCalled()
    const dados = mockPrisma.inbox.create.mock.calls[0][0].data
    expect(dados.instanceName).toMatch(/^pendente-/)
    expect(dados.channelConfig).toEqual({ pendente: true })
    expect(dados.status).toBe('disconnected')
    expect(mockEnsureAgent).toHaveBeenCalledWith('inbox-1', 'company-1', 'Comercial')
    expect(corpo.pendente).toBe(true)
  })

  it('Restaurante: "depois" e recusado sem criar nada', async () => {
    mockTipo.mockResolvedValue('restaurante')
    const res = await criarConexao(
      pedido('http://localhost/api/agents', 'POST', { channelType: 'uazapi', displayName: 'Casa', mode: 'depois' })
    )
    expect(res.status).toBe(400)
    expect(mockPrisma.inbox.create).not.toHaveBeenCalled()
    expect(mockAdapter.provision).not.toHaveBeenCalled()
  })

  it('"create" segue provisionando como sempre', async () => {
    mockPrisma.inbox.findUnique.mockResolvedValue({ ...PENDENTE, instanceApiKey: 'token-real', channelConfig: {} })
    const res = await criarConexao(
      pedido('http://localhost/api/agents', 'POST', { channelType: 'uazapi', displayName: 'Casa', mode: 'create' })
    )
    expect(res.status).toBe(201)
    expect(mockAdapter.provision).toHaveBeenCalledTimes(1)
    expect(mockTipo).not.toHaveBeenCalled()
  })
})

describe('/provisionar (conectar o numero depois)', () => {
  const ctx = { params: Promise.resolve({ id: 'inbox-1' }) }

  it('conexao pendente: cria a instancia, aponta o webhook e tira a marca', async () => {
    mockPrisma.inbox.findFirst.mockResolvedValue(PENDENTE)
    const res = await provisionar(pedido('http://localhost/api/agents/inbox-1/provisionar', 'POST'), ctx)
    const corpo = await res.json()

    expect(res.status).toBe(200)
    expect(corpo).toEqual({ ok: true, status: 'connecting', tem_qr: true })
    expect(mockPrisma.inbox.findFirst).toHaveBeenCalledWith({ where: { id: 'inbox-1', companyId: 'company-1' } })
    expect(mockAdapter.provision.mock.calls[0][0].webhookUrl).toMatch(/\/api\/webhooks\/whatsapp\?agentId=inbox-1$/)
    const dados = mockPrisma.inbox.update.mock.calls[0][0].data
    expect(dados.instanceApiKey).toBe('token-real')
    expect(dados.channelConfig).toEqual({ outro: 'fica', webhook: 'ok' })
  })

  it('conexao que ja tem numero: 409 sem tocar no provedor', async () => {
    mockPrisma.inbox.findFirst.mockResolvedValue({ ...PENDENTE, instanceApiKey: 'token-real' })
    const res = await provisionar(pedido('http://localhost/api/agents/inbox-1/provisionar', 'POST'), ctx)
    expect(res.status).toBe(409)
    expect(mockAdapter.provision).not.toHaveBeenCalled()
    expect(mockPrisma.inbox.update).not.toHaveBeenCalled()
  })

  it('conexao de outra empresa: 404', async () => {
    mockPrisma.inbox.findFirst.mockResolvedValue(null)
    const res = await provisionar(pedido('http://localhost/api/agents/inbox-9/provisionar', 'POST'), ctx)
    expect(res.status).toBe(404)
    expect(mockAdapter.provision).not.toHaveBeenCalled()
  })
})

describe('QR e exclusao de conexao pendente', () => {
  it('QR: 409 com aviso, sem chamar o provedor', async () => {
    mockPrisma.inbox.findFirst.mockResolvedValue(PENDENTE)
    const res = await buscarQr(pedido('http://localhost/api/agents/inbox-1/qr', 'GET'), {
      params: Promise.resolve({ id: 'inbox-1' }),
    })
    const corpo = await res.json()
    expect(res.status).toBe(409)
    expect(corpo.code).toBe('SEM_NUMERO')
    expect(mockAdapter.getQrCode).not.toHaveBeenCalled()
  })

  it('excluir: apaga local sem chamar o provedor', async () => {
    mockPrisma.inbox.findFirst.mockResolvedValue(PENDENTE)
    mockPrisma.inbox.delete.mockResolvedValue(PENDENTE)
    const res = await removerConexao(pedido('http://localhost/api/agents?id=inbox-1', 'DELETE'))
    expect(res.status).toBe(200)
    expect(mockAdapter.remove).not.toHaveBeenCalled()
    expect(mockPrisma.inbox.delete).toHaveBeenCalledWith({ where: { id: 'inbox-1' } })
  })
})
