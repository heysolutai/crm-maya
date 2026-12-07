import { NextRequest, NextResponse } from 'next/server'
import { authenticate } from '@/lib/api/auth'
import { prisma } from '@/lib/db'
import { listaDeInstanciasDisponivel, listarInstanciasDoServidor, servidorPadraoUazapi } from '@/lib/channels/uazapi-instancias'

/**
 * Instâncias do servidor UazAPI padrão (o do Reserve Maya), para o "Usar token
 * existente" sem colar o token (v1.98). Só super-admin: a lista tem as
 * instâncias de todos os restaurantes do servidor. Nenhum token sai daqui.
 *
 * GET -> { disponivel, servidor, instancias: [{ id, nome, numero, perfil, conectada, noCrm }] }
 *   noCrm: nome da empresa que já usa essa instância no CRM (evita ligar duas vezes).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticate(req)
  if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Só o super-admin vê as instâncias do servidor.' }, { status: 403 })

  try {
    const servidor = servidorPadraoUazapi()
    if (!listaDeInstanciasDisponivel()) {
      return NextResponse.json({ disponivel: false, servidor: servidor || null, instancias: [] })
    }
    const instancias = await listarInstanciasDoServidor()
    const usadas = await prisma.inbox.findMany({
      where: { channelType: 'uazapi', instanceName: { in: instancias.map((i) => i.nome) } },
      select: { instanceName: true, company: { select: { name: true } } },
    })
    const empresaDa = new Map(usadas.map((u) => [u.instanceName, u.company?.name ?? 'outra empresa']))
    return NextResponse.json({
      disponivel: true,
      servidor,
      instancias: instancias.map((i) => ({ ...i, noCrm: empresaDa.get(i.nome) ?? null })),
    })
  } catch (error) {
    console.error('[uazapi/instancias] falha ao listar:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Não consegui ler as instâncias do servidor. Tente de novo ou cole o token.' }, { status: 502 })
  }
}
