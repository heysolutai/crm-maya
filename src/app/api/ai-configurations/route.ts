import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { normalizeCompanySlug, buildAgentMemoryKey } from '@/lib/api/utils'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { handleApiError } from '@/lib/api/errors'
import { redactAiApiKeys, mergeAiApiKeys } from '@/lib/api/redact'
import { logSecurityEvent } from '@/lib/security-log'
import { consolidatePrompt } from '@/lib/promptConsolidation'
import { historicoComTroca } from '@/lib/promptHistorico'
import { extractChoices } from '@/lib/agentSimpleConfig'
import { juntarNumerosTeste, MAX_NUMEROS_TESTE, numerosDoTeste } from '@/lib/ai/so-um-numero'
import { limparPersonalidade, personalidadeSchema } from '@/lib/personalidade'
import { MOTOR_DO_AGENTE_NOVO, comportamentoDoAgenteNovo } from '@/lib/ai/agente-novo'

/**
 * Painel de Personalidade (v1.93): o que vai em behavior_settings.personalidade
 * e validado aqui, campo a campo (o resto de behavior_settings segue livre,
 * como sempre). Devolve as settings com a personalidade limpa, ou o erro.
 */
function conferirPersonalidade(
  b: Record<string, unknown> | undefined
): { ok: true; settings: Record<string, unknown> | undefined } | { ok: false; detalhes: Record<string, string[] | undefined> } {
  if (!b || b.personalidade === undefined || b.personalidade === null) return { ok: true, settings: b }
  const r = personalidadeSchema.safeParse(b.personalidade)
  if (!r.success) return { ok: false, detalhes: r.error.flatten().fieldErrors as Record<string, string[] | undefined> }
  return { ok: true, settings: { ...b, personalidade: limparPersonalidade(r.data) } }
}

/**
 * Normaliza o campo `prompts` do agente pra resposta: consolida os esquemas
 * antigos (n8n / legado) num unico `prompt_completo` e descarta as chaves
 * espalhadas repetidas. Preserva apenas `simple` (snapshot do formulario do
 * modo simples: usado pra restaurar o estado dos botoes).
 *
 * Nao altera o banco: so o formato do retorno. Assim o front sempre recebe o
 * prompt no lugar certo, sem duplicidade.
 */
function normalizePrompts(raw: any): Record<string, unknown> {
  const p = (raw || {}) as Record<string, unknown>
  const out: Record<string, unknown> = { prompt_completo: consolidatePrompt(p) }
  if (p.simple && typeof p.simple === 'object') {
    out.simple = p.simple
  }
  // v1.111: formulario do modo simples do Comercial (so existe em empresa Comercial).
  if (p.simple_comercial && typeof p.simple_comercial === 'object') {
    out.simple_comercial = p.simple_comercial
  }
  return out
}

// Monta o agente pra resposta: consolida os prompts e extrai as `choices`
// (tom de voz, verbosidade, capacidades) do modo simples.
//
// revealKeys: as apiKeys (OpenAI etc.) sao dinamicas por cliente e o n8n
// precisa da chave REAL. Entao:
//  - x-api-key (n8n / server-to-server) -> revealKeys=true, chave em texto puro
//  - sessao (navegador/painel)          -> revealKeys=false, chave mascarada
// Assim o segredo nunca vaza pro front, mas o n8n consegue usar.
const mapAgent = (a: any, revealKeys = false) => ({
  ...a,
  apiKeys: revealKeys ? (a?.apiKeys ?? {}) : redactAiApiKeys(a?.apiKeys),
  prompts: normalizePrompts(a?.prompts),
  choices: extractChoices(a?.prompts),
})

/**
 * Etapa de follow-up. Antes era z.any(): qualquer coisa gravada aqui (inclusive
 * a resposta conversacional de um modelo, vinda de um fluxo do n8n) virava
 * mensagem enviada ao cliente 24h depois, sem ninguem ver. Agora a etapa
 * precisa ter a forma certa e a mensagem precisa parecer mensagem.
 */
const followUpStageSchema = z.object({
  order: z.coerce.number().int().min(1).max(50),
  delay_hours: z.coerce.number().int().min(1).max(24 * 365),
  message: z
    .string()
    .trim()
    .min(1, 'Mensagem da etapa vazia')
    .max(1000, 'Mensagem da etapa acima de 1000 caracteres'),
  enabled: z.boolean().optional().default(true),
})

/**
 * "Invalid request data" sozinho nao diz nada a quem esta na tela: o motivo
 * fica so no `details`, que o toast nao mostra. Aqui o campo e o motivo entram
 * na propria mensagem.
 */
function erroDeValidacao(erro: z.ZodError): string {
  const porCampo = erro.flatten().fieldErrors as Record<string, string[] | undefined>
  const campos = Object.entries(porCampo)
    .map(([campo, msgs]) => `${campo}: ${(msgs || []).join(', ')}`)
    .filter(Boolean)
  return campos.length ? `Dados invalidos. ${campos.join(' | ')}` : 'Dados invalidos'
}

const createAiConfigurationSchema = z.object({
  company_id: z.string().uuid('Invalid company_id format').optional(),
  name: z.string().min(1, 'Name is required'),
  prompts: z.record(z.string(), z.any()).optional(),
  is_active: z.boolean().optional().default(true),
  // Inbox a vincular ao agente IA recem-criado (opcional; agora M:1).
  whatsapp_instance_id: z.string().uuid('Invalid whatsapp_instance_id format').optional(),
  follow_up_stages: z.array(followUpStageSchema).max(50).optional(),
  follow_up_enabled: z.boolean().optional().default(false),
  api_keys: z.record(z.string(), z.any()).optional(),
  behavior_settings: z.record(z.string(), z.any()).optional(),
  created_by: z.string().optional(),
});

const updateAiConfigurationSchema = z.object({
  id: z.string().uuid('Invalid id format'),
  name: z.string().min(1, 'Name is required').optional(),
  prompts: z.record(z.string(), z.any()).optional(),
  is_active: z.boolean().optional(),
  /**
   * IA ligada so para estes telefones (teste). Lista ou texto separado por
   * virgula. null, vazio ou lista vazia = para todos. Guarda so os digitos,
   * sem repetidos, separados por virgula.
   */
  only_phone: z
    // Teto alto so contra abuso: o limite de verdade (MAX_NUMEROS_TESTE) e o refine abaixo, com mensagem clara.
    .union([z.string().max(2000), z.array(z.string().max(30)).max(200)])
    .transform((v) => numerosDoTeste(Array.isArray(v) ? v.join(',') : v))
    .refine((ns) => ns.every((n) => n.length >= 10 && n.length <= 13), 'Telefone inválido: use DDD + número')
    .refine((ns) => ns.length <= MAX_NUMEROS_TESTE, `No máximo ${MAX_NUMEROS_TESTE} números de teste`)
    .transform((ns) => juntarNumerosTeste(ns))
    .nullable()
    .optional(),
  whatsapp_instance_id: z.string().uuid('Invalid whatsapp_instance_id format').optional().nullable(),
  follow_up_stages: z.array(followUpStageSchema).max(50).optional(),
  follow_up_enabled: z.boolean().optional(),
  api_keys: z.record(z.string(), z.any()).optional(),
  behavior_settings: z.record(z.string(), z.any()).optional(),
  knowledge: z.any().optional(),
  memory_key: z.string().optional().nullable(),
  products_knowledge: z.string().optional().nullable(),
  n8n_webhook_url: z
    .string()
    .url()
    .refine((v) => {
      // Bloqueia SSRF: nao deixa apontar pra loopback / redes internas.
      try {
        const h = new URL(v).hostname.toLowerCase()
        if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '[::1]') return false
        if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false
        if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false
        return true
      } catch {
        return false
      }
    }, 'URL de webhook invalida ou aponta pra rede interna')
    .nullable()
    .optional(),
  conditions: z.any().optional(),
  variables: z.any().optional(),
  /** Quem responde: so o super-admin troca (ver PUT). */
  engine: z.enum(['n8n', 'maestro']).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const { companyId, agentId: userId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })

    // Auth por x-api-key nao tem userId (sessao tem). So o chamador via API key
    // (n8n) recebe as apiKeys em texto puro; o navegador recebe mascarado.
    const revealKeys = userId === null

    // Auditoria: registra quem (userId/IP) acessou a config de IA (recurso sensivel).
    await logSecurityEvent({ event: 'access_ai_config', userId, companyId, req })

    // Modo agente. O param `agentId` esta sobrecarregado e pode ser:
    //  (a) id de um AiAgent: tela de detalhe do agente. Agente e SEPARADO do
    //      inbox (um restaurante tem N agentes; cada inbox escolhe qual usar), entao
    //      buscamos o AiAgent direto pelo id.
    //  (b) id de uma Inbox: useInboxAiAgent, que retorna o agente vinculado
    //      aquela inbox (inbox.aiAgentId). Modelo legado de resolucao.
    // IDs de tabelas diferentes nunca colidem (UUID), entao tentamos como
    // AiAgent primeiro e so caimos pra resolucao via inbox se nao achar.
    const agentId = req.nextUrl.searchParams.get('agentId')

    if (agentId) {
      // (a) IDOR-safe: agente direto do restaurante
      const directAgent = await prisma.aiAgent.findFirst({
        where: { id: agentId, companyId },
      })
      if (directAgent) return NextResponse.json([mapAgent(directAgent, revealKeys)])

      // (b) Fallback: agentId era na verdade um inboxId: resolve o agente vinculado
      const inbox = await prisma.inbox.findFirst({
        where: { id: agentId, companyId },
        select: { aiAgentId: true },
      })
      if (!inbox?.aiAgentId) return NextResponse.json([])

      const linkedAgent = await prisma.aiAgent.findFirst({
        where: { id: inbox.aiAgentId, companyId },
      })
      return NextResponse.json(linkedAgent ? [mapAgent(linkedAgent, revealKeys)] : [])
    }

    const configurations = await prisma.aiAgent.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json(configurations.map((c) => mapAgent(c, revealKeys)))
  } catch (error) {
    return handleApiError(error, 'Erro')
  }
}

export async function POST(req: NextRequest) {
  try {
    const { companyId, agentId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const body = await req.json()
    const validation = createAiConfigurationSchema.safeParse(body)

    if (!validation.success) {
      return NextResponse.json({ error: erroDeValidacao(validation.error), details: validation.error.flatten().fieldErrors }, { status: 400 })
    }

    const validatedData = validation.data
    const personalidade = conferirPersonalidade(validatedData.behavior_settings)
    if (!personalidade.ok) {
      return NextResponse.json({ error: 'Personalidade invalida', details: personalidade.detalhes }, { status: 400 })
    }
    validatedData.behavior_settings = personalidade.settings

    const company = await prisma.company.findFirst({
      where: { id: companyId },
      select: { name: true },
    })
    const slug = normalizeCompanySlug(company?.name || '')

    // Se o body informa qual inbox vincular ao novo agente IA, valida ownership
    let inboxToLink: { id: string } | null = null
    if (validatedData.whatsapp_instance_id) {
      const inbox = await prisma.inbox.findFirst({
        where: { id: validatedData.whatsapp_instance_id, companyId },
        select: { id: true },
      })
      if (!inbox) {
        return NextResponse.json({ error: 'Inbox nao encontrado' }, { status: 404 })
      }
      inboxToLink = inbox
    }

    // UUID gerado ANTES do create pra montar a memoryKey ja na criacao
    // (formato <prefixo>_<nome>: sempre existe a partir daqui).
    const aiAgentId = randomUUID()
    const config = await prisma.aiAgent.create({
      data: {
        id: aiAgentId,
        companyId,
        name: validatedData.name,
        prompts: (validatedData.prompts || {}) as Prisma.InputJsonValue,
        isActive: validatedData.is_active,
        // Criado por chave de API: follow-up nasce desligado, sem etapas.
        followUpStages: (agentId ? validatedData.follow_up_stages || [] : []) as Prisma.InputJsonValue,
        followUpEnabled: agentId ? validatedData.follow_up_enabled : false,
        apiKeys: (validatedData.api_keys || {}) as Prisma.InputJsonValue,
        // v1.94: agente novo nasce no Maestro com GPT-5.6 Luna (raciocinio
        // baixo); o que vier no corpo vale por cima.
        behaviorSettings: comportamentoDoAgenteNovo(validatedData.behavior_settings) as Prisma.InputJsonValue,
        engine: MOTOR_DO_AGENTE_NOVO,
        createdBy: agentId || validatedData.created_by,
        memoryKey: buildAgentMemoryKey(aiAgentId, validatedData.name),
        knowledge: slug ? `know_${slug}` : null,
        productsKnowledge: slug ? `products_${slug}` : null,
      },
    })

    // Vincula o agente IA recem-criado ao inbox (M:1: sobrescreve se ja tinha)
    if (inboxToLink) {
      await prisma.inbox.update({
        where: { id: inboxToLink.id },
        data: { aiAgentId: config.id },
      })
    }

    return NextResponse.json(mapAgent(config))
  } catch (error) {
    return handleApiError(error, 'Erro')
  }
}

export async function PUT(req: NextRequest) {
  try {
    const { companyId, agentId, isSuperAdmin } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const body = await req.json()
    const validation = updateAiConfigurationSchema.safeParse(body)

    if (!validation.success) {
      return NextResponse.json({ error: erroDeValidacao(validation.error), details: validation.error.flatten().fieldErrors }, { status: 400 })
    }

    const validatedData = validation.data
    const { id, ...updates } = validatedData

    const personalidade = conferirPersonalidade(updates.behavior_settings)
    if (!personalidade.ok) {
      return NextResponse.json({ error: 'Personalidade invalida', details: personalidade.detalhes }, { status: 400 })
    }
    updates.behavior_settings = personalidade.settings

    const existing = await prisma.aiAgent.findFirst({
      where: { id, companyId },
    })
    if (!existing) return NextResponse.json({ error: 'Não encontrado' }, { status: 404 })

    // Trocar de n8n pra Maestro muda quem fala com o cliente: decisao tecnica,
    // so do super-admin (o restaurante nao ve essa opcao).
    if (updates.engine !== undefined && !isSuperAdmin) {
      return NextResponse.json({ error: 'Apenas o suporte pode trocar quem responde' }, { status: 403 })
    }

    // Map snake_case to camelCase for known fields
    const data: any = {}
    // Merge (nao substitui) com os prompts atuais do banco. Como o GET agora
    // devolve os prompts consolidados (so prompt_completo/simple/first_message),
    // um replace apagaria as chaves do esquema n8n (papel/objetivo/...) que
    // podem ser lidas por fora. Merge preserva tudo; o consolidatePrompt sempre
    // prioriza o prompt_completo editado, entao a edicao tem efeito.
    if (updates.prompts !== undefined) {
      const atuais = (existing.prompts as Record<string, unknown>) || {}
      // O historico e do servidor: o corpo nao reescreve.
      const enviados: Record<string, unknown> = { ...updates.prompts }
      delete enviados.historico
      data.prompts = { ...atuais, ...enviados }
      if (typeof enviados.prompt_completo === 'string') {
        data.prompts.historico = historicoComTroca(atuais, enviados.prompt_completo, agentId ? 'tela' : 'api')
      }
    }
    if (updates.is_active !== undefined) data.isActive = updates.is_active
    if (updates.only_phone !== undefined) data.onlyPhone = updates.only_phone || null
    if (updates.name !== undefined) data.name = updates.name
    // whatsapp_instance_id agora e gerenciado no Inbox.aiAgentId: body legado e no-op aqui.
    //
    // Follow-up so liga/muda por uma pessoa logada. Chamada por chave de API
    // (n8n, integracao) nao tem usuario (agentId vazio) e passou a ligar
    // follow-up e gravar etapas sem ninguem pedir: o cliente recebia mensagem
    // automatica que o dono nunca configurou. Aqui isso e recusado, nao ignorado
    // em silencio: quem chamou precisa saber.
    const mexeEmFollowUp = updates.follow_up_stages !== undefined || updates.follow_up_enabled !== undefined
    if (mexeEmFollowUp && !agentId) {
      console.warn(`[ai-configurations] chamada por API key tentou alterar follow-up do agente ${id} (company ${companyId}): recusado`)
      return NextResponse.json(
        { error: 'Follow-up so pode ser ativado ou alterado por um usuario logado, nao por chave de API' },
        { status: 403 }
      )
    }
    if (updates.follow_up_stages !== undefined) data.followUpStages = updates.follow_up_stages
    if (updates.follow_up_enabled !== undefined) data.followUpEnabled = updates.follow_up_enabled
    // Mescla: chaves que voltaram redigidas (REDACTED) preservam o valor original.
    if (updates.api_keys !== undefined) data.apiKeys = mergeAiApiKeys(updates.api_keys, existing.apiKeys)
    if (updates.behavior_settings !== undefined) data.behaviorSettings = updates.behavior_settings
    if (updates.knowledge !== undefined) data.knowledge = updates.knowledge
    if (updates.memory_key !== undefined) data.memoryKey = updates.memory_key
    if (updates.products_knowledge !== undefined) data.productsKnowledge = updates.products_knowledge
    if (updates.n8n_webhook_url !== undefined) data.n8nWebhookUrl = updates.n8n_webhook_url
    if (updates.engine !== undefined) data.engine = updates.engine
    if (updates.conditions !== undefined) data.conditions = updates.conditions
    if (updates.variables !== undefined) data.variables = updates.variables

    const config = await prisma.aiAgent.update({
      where: { id },
      data,
    })

    return NextResponse.json(mapAgent(config))
  } catch (error) {
    return handleApiError(error, 'Erro')
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { companyId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Restaurante nao encontrado' }, { status: 403 })
    const id = req.nextUrl.searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const existing = await prisma.aiAgent.findFirst({
      where: { id, companyId },
    })
    if (!existing) return NextResponse.json({ error: 'Não encontrado' }, { status: 404 })

    await prisma.aiAgent.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    return handleApiError(error, 'Erro')
  }
}
