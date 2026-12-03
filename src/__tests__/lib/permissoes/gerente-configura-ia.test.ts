/**
 * v1.91 - Gerente configurando a IA.
 *
 * Caso real (Maison, 03/12): o super-admin ligou "Pode editar configurações"
 * do Gerente e a tela respondeu "Missing companyId" (o PUT mandava a empresa
 * só no corpo; o servidor só aceita a empresa do super-admin pelo endereço ou
 * pelo header). E a chave não fazia nada: o gerente não testava a IA, não
 * mexia nas perguntas e respostas nem nas regras.
 */

import { NextRequest } from 'next/server'

const mockPrisma = {
  userRole: { findFirst: jest.fn() },
  rolePermission: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn(), findMany: jest.fn() },
}
const mockSessao = jest.fn()

jest.mock('@/lib/db', () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/auth', () => ({ auth: (...a: unknown[]) => mockSessao(...a) }))
jest.mock('@/lib/api/api-key-utils', () => ({ verifyApiKey: jest.fn() }))
jest.mock('@/lib/mcp-crm/token', () => ({ MCP_ADMIN_HEADER: 'x-mcp-admin', tokenDoLoopbackConfere: jest.fn() }))

import { podeConfigurarIA, isCompanyAdmin } from '@/lib/api/company-admin'
import { authenticate } from '@/lib/api/auth'
import { PUT } from '@/app/api/role-permissions/route'

const EMPRESA = '11111111-1111-4111-8111-111111111111'
const auth = (extra: Record<string, unknown> = {}) => ({ agentId: 'user-1', companyId: EMPRESA, isSuperAdmin: false, ...extra })

beforeEach(() => {
  jest.clearAllMocks()
})

describe('podeConfigurarIA', () => {
  it('administrador: sempre pode', async () => {
    mockPrisma.userRole.findFirst.mockResolvedValue({ role: 'company_admin' })
    expect(await podeConfigurarIA(auth())).toBe(true)
    expect(mockPrisma.rolePermission.findFirst).not.toHaveBeenCalled()
  })

  it('super-admin: sempre pode (sem consultar o banco)', async () => {
    expect(await podeConfigurarIA(auth({ isSuperAdmin: true }))).toBe(true)
    expect(mockPrisma.userRole.findFirst).not.toHaveBeenCalled()
  })

  it('gerente com "Pode configurar a IA" ligado: pode', async () => {
    mockPrisma.userRole.findFirst.mockResolvedValue({ role: 'manager' })
    mockPrisma.rolePermission.findFirst.mockResolvedValue({ canEditSettings: true })
    expect(await podeConfigurarIA(auth())).toBe(true)
    expect(mockPrisma.rolePermission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyId: EMPRESA, role: 'manager' } })
    )
  })

  it('gerente com a chave desligada, ou sem linha salva: não pode (padrão de hoje)', async () => {
    mockPrisma.userRole.findFirst.mockResolvedValue({ role: 'manager' })
    mockPrisma.rolePermission.findFirst.mockResolvedValue({ canEditSettings: false })
    expect(await podeConfigurarIA(auth())).toBe(false)
    mockPrisma.rolePermission.findFirst.mockResolvedValue(null)
    expect(await podeConfigurarIA(auth())).toBe(false)
  })

  it('atendente e visualizador: não podem, mesmo com a chave ligada no papel deles', async () => {
    for (const role of ['agent', 'viewer']) {
      mockPrisma.userRole.findFirst.mockResolvedValue({ role })
      mockPrisma.rolePermission.findFirst.mockResolvedValue({ canEditSettings: true })
      expect(await podeConfigurarIA(auth())).toBe(false)
    }
  })

  it('chave de API (sem usuário): não pode', async () => {
    expect(await podeConfigurarIA(auth({ agentId: null }))).toBe(false)
  })

  it('conexão do WhatsApp continua só do administrador: gerente liberado não passa em isCompanyAdmin', async () => {
    mockPrisma.userRole.findFirst.mockResolvedValue(null) // nao tem papel company_admin
    expect(await isCompanyAdmin(auth())).toBe(false)
  })
})

describe('salvar a permissão pela tela do super-admin', () => {
  const sessaoSuperAdmin = { user: { id: 'admin-1', companyId: null, isSuperAdmin: true } }

  it('authenticate: a empresa vem do endereço (?companyId=), não do corpo', async () => {
    mockSessao.mockResolvedValue(sessaoSuperAdmin)
    const comEndereco = await authenticate(new NextRequest(`http://localhost/api/role-permissions?companyId=${EMPRESA}`, { method: 'PUT' }))
    expect(comEndereco.companyId).toBe(EMPRESA)
    // O erro de produção: só no corpo, o servidor não acha a empresa.
    const soNoCorpo = await authenticate(new NextRequest('http://localhost/api/role-permissions', { method: 'PUT', body: JSON.stringify({ companyId: EMPRESA }) }))
    expect(soNoCorpo.companyId).toBeNull()
  })

  function put(body: unknown) {
    return new NextRequest(`http://localhost/api/role-permissions?companyId=${EMPRESA}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('super-admin liga "Pode configurar a IA" do Gerente: grava can_edit_settings', async () => {
    mockSessao.mockResolvedValue(sessaoSuperAdmin)
    mockPrisma.userRole.findFirst.mockResolvedValue({ id: 'r1', role: 'super_admin' })
    mockPrisma.rolePermission.findFirst.mockResolvedValue({ id: 'perm-gerente' })

    const res = await PUT(put({ companyId: EMPRESA, role: 'manager', can_edit_settings: true }))

    expect(res.status).toBe(200)
    expect(mockPrisma.rolePermission.update).toHaveBeenCalledWith({ where: { id: 'perm-gerente' }, data: { canEditSettings: true } })
  })

  it('valor fora da lista: 400, nada gravado', async () => {
    mockSessao.mockResolvedValue(sessaoSuperAdmin)
    mockPrisma.userRole.findFirst.mockResolvedValue({ id: 'r1', role: 'super_admin' })

    const res = await PUT(put({ role: 'manager', crm_access: 'tudo' }))

    expect(res.status).toBe(400)
    expect(mockPrisma.rolePermission.update).not.toHaveBeenCalled()
    expect(mockPrisma.rolePermission.create).not.toHaveBeenCalled()
  })

  it('gerente tentando se dar a permissão: 403', async () => {
    mockSessao.mockResolvedValue({ user: { id: 'gerente-1', companyId: EMPRESA, isSuperAdmin: false } })
    mockPrisma.userRole.findFirst.mockResolvedValue(null)

    const res = await PUT(put({ role: 'manager', can_edit_settings: true }))

    expect(res.status).toBe(403)
    expect(mockPrisma.rolePermission.update).not.toHaveBeenCalled()
  })
})
