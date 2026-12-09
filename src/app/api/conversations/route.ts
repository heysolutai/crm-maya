import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { logAction } from '@/lib/services/audit'
import { phoneVariants, canonicalPhone } from '@/lib/api/utils'
import { publishEvent } from '@/lib/realtime'
import { z } from 'zod'
import { handleApiError } from '@/lib/api/errors'
import { concluirAtendimentosDaConversa } from '@/lib/solicitacoes/servico'
import { aoAtualizarConversa } from '@/lib/follow-up/servico'
import { dadosDoAtendimento, iaDaConexao, lerQueryDaLista, montarFiltroDaLista } from '@/lib/conversas/filtro-da-lista'
import { quemAtende } from '@/lib/conversas/atendimento'

const createConversationSchema = z.object({
  companyId: z.string().uuid().optional(),
  company_id: z.string().uuid().optional(),
  phone: z.string().min(1),
  name: z.string().min(1),
  interest: z.string().optional().nullable(),
  source: z.string().optional().nullable(),
  channel: z.string().optional(),
})

const conversationStatusEnum = z.enum(['active', 'pending', 'closed'])

const updateConversationSchema = z.object({
  id: z.string().uuid(),
  status: conversationStatusEnum.optional(),
  transferredTo: z.string().uuid().optional().nullable(),
  summary: z.string().optional().nullable(),
  tags: z.array(z.string()).optional(),
  stage: z.string().optional().nullable(),
  departmentId: z.string().uuid().optional().nullable(),
  aiHandled: z.boolean().optional(),
})

export async function GET(req: NextRequest) {
  try {
    const { companyId, agentId, isSuperAdmin } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })

    const parsed = lerQueryDaLista(req.nextUrl.searchParams)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Parametros invalidos', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      )
    }
    const q = parsed.data
    const where = await montarFiltroDaLista(q, { companyId, agentId, isSuperAdmin })

    const conversations = await prisma.conversation.findMany({
      where,
      // include traz todos os escalares da conversa — inclusive executionUrl,
      // o link da execucao no n8n que o cabecalho abre.
      include: {
        client: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            whatsappLid: true,
            email: true,
            avatarUrl: true,
            aiPaused: true,
            aiPausedUntil: true,
            aiPausedAt: true,
            aiPausedBy: true,
          },
        },
        transferAgent: { select: { fullName: true } },
        department: { select: { id: true, name: true, color: true } },
        inbox: {
          select: {
            id: true,
            displayName: true,
            instanceName: true,
            channelType: true,
            phoneNumber: true,
            // So para calcular "quem atende" (a lista de numeros de teste nao sai daqui).
            aiAgent: { select: { isActive: true, onlyPhone: true } },
          },
        },
        messages: {
          select: { messageText: true, messageType: true, senderType: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { startedAt: 'desc' }],
      take: q.limit,
      skip: q.offset,
    })

    // v1.112: a IA da conexão responde este cliente? (vai pronta; os números de teste ficam aqui)
    const agora = Date.now()
    const comAtendimento = conversations.map((c) => {
      const { inbox, ...resto } = c
      const ia_conexao = iaDaConexao(c)
      const linha = { ...resto, inbox: inbox ? { ...inbox, aiAgent: undefined } : null, ia_conexao }
      return { linha, estado: quemAtende(dadosDoAtendimento(c), agora).estado }
    })
    // O banco já pré-filtrou; aqui fica a regra fina (números de teste, quem pausou).
    const lista = q.atendimento ? comAtendimento.filter((c) => c.estado === q.atendimento) : comAtendimento
    return NextResponse.json(lista.map((c) => c.linha))
  } catch (error) {
    return handleApiError(error, 'Erro ao buscar conversas')
  }
}

export async function POST(req: NextRequest) {
  try {
    const { companyId, agentId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const body = await req.json()

    const validation = createConversationSchema.safeParse(body)
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Dados invalidos', details: validation.error.flatten().fieldErrors },
        { status: 400 }
      )
    }

    const data = validation.data

    const rawPhone = (data.phone || '').replace(/[^0-9]/g, '')
    if (rawPhone.length < 10) {
      return NextResponse.json({ error: 'Número de telefone inválido' }, { status: 400 })
    }

    const variants = phoneVariants(rawPhone)
    const canonical = canonicalPhone(rawPhone)

    const name = data.name.trim()
    const interest = data.interest?.trim() || null
    const source = data.source?.trim() || null

    // Check if client exists: matching em todas as variações (com/sem 9)
    let client = await prisma.client.findFirst({
      where: {
        companyId,
        OR: [
          { phone: { in: variants } },
          { whatsappLid: { in: variants } },
        ],
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })

    // Create client if not found (usa forma canônica)
    if (!client) {
      client = await prisma.client.create({
        data: {
          companyId,
          phone: canonical,
          firstName: name,
          source: source || 'manual',
        },
        select: { id: true },
      })
    } else {
      await prisma.client.update({
        where: { id: client.id },
        data: {
          firstName: name,
          ...(source ? { source } : {}),
        },
      })
    }

    if (interest) {
      await prisma.clientNote.create({
        data: {
          clientId: client.id,
          companyId,
          createdBy: agentId || null,
          note: `Interesse: ${interest}`,
        },
      })
    }

    // Check for existing open conversation (qualquer status != closed)
    const existingConversation = await prisma.conversation.findFirst({
      where: {
        clientId: client.id,
        companyId,
        status: { not: 'closed' },
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    })

    if (existingConversation) {
      return NextResponse.json({ id: existingConversation.id, existing: true })
    }

    // Create new conversation: tratamos P2002 caso o partial unique index
    // (idx_conversations_one_open_per_client) detecte conflito por race condition
    let conversation: { id: string }
    try {
      conversation = await prisma.conversation.create({
        data: {
          clientId: client.id,
          companyId,
          status: 'active',
          channel: (data.channel || 'whatsapp') as any,
          startedAt: new Date(),
        },
        select: { id: true },
      })
    } catch (createErr: any) {
      if (createErr?.code === 'P2002') {
        const racer = await prisma.conversation.findFirst({
          where: {
            clientId: client.id,
            companyId,
            channel: (data.channel || 'whatsapp') as any,
            status: { not: 'closed' },
          },
          orderBy: { updatedAt: 'desc' },
          select: { id: true },
        })
        if (!racer) throw createErr
        return NextResponse.json({ id: racer.id, existing: true })
      }
      throw createErr
    }

    await logAction({
      companyId,
      userId: agentId,
      action: 'CREATE',
      entity: 'conversation',
      entityId: conversation.id,
    })

    await publishEvent(companyId, {
      type: 'conversation:update',
      conversationId: conversation.id,
    })

    return NextResponse.json({ id: conversation.id, existing: false }, { status: 201 })
  } catch (error) {
    return handleApiError(error, 'Erro ao criar conversa')
  }
}

export async function PUT(req: NextRequest) {
  try {
    const { companyId, agentId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const body = await req.json()

    const validation = updateConversationSchema.safeParse(body)
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Dados invalidos', details: validation.error.flatten().fieldErrors },
        { status: 400 }
      )
    }

    const { id, ...updates } = validation.data

    const existing = await prisma.conversation.findFirst({ where: { id, companyId } })
    if (!existing) return NextResponse.json({ error: 'Nao encontrado' }, { status: 404 })

    // IDOR: atendente e departamento de destino vem do body — precisam ser
    // deste restaurante, senao a conversa seria entregue a outra empresa.
    if (updates.transferredTo) {
      const alvo = await prisma.user.findFirst({
        where: {
          id: updates.transferredTo,
          isActive: true,
          OR: [{ companyId }, { userRoles: { some: { companyId } } }],
        },
        select: { id: true },
      })
      if (!alvo) return NextResponse.json({ error: 'Atendente invalido' }, { status: 400 })
    }
    if (updates.departmentId) {
      const dept = await prisma.department.findFirst({
        where: { id: updates.departmentId, companyId },
        select: { id: true },
      })
      if (!dept) return NextResponse.json({ error: 'Departamento invalido' }, { status: 400 })
    }

    // endedAt e a data REAL de fechamento: o dashboard conta "finalizadas no
    // periodo" por ele (updatedAt sobe em qualquer edicao). Reabrir limpa.
    const statusChanged = updates.status !== undefined && updates.status !== existing.status
    const endedAtPatch = !statusChanged
      ? {}
      : updates.status === 'closed'
        ? { endedAt: new Date() }
        : { endedAt: null }

    const conversation = await prisma.conversation.update({
      where: { id },
      data: { ...updates, ...endedAtPatch },
    })

    await logAction({
      companyId,
      userId: agentId,
      action: 'UPDATE',
      entity: 'conversation',
      entityId: conversation.id,
    })

    await publishEvent(companyId, {
      type: 'conversation:update',
      conversationId: conversation.id,
    })

    // Conversa encerrada: o atendimento humano aberto dela vira "resolvido"
    // em Solicitacoes (eventos seguem: a venda continua). Nunca lanca.
    if (statusChanged && updates.status === 'closed') {
      await concluirAtendimentosDaConversa(companyId, conversation.id)
    }

    // Follow-up por etiqueta (v1.86): colocar a etiqueta "Follow-up" (pessoa
    // logada) agenda as etapas; tirar ou encerrar a conversa cancela. A tela
    // recebe o resultado em `followUp` para explicar o que aconteceu. Nunca lanca.
    const followUp = await aoAtualizarConversa({
      companyId,
      conversationId: conversation.id,
      tagsAntes: existing.tags,
      tagsDepois: updates.tags,
      encerrou: statusChanged && updates.status === 'closed',
      porPessoa: !!agentId,
    })

    // Transferencia direta a um agente (muda transferredTo): notifica o alvo.
    // Transferencia pra fila/departamento passa pelo /api/messaging/transfer.
    if (updates.transferredTo && updates.transferredTo !== existing.transferredTo) {
      const client = conversation.clientId
        ? await prisma.client.findUnique({
            where: { id: conversation.clientId },
            select: { firstName: true, lastName: true },
          })
        : null
      const clientName = client
        ? `${client.firstName ?? ''} ${client.lastName ?? ''}`.trim() || null
        : null
      await publishEvent(companyId, {
        type: 'conversation:transferred',
        conversationId: conversation.id,
        targetUserId: updates.transferredTo,
        status: 'active',
        clientName,
      })
    }

    return NextResponse.json(followUp ? { ...conversation, followUp } : conversation)
  } catch (error) {
    return handleApiError(error, 'Erro ao atualizar conversa')
  }
}
