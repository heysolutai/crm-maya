import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { buildCapabilitiesPrompt, listCompanyTools, toFunctions } from '@/lib/ai-tools/registry'
import { ensureDefaultIntegrations } from '@/lib/ai-tools/seed'
import { resolverAgenteDaConversa } from '@/lib/maestro/agente'

/**
 * GET /api/ai-tools?conversation_id=  (x-api-key)
 *
 * Ferramentas LIGADAS pro restaurante, no formato de function calling da
 * OpenAI, mais o trecho de prompt com o que a IA pode fazer. O orquestrador
 * (Maestro, n8n) busca isto a cada conversa e passa pro modelo: um unico
 * assistente atende qualquer restaurante/segmento.
 *
 * Quem chama esta rota e o n8n (o Maestro monta o roteiro direto): o roteiro
 * vai congelado na v1.77 (roteiro-n8n.ts), para o motor n8n ficar intacto.
 */

const querySchema = z.object({
  conversation_id: z.string().uuid().optional(),
})

export async function GET(req: NextRequest) {
  try {
    const { companyId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })

    const parsed = querySchema.safeParse({
      conversation_id:
        req.nextUrl.searchParams.get('conversation_id') ?? req.nextUrl.searchParams.get('conversationId') ?? undefined,
    })
    if (!parsed.success) {
      return NextResponse.json({ error: 'Dados invalidos', details: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    let agentId: string | null = null
    if (parsed.data.conversation_id) {
      const conv = await prisma.conversation.findFirst({
        where: { id: parsed.data.conversation_id, companyId },
        select: { id: true },
      })
      if (!conv) return NextResponse.json({ error: 'Conversa nao encontrada' }, { status: 404 })
      // O modo do WhatsApp da conversa (ferramentas do CRM ou servidor MCP):
      // sem isto o n8n recebia as ferramentas do CRM mesmo no modo MCP.
      agentId = (await resolverAgenteDaConversa(companyId, conv.id))?.id ?? null
    }

    await ensureDefaultIntegrations()
    const tools = await listCompanyTools(companyId, { agentId })
    return NextResponse.json({
      tools: toFunctions(tools, { n8n: true }),
      prompt: buildCapabilitiesPrompt(tools, { n8n: true }),
    })
  } catch (error) {
    return handleApiError(error, 'Erro ao listar ferramentas')
  }
}
