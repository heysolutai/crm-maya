import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'

export async function GET(req: NextRequest) {
  try {
    const { companyId, agentId: authUserId, isSuperAdmin } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const requestedUserId = req.nextUrl.searchParams.get('userId')

    if (!requestedUserId) {
      return NextResponse.json({ error: 'Missing userId' }, { status: 400 })
    }

    // IDOR: usuario regular so consulta seu proprio userId, super-admin pode consultar qualquer um
    const userId = isSuperAdmin ? requestedUserId : authUserId
    if (!isSuperAdmin && requestedUserId !== authUserId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (!userId) {
      return NextResponse.json({ error: 'Missing userId' }, { status: 400 })
    }

    // Get user settings
    const userData = await prisma.user.findUnique({
      where: { id: userId },
      select: { settings: true, fullName: true },
    })

    // Get user role for this company
    let roleData = await prisma.userRole.findFirst({
      where: { userId, companyId },
      select: { role: true },
    })

    // Check for super_admin if no company role
    if (!roleData) {
      roleData = await prisma.userRole.findFirst({
        where: { userId, role: 'super_admin' },
        select: { role: true },
      })
    }

    const userRole = roleData?.role

    // Super admin and company_admin have full access
    if (userRole === 'super_admin' || userRole === 'company_admin') {
      const settings = userData?.settings as any
      return NextResponse.json({
        conversation_access: 'all',
        crm_access: 'full',
        appointments_access: 'full',
        sales_access: 'full',
        can_edit_settings: true,
        message_signature: settings?.permissions?.message_signature || userData?.fullName || '',
      })
    }

    // Get role permissions
    const rolePermissions = await prisma.rolePermission.findFirst({
      where: { companyId, role: userRole || 'viewer' },
    })

    const settings = userData?.settings as any

    if (!rolePermissions) {
      return NextResponse.json({
        conversation_access: 'all',
        crm_access: 'full',
        appointments_access: 'full',
        sales_access: 'full',
        // Sem linha salva o padrao e desligado (igual ao servidor, podeConfigurarIA).
        can_edit_settings: false,
        message_signature: settings?.permissions?.message_signature || userData?.fullName || '',
      })
    }

    return NextResponse.json({
      conversation_access: rolePermissions.conversationAccess,
      crm_access: rolePermissions.crmAccess,
      appointments_access: rolePermissions.appointmentsAccess,
      sales_access: rolePermissions.salesAccess,
      can_edit_settings: rolePermissions.canEditSettings,
      message_signature: settings?.permissions?.message_signature || userData?.fullName || '',
    })
  } catch (error) {
    return handleApiError(error, 'Erro')}
}
