import { prisma } from '@/lib/db'
import { tipoNegocio, type TipoNegocio } from './tipoNegocio'

/** Tipo de negocio da empresa, lido do banco (Company.settings.segment). */
export async function tipoDaEmpresa(companyId: string): Promise<TipoNegocio> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
  return tipoNegocio(company?.settings)
}
