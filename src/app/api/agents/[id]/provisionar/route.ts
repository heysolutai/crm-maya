import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { getAdapter } from '@/lib/channels/registry'
import { respondToChannelError } from '@/lib/channels/api-helpers'
import { ChannelError } from '@/lib/channels/errors'
import { handleApiError } from '@/lib/api/errors'
import { publicWebhookUrl } from '@/lib/channels/webhook-url'
import { ehConexaoPendente, semMarcaPendente } from '@/lib/channels/conectar-depois'

/**
 * Comercial "Conectar depois": cria AGORA a instancia de uma conexao que
 * nasceu sem numero. Mesmo provisionamento da criacao normal (POST
 * /api/agents, modo 'create'): credencial salva da empresa ou a do ambiente,
 * webhook apontado para esta inbox. Depois a aba Conexao mostra o QR Code.
 *
 * So age em conexao pendente (sem token); qualquer outra responde 409 e nao
 * toca em nada.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    const { companyId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })

    const inbox = await prisma.inbox.findFirst({ where: { id, companyId } })
    if (!inbox) return NextResponse.json({ error: 'Conexao nao encontrada' }, { status: 404 })

    if (inbox.channelType !== 'uazapi' || !ehConexaoPendente(inbox.channelConfig, inbox.instanceApiKey)) {
      return NextResponse.json({ error: 'Esta conexao ja tem numero configurado.' }, { status: 409 })
    }

    // Mesmas credenciais da criacao: a salva da empresa ou a do ambiente.
    const salva = await prisma.channelCredential.findUnique({
      where: { companyId_channelType: { companyId, channelType: 'uazapi' } },
    })
    const serverUrl = salva?.serverUrl || process.env.UAZAPI_BASE_URL || ''
    const serverApiKey = salva?.serverApiKey || process.env.WHATSAPP_ADMIN_TOKEN || ''

    const result = await getAdapter('uazapi').provision({
      companyId,
      displayName: inbox.displayName || inbox.instanceName,
      serverUrl,
      serverApiKey,
      phoneNumber: inbox.phoneNumber || undefined,
      webhookUrl: publicWebhookUrl(req, 'uazapi', inbox.id),
    })

    const atualizada = await prisma.inbox.update({
      where: { id: inbox.id },
      data: {
        instanceName: result.providerInstanceName,
        apiUrl: result.apiUrl,
        instanceApiKey: result.instanceApiKey,
        channelConfig: { ...semMarcaPendente(inbox.channelConfig), ...result.channelConfig } as Prisma.InputJsonValue,
        metadata: result.metadata as Prisma.InputJsonValue,
        qrCode: result.qrCode || null,
        status: result.status ?? (result.qrCode ? 'connecting' : 'disconnected'),
        errorMessage: null,
        ...(result.phoneNumber ? { phoneNumber: result.phoneNumber } : {}),
        ...(result.status === 'connected' ? { lastConnectedAt: new Date() } : {}),
      },
    })

    return NextResponse.json({ ok: true, status: atualizada.status, tem_qr: !!atualizada.qrCode })
  } catch (error) {
    // Erro do provedor: mensagem legivel. Sem agentId de proposito: a conexao
    // continua pendente (o provedor nao criou nada) e pode tentar de novo.
    if (error instanceof ChannelError) {
      return respondToChannelError(error, { contextLog: 'agents:provisionar' })
    }
    // Login ausente vira 401; o resto, mensagem generica (detalhe so no log).
    return handleApiError(error, 'agents:provisionar')
  }
}
