import { prisma } from '@/lib/db'
import type { AuthResult } from './types'

/**
 * Admin do restaurante (ou super-admin personificando). Acoes que mexem na
 * conexao do WhatsApp ficam restritas a esse papel, igual ao menu "Conexoes".
 * Chamada por API key (n8n) nao tem usuario: nao passa.
 */
export async function isCompanyAdmin(auth: AuthResult): Promise<boolean> {
  if (auth.isSuperAdmin) return true
  if (!auth.agentId || !auth.companyId) return false
  const role = await prisma.userRole.findFirst({
    where: { userId: auth.agentId, companyId: auth.companyId, role: 'company_admin' },
    select: { id: true },
  })
  return Boolean(role)
}

/**
 * Pode configurar a IA (v1.91): testar a IA, perguntas e respostas, prompt,
 * regras e avisos do CRM, qualificacao comercial, Agenda da Casa e Registro
 * da IA.
 *
 * Administrador (e super-admin) sempre. Gerente so quando a empresa ligou
 * "Pode configurar a IA" para o papel Gerente (role_permissions.can_edit_settings).
 * Conexao do WhatsApp, equipe, permissoes, chaves e pausa geral da IA
 * continuam so com o administrador (isCompanyAdmin).
 */
export async function podeConfigurarIA(auth: AuthResult): Promise<boolean> {
  if (auth.isSuperAdmin) return true
  if (!auth.agentId || !auth.companyId) return false
  const papel = await prisma.userRole.findFirst({
    where: { userId: auth.agentId, companyId: auth.companyId },
    select: { role: true },
  })
  if (papel?.role === 'company_admin') return true
  if (papel?.role !== 'manager') return false
  const permissao = await prisma.rolePermission.findFirst({
    where: { companyId: auth.companyId, role: 'manager' },
    select: { canEditSettings: true },
  })
  return permissao?.canEditSettings === true
}
