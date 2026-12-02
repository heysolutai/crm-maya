import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { tipoNegocio } from '@/lib/tipoNegocio'

export async function GET(req: NextRequest) {
  try {
    const { isSuperAdmin } = await authenticate(req)
    if (!isSuperAdmin) {
      return NextResponse.json({ error: 'Super admin access required' }, { status: 403 })
    }

    const thirtyDaysAgo = new Date()
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)

    const [ativas, totalClients, aiMessages, salesData] = await Promise.all([
      prisma.company.findMany({ where: { isActive: true }, select: { settings: true } }),
      prisma.client.count(),
      prisma.message.count({
        where: { senderType: 'ai', createdAt: { gte: thirtyDaysAgo } },
      }),
      prisma.sale.findMany({
        where: { status: 'approved', createdAt: { gte: thirtyDaysAgo } },
        select: { totalAmount: true },
      }),
    ])

    const totalRevenue = salesData.reduce((sum, sale) => sum + Number(sale.totalAmount || 0), 0)

    // Mesma regra do resto do sistema: so settings.segment === "comercial" e Comercial.
    const activeCompanies = ativas.length
    const comercial = ativas.filter((c) => tipoNegocio(c.settings) === 'comercial').length

    return NextResponse.json({
      activeCompanies,
      totalClients,
      aiMessages,
      totalRevenue,
      porTipo: { restaurante: activeCompanies - comercial, comercial },
    })
  } catch (error) {
    return handleApiError(error, 'Erro')}
}
