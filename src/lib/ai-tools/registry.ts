import { prisma } from '@/lib/db'
import { apresentarEventoPersonalizado, enabledNativeNames, getNativeTool, NATIVE_TOOLS, type NativeTool } from './native'
import { parseParams, toFunctionDefinition } from './params'
import { parsePostActions } from './post-actions'
import { montarRoteiro } from './roteiro'
import { assuntosDaAgenda } from '@/lib/agenda/servico'
import { montarRoteiroN8n } from './roteiro-n8n'
import { regrasDaIA } from '@/lib/solicitacoes/servico'
import { roteiroAtendimento, roteiroEventos } from '@/lib/solicitacoes/roteiro-regras'
import { parseConfigFields } from './secrets'
import type { ConfigField, FunctionDefinition, PostAction, ToolParam } from './types'
import { registrarAvaliacaoAtrasada } from './avaliacao-atrasada'
import { avaliacaoLigada } from '@/lib/avaliacao/ciclo'
import { tipoNegocio, type TipoNegocio } from '@/lib/tipoNegocio'
import { lerQualificacao } from '@/lib/comercial/qualificacao'
import { roteiroAtendimentoComercial, roteiroOportunidades } from '@/lib/comercial/roteiro'
import { apresentarOferta } from './comercial'

/** Ferramenta pronta pra executar, nativa ou de integracao. */
export interface ResolvedTool {
  name: string
  label: string
  description: string
  promptHint: string | null
  parameters: ToolParam[]
  isWrite: boolean
  source: 'native' | 'integration'
  /** Linhas proprias no roteiro do prompt (regras de encaminhamento do restaurante). */
  roteiro?: string[]
  native?: NativeTool
  integration?: {
    id: string
    /** Prefixo mcp-rm- = MCP do Reserve Maya com a chave da plataforma (reserve-maya-mcp.ts). */
    slug?: string
    name: string
    baseUrl: string
    headers: unknown
    configFields: ConfigField[]
    /** Config salva do restaurante (cifrada nos campos secretos). */
    companyConfig: unknown
    /** Servidor MCP privado: o agente dono. Null = integracao do catalogo. */
    aiAgentId: string | null
  }
  http?: {
    method: string
    path: string
    bodyTemplate: unknown
    responseTemplate: string | null
    postActions: PostAction[]
  }
  /** Ferramenta de servidor MCP: nome no servidor e o JSON Schema dos argumentos. */
  mcp?: {
    toolName: string
    inputSchema: Record<string, unknown>
  }
}

function fromNative(t: NativeTool): ResolvedTool {
  return {
    name: t.name,
    label: t.label,
    description: t.description,
    promptHint: t.promptHint,
    parameters: t.parameters,
    isWrite: t.isWrite,
    source: 'native',
    native: t,
  }
}

type ToolRow = {
  name: string
  label: string
  aiDescription: string
  promptHint: string | null
  parameters: unknown
  method: string
  path: string
  bodyTemplate: unknown
  responseTemplate: string | null
  postActions: unknown
  isWrite: boolean
  inputSchema?: unknown
}

type IntegrationRow = {
  id: string
  slug?: string
  name: string
  kind?: string
  aiAgentId?: string | null
  baseUrl: string
  headers: unknown
  configFields: unknown
}

function schemaMcp(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : { type: 'object', properties: {} }
}

export function fromIntegrationTool(tool: ToolRow, integration: IntegrationRow, companyConfig: unknown): ResolvedTool {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.aiDescription,
    promptHint: tool.promptHint,
    parameters: parseParams(tool.parameters),
    isWrite: tool.isWrite,
    source: 'integration',
    integration: {
      id: integration.id,
      slug: integration.slug,
      name: integration.name,
      baseUrl: integration.baseUrl,
      headers: integration.headers,
      configFields: parseConfigFields(integration.configFields),
      companyConfig,
      aiAgentId: integration.aiAgentId ?? null,
    },
    http: {
      method: tool.method,
      path: tool.path,
      bodyTemplate: tool.bodyTemplate,
      responseTemplate: tool.responseTemplate,
      postActions: parsePostActions(tool.postActions),
    },
    ...(integration.kind === 'mcp' ? { mcp: { toolName: tool.path, inputSchema: schemaMcp(tool.inputSchema) } } : {}),
  }
}

/**
 * JSON Schema do servidor MCP -> definicao de funcao pra IA. Mantem os tipos
 * do servidor (objetos, listas, enums); so garante a casca que a OpenAI exige.
 */
function definicaoMcp(name: string, description: string, schema: Record<string, unknown>): FunctionDefinition {
  const props = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, unknown>)
    : {}
  const properties: Record<string, Record<string, unknown>> = {}
  for (const [k, v] of Object.entries(props)) {
    properties[k] = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((r): r is string => typeof r === 'string' && r in properties)
    : []
  return {
    type: 'function',
    function: {
      name,
      description: description.slice(0, 1000),
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  }
}

/**
 * Modo de ferramentas EXTERNAS do WhatsApp (AiAgent.toolMode): integracoes do
 * catalogo (function calls), servidor MCP ou nenhum dos dois. Nunca os dois
 * juntos. As nativas (o que a IA faz dentro do CRM) nao dependem do modo:
 * valem sempre que o restaurante as liga.
 */
export type ModoFerramentas = 'function_calls' | 'mcp' | 'none'

export function modoDe(toolMode: string | null | undefined): ModoFerramentas {
  return toolMode === 'mcp' || toolMode === 'none' ? toolMode : 'function_calls'
}

export const MODO_LEGIVEL: Record<ModoFerramentas, string> = {
  function_calls: 'ferramentas (function calls)',
  mcp: 'servidor MCP',
  none: 'nenhuma ferramenta externa ligada',
}

/**
 * A ferramenta pertence ao modo ligado no WhatsApp? Nativa: sempre. Externa:
 * no 'mcp', so o servidor MCP DESTE agente; no 'function_calls' (ou sem
 * agente), so o catalogo, nunca um servidor MCP privado; no 'none', nenhuma.
 * Mesma regra de listCompanyTools, aplicada na hora de EXECUTAR.
 */
export function cabeNoModo(tool: ResolvedTool, agente: { id: string; toolMode: string } | null): boolean {
  if (tool.source === 'native') return true
  const servidorDoAgente = tool.integration?.aiAgentId ?? null
  const modo = modoDe(agente?.toolMode)
  if (modo === 'none') return false
  if (modo === 'mcp') return servidorDoAgente === agente?.id
  return servidorDoAgente === null
}

/**
 * Ferramentas LIGADAS que a IA recebe: as nativas ligadas e, conforme o modo
 * daquele WhatsApp (AiAgent.toolMode):
 *   - 'function_calls': as integracoes do catalogo;
 *   - 'mcp': o servidor MCP privado do agente;
 *   - 'none': nenhuma externa.
 * Sem agente (ex.: fluxo n8n pedindo a lista), e o modo function_calls.
 */
export async function listCompanyTools(
  companyId: string,
  opcoes: { agentId?: string | null } = {}
): Promise<ResolvedTool[]> {
  const agente = opcoes.agentId
    ? await prisma.aiAgent.findFirst({ where: { id: opcoes.agentId, companyId }, select: { id: true, toolMode: true } })
    : null
  const modo = modoDe(agente?.toolMode)

  const [company, ativas] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } }),
    modo === 'none'
      ? []
      : prisma.companyIntegration.findMany({
          where: {
            companyId,
            enabled: true,
            integration: modo === 'mcp' && agente
              ? { isActive: true, aiAgentId: agente.id }
              : { isActive: true, companyId: null },
          },
          include: {
            integration: {
              include: { tools: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } } },
            },
          },
        }),
  ])

  const tipo = tipoNegocio(company?.settings)
  const tools: ResolvedTool[] = enabledNativeNames(company?.settings)
    .map((n) => getNativeTool(n, tipo))
    .filter((t): t is NativeTool => !!t)
    .map(fromNative)

  for (const ci of ativas) {
    for (const t of ci.integration.tools) {
      if (ci.enabledTools.includes(t.name)) tools.push(fromIntegrationTool(t, ci.integration, ci.config))
    }
  }

  // Com uma ferramenta de reserva de integracao ligada, a nativa
  // "registrar_reserva" so confundiria a IA (duas formas de reservar).
  const temReservaExterna = tools.some((t) => t.source === 'integration' && t.http?.postActions.some((a) => a.type === 'registrar_reserva'))
  const semDuplicar = temReservaExterna ? tools.filter((t) => t.name !== 'registrar_reserva') : tools
  if (tipo === 'comercial') return comRegrasComerciais(companyId, semDuplicar, company?.settings)
  return comAssuntosDaAgenda(companyId, await comRegrasDeEncaminhamento(companyId, semDuplicar))
}

/**
 * v1.113: o roteiro da Agenda ganha os nomes dos assuntos que a casa tem lá
 * ("Happy Hour", "Open Wine"...). Só os nomes: o conteúdo vem sempre da
 * ferramenta. Assim a IA sabe que "tem open wine?" se responde pela Agenda.
 * Falha ao ler: segue sem a linha.
 */
async function comAssuntosDaAgenda(companyId: string, tools: ResolvedTool[]): Promise<ResolvedTool[]> {
  if (!tools.some((t) => t.name === 'consultar_agenda')) return tools
  let assuntos: string[]
  try {
    assuntos = await assuntosDaAgenda(companyId)
  } catch (err) {
    console.error('[ai-tools] falha ao ler os assuntos da agenda:', (err as Error)?.message)
    return tools
  }
  if (!assuntos.length) return tools
  return tools.map((t) =>
    t.name === 'consultar_agenda'
      ? {
          ...t,
          roteiro: [
            `- Assuntos que a casa tem na agenda: ${assuntos.join(', ')}. Pergunta sobre eles, com ou sem data, se responde com consultar_agenda (sem data: só o assunto).`,
          ],
        }
      : t
  )
}

/**
 * Comercial (SDR): o funil ganha os especialistas (regras do funil de
 * oportunidades) como lista fechada e o roteiro da qualificacao; o transferir
 * ganha as regras de atendimento. Sem criterio de "fora do perfil", a IA nao
 * desqualifica sozinha (a ferramenta nem e oferecida). Falha ao ler as regras:
 * segue com as ferramentas como estao.
 */
async function comRegrasComerciais(companyId: string, tools: ResolvedTool[], settings: unknown): Promise<ResolvedTool[]> {
  const temFunil = tools.some((t) => t.name === 'encaminhar_para_especialista')
  if (!temFunil && !tools.some((t) => t.name === 'transferir_para_humano')) return tools
  let regras: Awaited<ReturnType<typeof regrasDaIA>>
  try {
    regras = await regrasDaIA(companyId)
  } catch (err) {
    console.error('[ai-tools] falha ao ler as regras de encaminhamento (comercial):', (err as Error)?.message)
    return tools
  }
  const q = lerQualificacao(settings)
  const temForaDoPerfil = !!q.foraDoPerfil.trim()
  const temBase = tools.some((t) => t.name === 'buscar_conhecimento')
  const especialistas = regras.filter((r) => r.funnel === 'eventos')
  const atendimento = regras.filter((r) => r.funnel === 'atendimento')
  // Apresentacao so vale com texto cadastrado.
  const comApresentacao = especialistas.filter((r) => r.flowMode === 'apresentar' && r.introMessage.trim())
  const noRoteiro = especialistas.map((r) => (r.flowMode === 'apresentar' && !r.introMessage.trim() ? { ...r, flowMode: 'coletar' } : r))
  const chaves = especialistas.map((r) => r.key)

  const resultado = tools
    .filter((t) => t.name !== 'marcar_fora_do_perfil' || temForaDoPerfil)
    .map((t) => {
      if (t.name === 'encaminhar_para_especialista') {
        return {
          ...t,
          parameters: t.parameters.map((p) => (p.key === 'categoria' && chaves.length ? { ...p, enum: chaves, required: true } : p)),
          roteiro: roteiroOportunidades(q, noRoteiro, { temBase, temForaDoPerfil }),
        }
      }
      if (t.name === 'registrar_interesse' && chaves.length) {
        return { ...t, parameters: t.parameters.map((p) => (p.key === 'categoria' ? { ...p, enum: chaves } : p)) }
      }
      if (t.name === 'transferir_para_humano' && atendimento.length) {
        return {
          ...t,
          parameters: t.parameters.map((p) => (p.key === 'categoria' ? { ...p, enum: atendimento.map((r) => r.key), required: true } : p)),
          roteiro: roteiroAtendimentoComercial(atendimento),
        }
      }
      return t
    })

  if (temFunil && comApresentacao.length) {
    const base = fromNative(apresentarOferta)
    resultado.push({
      ...base,
      parameters: base.parameters.map((p) => (p.key === 'categoria' ? { ...p, enum: comApresentacao.map((r) => r.key) } : p)),
    })
  }
  return resultado
}

/** Comercial: "Apresentar a oferta" vale se o funil estiver ligado (ela nao tem chave propria). */
async function apresentarOfertaLigada(companyId: string): Promise<boolean> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
  return tipoNegocio(company?.settings) === 'comercial' && enabledNativeNames(company?.settings).includes('encaminhar_para_especialista')
}

/**
 * Transferir e encaminhar para eventos ganham as regras do restaurante
 * (Solicitacoes): a categoria vira uma lista fechada e o roteiro do prompt diz
 * quando usar cada uma. Falha ao ler as regras: segue com a ferramenta como
 * sempre foi (a execucao cai na categoria padrao).
 */
async function comRegrasDeEncaminhamento(companyId: string, tools: ResolvedTool[]): Promise<ResolvedTool[]> {
  const nomes = ['transferir_para_humano', 'encaminhar_para_eventos']
  if (!tools.some((t) => nomes.includes(t.name))) return tools
  let regras: Awaited<ReturnType<typeof regrasDaIA>>
  try {
    regras = await regrasDaIA(companyId)
  } catch (err) {
    console.error('[ai-tools] falha ao ler as regras de encaminhamento:', (err as Error)?.message)
    return tools
  }
  const resultado = tools.map((t) => {
    const funil = t.name === 'transferir_para_humano' ? 'atendimento' : t.name === 'encaminhar_para_eventos' ? 'eventos' : null
    if (!funil) return t
    const doFunil = regras.filter((r) => r.funnel === funil)
    if (!doFunil.length) return t
    return {
      ...t,
      parameters: t.parameters.map((p) =>
        p.key === 'categoria' ? { ...p, enum: doFunil.map((r) => r.key), required: funil === 'atendimento' } : p
      ),
      roteiro: funil === 'atendimento' ? roteiroAtendimento(doFunil) : roteiroEventos(doFunil),
    }
  })

  // Triagem com apresentacao: a ferramenta que manda a apresentacao vem junto
  // com "Encaminhar eventos", so com as regras que a usam.
  const comApresentacao = regras.filter((r) => r.funnel === 'eventos' && r.flowMode === 'apresentar' && r.introMessage.trim())
  if (comApresentacao.length && tools.some((t) => t.name === 'encaminhar_para_eventos')) {
    const base = fromNative(apresentarEventoPersonalizado)
    resultado.push({
      ...base,
      parameters: base.parameters.map((p) => (p.key === 'categoria' ? { ...p, enum: comApresentacao.map((r) => r.key) } : p)),
    })
  }
  return resultado
}

/** A "apresentar" vale se "Encaminhar eventos" estiver ligada (ela nao tem chave propria). */
async function apresentarLigada(companyId: string): Promise<boolean> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
  return enabledNativeNames(company?.settings).includes('encaminhar_para_eventos')
}

/**
 * Uma ferramenta ligada pro restaurante, pelo nome (pra EXECUTAR). Procura em
 * tudo que o restaurante tem ligado: nativas, catalogo e servidores MCP
 * privados. O nome e unico no sistema, entao nao ha ambiguidade; o modo de
 * cada WhatsApp so decide o que e OFERECIDO a IA (listCompanyTools).
 */
export async function resolveCompanyTool(companyId: string, name: string): Promise<ResolvedTool | null> {
  // Nota atrasada da avaliacao: so com o modulo ligado (a ferramenta confere a conversa).
  if (name === registrarAvaliacaoAtrasada.name) {
    return (await avaliacaoLigada(companyId)) ? fromNative(registrarAvaliacaoAtrasada) : null
  }
  if (name === apresentarEventoPersonalizado.name) {
    return (await apresentarLigada(companyId)) ? fromNative(apresentarEventoPersonalizado) : null
  }
  if (name === apresentarOferta.name) {
    return (await apresentarOfertaLigada(companyId)) ? fromNative(apresentarOferta) : null
  }
  // Nativa do restaurante ou do Comercial: so executa se existir no tipo da
  // empresa E estiver ligada (restaurante nunca executa as do funil comercial).
  const native = getNativeTool(name) ?? getNativeTool(name, 'comercial')
  if (native) {
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
    const daEmpresa = getNativeTool(name, tipoNegocio(company?.settings))
    return daEmpresa && enabledNativeNames(company?.settings).includes(name) ? fromNative(daEmpresa) : null
  }
  const tool = await prisma.integrationTool.findFirst({
    where: { name, isActive: true, integration: { isActive: true } },
    include: { integration: true },
  })
  if (!tool) return null
  // Conexao privada so vale pro restaurante dono.
  if (tool.integration.companyId && tool.integration.companyId !== companyId) return null
  const ci = await prisma.companyIntegration.findUnique({
    where: { companyId_integrationId: { companyId, integrationId: tool.integrationId } },
    select: { enabled: true, enabledTools: true, config: true },
  })
  if (!ci?.enabled || !ci.enabledTools.includes(name)) return null
  return fromIntegrationTool(tool, tool.integration, ci.config)
}

/**
 * Ferramenta de integracao pelo nome, IGNORANDO se esta ligada (botao
 * "Testar" do super-admin e do restaurante).
 */
export async function resolveToolForTest(companyId: string, name: string): Promise<ResolvedTool | null> {
  if (name === apresentarEventoPersonalizado.name) return fromNative(apresentarEventoPersonalizado)
  if (name === apresentarOferta.name) return fromNative(apresentarOferta)
  const native = getNativeTool(name) ?? getNativeTool(name, 'comercial')
  if (native) return fromNative(native)
  const tool = await prisma.integrationTool.findUnique({ where: { name }, include: { integration: true } })
  if (!tool) return null
  const ci = await prisma.companyIntegration.findUnique({
    where: { companyId_integrationId: { companyId, integrationId: tool.integrationId } },
    select: { config: true },
  })
  return fromIntegrationTool(tool, tool.integration, ci?.config ?? {})
}

/** Ferramenta da nota atrasada (o Maestro so oferece nas conversas com pesquisa sem resposta). */
export function ferramentaDaAvaliacaoAtrasada(): ResolvedTool {
  return fromNative(registrarAvaliacaoAtrasada)
}

/**
 * Definicoes das funcoes que o modelo recebe. n8n: a nativa que mudou depois
 * usa a definicao congelada (NativeTool.n8n), para o motor n8n ficar intacto.
 */
export function toFunctions(tools: ResolvedTool[], opcoes: { n8n?: boolean } = {}): FunctionDefinition[] {
  return tools.map((t) => {
    if (t.mcp) return definicaoMcp(t.name, t.description, t.mcp.inputSchema)
    const congelada = opcoes.n8n ? t.native?.n8n : undefined
    return toFunctionDefinition(t.name, congelada?.description ?? t.description, congelada?.parameters ?? t.parameters)
  })
}

/**
 * Trecho de prompt com o que a IA pode fazer (somado ao prompt do agente): o
 * roteiro de quando e como usar cada ferramenta ligada (src/lib/ai-tools/roteiro.ts).
 * n8n: o roteiro congelado da v1.77 (roteiro-n8n.ts), para o motor n8n ficar intacto.
 */
export function buildCapabilitiesPrompt(tools: ResolvedTool[], opcoes: { n8n?: boolean; tipo?: TipoNegocio } = {}): string {
  return opcoes.n8n ? montarRoteiroN8n(tools) : montarRoteiro(tools, { tipo: opcoes.tipo })
}

export { NATIVE_TOOLS }
