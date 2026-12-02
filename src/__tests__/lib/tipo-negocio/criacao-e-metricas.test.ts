/**
 * v1.83 - tipo de negocio escolhido na criacao da empresa e empresas ativas
 * por tipo no dashboard do super-admin.
 *
 * O que importa garantir: sem tipo (ou com "restaurante") a empresa nasce
 * EXATAMENTE como antes; so "comercial" grava settings.segment.
 */

import { NextRequest } from 'next/server'

const mockPrisma = {
  user: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  userRole: { findFirst: jest.fn(), create: jest.fn() },
  company: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  apiKey: { create: jest.fn() },
  client: { count: jest.fn() },
  message: { count: jest.fn() },
  sale: { findMany: jest.fn() },
}

jest.mock("@/lib/db", () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/api/auth', () => ({
  authenticate: jest.fn().mockResolvedValue({ agentId: 'super-1', companyId: null, isSuperAdmin: true }),
}))

import { POST as criarEmpresa } from '@/app/api/company/create/route'
import { GET as metricas } from '@/app/api/admin/metrics/route'

function pedido(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/company/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const BASE = { companyName: 'Empresa Teste', ownerEmail: 'Dono@Teste.com', ownerPassword: 'senha-forte-1' }

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.userRole.findFirst.mockResolvedValue({ role: 'super_admin' })
  mockPrisma.user.findFirst.mockResolvedValue(null)
  mockPrisma.user.create.mockResolvedValue({ id: 'user-1' })
  mockPrisma.user.update.mockResolvedValue({ id: 'user-1' })
  mockPrisma.company.create.mockResolvedValue({ id: 'company-1' })
  mockPrisma.userRole.create.mockResolvedValue({})
  mockPrisma.apiKey.create.mockResolvedValue({})
  mockPrisma.company.findUnique.mockResolvedValue({ id: 'company-1' })
})

describe('criacao da empresa com tipo de negocio', () => {
  it('sem tipo: nasce exatamente como antes (sem settings)', async () => {
    const res = await criarEmpresa(pedido(BASE))
    expect(res.status).toBe(200)
    expect(mockPrisma.company.create).toHaveBeenCalledWith({
      data: { name: 'Empresa Teste', email: 'dono@teste.com' },
    })
  })

  it('restaurante: igual a sem tipo', async () => {
    const res = await criarEmpresa(pedido({ ...BASE, tipo: 'restaurante' }))
    expect(res.status).toBe(200)
    expect(mockPrisma.company.create).toHaveBeenCalledWith({
      data: { name: 'Empresa Teste', email: 'dono@teste.com' },
    })
  })

  it('comercial: ja nasce com settings.segment = "comercial"', async () => {
    const res = await criarEmpresa(pedido({ ...BASE, tipo: 'comercial' }))
    expect(res.status).toBe(200)
    expect(mockPrisma.company.create).toHaveBeenCalledWith({
      data: { name: 'Empresa Teste', email: 'dono@teste.com', settings: { segment: 'comercial' } },
    })
  })

  it('tipo desconhecido: recusa sem criar nada', async () => {
    const res = await criarEmpresa(pedido({ ...BASE, tipo: 'clinica' }))
    expect(res.status).toBe(400)
    expect(mockPrisma.user.create).not.toHaveBeenCalled()
    expect(mockPrisma.company.create).not.toHaveBeenCalled()
  })
})

describe('dashboard: empresas ativas por tipo', () => {
  it('conta pela mesma regra do sistema (so "comercial" exato)', async () => {
    mockPrisma.company.findMany.mockResolvedValue([
      { settings: { segment: 'comercial' } },
      { settings: {} },
      { settings: null },
      { settings: { segment: 'Comercial' } },
      { settings: { segment: 'restaurante', setup_completed: true } },
    ])
    mockPrisma.client.count.mockResolvedValue(14)
    mockPrisma.message.count.mockResolvedValue(25)
    mockPrisma.sale.findMany.mockResolvedValue([])

    const res = await metricas(new NextRequest('http://localhost/api/admin/metrics'))
    const corpo = await res.json()

    expect(res.status).toBe(200)
    expect(mockPrisma.company.findMany).toHaveBeenCalledWith({ where: { isActive: true }, select: { settings: true } })
    expect(corpo).toEqual({
      activeCompanies: 5,
      totalClients: 14,
      aiMessages: 25,
      totalRevenue: 0,
      porTipo: { restaurante: 4, comercial: 1 },
    })
  })
})
