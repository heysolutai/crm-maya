import type { FunctionDefinition } from '@/lib/ai-tools/types'
import { formatoDaChamada, raciocinioDeRecuo, type Fornecedor, type FormatoChamada } from '@/lib/aiConfig'
import { modeloAceitaTemperatura } from './config'
import type { MensagemChat } from './historico'
import {
  ErroModelo,
  TIMEOUT_CHAMADA_MS,
  type ChamadaTool,
  type Dialogo,
  type ResultadoFerramenta,
  type RespostaModelo,
} from './llm-comum'
import { dialogoAnthropic } from './llm-anthropic'

export { ErroModelo, type ChamadaTool, type CodigoErroModelo, type ResultadoFerramenta } from './llm-comum'

/**
 * Conversa com o modelo, com function calling, em qualquer fornecedor.
 *
 * O loop modelo <-> ferramentas e UM so (conversar). O que muda por
 * fornecedor e o formato da chamada (`Dialogo`):
 *   - Chat Completions: OpenAI (o caminho de sempre, sem mudanca), DeepSeek e
 *     Gemini (os dois aceitam o mesmo formato da OpenAI);
 *   - Responses API: OpenAI Terra/Sol/Astra e xAI (Grok);
 *   - Messages: Anthropic (Claude), em ./llm-anthropic.ts, com o SDK oficial.
 *
 * Sem SDK para os formatos da OpenAI de proposito: e uma chamada so, e o
 * fetch nativo deixa timeout e retry explicitos aqui. Nenhuma regra de negocio
 * mora neste arquivo: quem executa as ferramentas e o chamador (`executar`).
 *
 * Limites:
 *   - ate 6 rodadas de ferramenta; passou disso, a proxima chamada vai SEM
 *     ferramentas pra forcar texto (o cliente nunca fica sem resposta);
 *   - ~90 s no total (cada chamada ao modelo tem teto de 45 s);
 *   - 1 retry, so pro que e transitorio (429 de limite de taxa, 5xx, rede,
 *     timeout). 401/403, cota esgotada e 4xx de pedido nao melhoram repetindo.
 *
 * Nunca loga a chave, o prompt nem o corpo da resposta: o prompt tem dados do
 * cliente e a chave e do restaurante. Erro vira codigo curto (status).
 */

// OPENAI_BASE_URL opcional (proxy compativel, ou servidor falso em teste local).
const BASE_OPENAI = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')
const URL_OPENAI = `${BASE_OPENAI}/chat/completions`

/** Chat Completions de cada fornecedor que fala esse formato (todos com Authorization: Bearer). */
const URL_CHAT: Partial<Record<Fornecedor, string>> = {
  openai: URL_OPENAI,
  deepseek: 'https://api.deepseek.com/chat/completions',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
}

/** Responses API de cada fornecedor que fala esse formato. */
const URL_RESPONSES: Partial<Record<Fornecedor, string>> = {
  openai: `${BASE_OPENAI}/responses`,
  xai: 'https://api.x.ai/v1/responses',
}

export const MAX_RODADAS_TOOL = 6
export const PRAZO_TOTAL_MS = 90_000
const BACKOFF_MS = 800
const BACKOFF_MAX_MS = 3_000
const LIMITE_RESULTADO_TOOL = 4_000

// ─── Formato da OpenAI (so o que usamos) ────────────────────────────────────

interface ToolCallOpenAI {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type MensagemOpenAI =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCallOpenAI[] }
  | { role: 'tool'; content: string; tool_call_id: string }

interface RespostaOpenAI {
  choices?: { message?: { content?: string | null; tool_calls?: unknown } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

// ─── Tipos publicos ─────────────────────────────────────────────────────────

export interface RegistroChamada {
  nome: string
  args: Record<string, unknown>
  ok: boolean
  resultado: string
  ms: number
  simulada: boolean
}

export interface ParamsConversa {
  apiKey: string
  modelo: string
  /** Quem atende a chamada. Ausente = OpenAI (o caminho de sempre). */
  fornecedor?: Fornecedor
  /** Formato da chamada. Ausente = Chat Completions. */
  formato?: FormatoChamada
  /** null = nao enviar (modelo de raciocinio). */
  temperatura: number | null
  /** reasoning_effort (ConfigMaestro.raciocinio). null/ausente = nao enviar. */
  raciocinio?: string | null
  system: string
  historico: MensagemChat[]
  tools: FunctionDefinition[]
  executar: (chamada: ChamadaTool) => Promise<ResultadoFerramenta>
  maxRodadas?: number
  prazoMs?: number
}

export interface ResultadoConversa {
  texto: string
  chamadas: RegistroChamada[]
  uso: { entrada: number; saida: number }
  /** Chamadas ao modelo feitas (1 = respondeu direto). */
  voltas: number
  /** Alguma ferramenta pediu pra encerrar (ex: transferir_para_humano ok). */
  encerrou: boolean
  /**
   * Nivel de raciocinio pedido que o fornecedor recusou: a resposta saiu sem
   * raciocinio (ver `conversar`). Ausente = saiu como pedido.
   */
  raciocinioRecusado?: string
}

// ─── Leitura da resposta ────────────────────────────────────────────────────

/** tool_calls cru da OpenAI -> ChamadaTool[]. Exportado pra teste. */
export function lerChamadas(bruto: unknown): ChamadaTool[] {
  if (!Array.isArray(bruto)) return []
  const chamadas: ChamadaTool[] = []
  for (const item of bruto) {
    if (!item || typeof item !== 'object') continue
    const tc = item as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const nome = typeof tc.function?.name === 'string' ? tc.function.name : ''
    if (!nome) continue
    const args = tc.function?.arguments
    chamadas.push({
      id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${chamadas.length}`,
      nome,
      argsBrutos: typeof args === 'string' ? args : args && typeof args === 'object' ? JSON.stringify(args) : '{}',
    })
  }
  return chamadas
}

/** Args como objeto, so pra registro/tela; JSON invalido vira {}. */
export function argsComoObjeto(bruto: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(bruto || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// ─── Chamada HTTP ───────────────────────────────────────────────────────────

/**
 * Codigo do erro do fornecedor (ex: insufficient_quota) e o parametro recusado
 * (ex: reasoning_effort), quando ele diz: curtos e sem dado sensivel (nunca a
 * mensagem inteira, que pode repetir parte do pedido).
 */
async function codigoDoErro(res: Response): Promise<{ codigo: string; param: string }> {
  const curto = (v: unknown) => (typeof v === 'string' && /^[a-z0-9_.[\]-]{1,60}$/i.test(v) ? v : '')
  try {
    const bruto = (await res.json()) as unknown
    // Gemini (compativel) as vezes manda o erro dentro de uma lista.
    const corpo = (Array.isArray(bruto) ? bruto[0] : bruto) as { error?: { code?: unknown; type?: unknown; param?: unknown } }
    return { codigo: curto(corpo?.error?.code) || curto(corpo?.error?.type), param: curto(corpo?.error?.param) }
  } catch {
    // corpo nao-JSON: fica so o status
  }
  return { codigo: '', param: '' }
}

function segundosDeEspera(res: Response): number | null {
  const v = Number(res.headers.get('retry-after'))
  return Number.isFinite(v) && v > 0 ? v : null
}

/** POST JSON com Bearer; erro vira ErroModelo (mesma regra para todo fornecedor). */
async function postarJson(url: string, corpo: string, apiKey: string, timeoutMs: number): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: corpo,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const nome = (e as Error)?.name
    if (nome === 'TimeoutError' || nome === 'AbortError') throw new ErroModelo('modelo: tempo esgotado', 'tempo', true)
    throw new ErroModelo('modelo: falha de rede', 'rede', true)
  }

  if (!res.ok) {
    const { codigo, param } = await codigoDoErro(res)
    const detalhe = [codigo, param && `parâmetro ${param}`].filter(Boolean).join(', ')
    const sufixo = detalhe ? ` (${detalhe})` : ''
    if (res.status === 401 || res.status === 403) {
      throw new ErroModelo(`modelo: HTTP ${res.status}${sufixo}`, 'chave_recusada', false, res.status)
    }
    if (res.status === 402 || (res.status === 429 && /quota|billing|balance/i.test(codigo))) {
      throw new ErroModelo(`modelo: HTTP ${res.status}${sufixo}`, 'sem_saldo', false, res.status)
    }
    const repetir = res.status === 429 || res.status >= 500
    const e = new ErroModelo(`modelo: HTTP ${res.status}${sufixo}`, 'http', repetir, res.status)
    e.esperaS = segundosDeEspera(res) ?? undefined
    if (param) e.param = param
    throw e
  }

  try {
    return await res.json()
  } catch {
    throw new ErroModelo('modelo: resposta invalida', 'resposta_invalida', true)
  }
}

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Uma chamada com 1 retry nos erros transitorios, respeitando o prazo total. */
async function comRetry<T>(prazo: number, tentar: (timeoutMs: number) => Promise<T>): Promise<T> {
  const restante = () => prazo - Date.now()
  const tempoDaChamada = () => Math.min(TIMEOUT_CHAMADA_MS, restante())

  if (tempoDaChamada() < 2_000) throw new ErroModelo('modelo: tempo esgotado', 'tempo', false)
  try {
    return await tentar(tempoDaChamada())
  } catch (e) {
    if (!(e instanceof ErroModelo) || !e.repetir) throw e
    const espera = Math.min(BACKOFF_MAX_MS, e.esperaS ? e.esperaS * 1000 : BACKOFF_MS)
    console.warn(`[maestro/llm] ${e.message}: repetindo uma vez`)
    if (restante() < espera + 2_000) throw e
    await dormir(espera)
    return tentar(tempoDaChamada())
  }
}

// ─── Chat Completions (OpenAI, DeepSeek, Gemini) ────────────────────────────

function lerChatCompletions(json: unknown): RespostaModelo {
  const msg = (json as RespostaOpenAI)?.choices?.[0]?.message
  if (!msg) throw new ErroModelo('modelo: resposta sem mensagem', 'resposta_invalida', true)
  const uso = (json as RespostaOpenAI).usage
  return {
    texto: typeof msg.content === 'string' ? msg.content : '',
    chamadas: lerChamadas(msg.tool_calls),
    uso: { entrada: Number(uso?.prompt_tokens) || 0, saida: Number(uso?.completion_tokens) || 0 },
  }
}

/**
 * Corpo do Chat Completions. Para a OpenAI e exatamente o de antes (mesmas
 * chaves, mesma ordem). DeepSeek vai sempre com o modo de raciocinio
 * desligado: e o mais rapido, e com ferramentas o raciocinio exigiria ser
 * devolvido a cada chamada.
 */
function corpoChat(p: ParamsConversa, mensagens: MensagemOpenAI[], tools: FunctionDefinition[]): Record<string, unknown> {
  const corpo: Record<string, unknown> = { model: p.modelo, messages: mensagens }
  if (p.temperatura !== null && modeloAceitaTemperatura(p.modelo)) corpo.temperature = p.temperatura
  // So para modelo que aceita (lista `raciocinio` em aiConfig); "none" = sem raciocinio, o mais rapido.
  if (p.raciocinio) corpo.reasoning_effort = p.raciocinio
  // A OpenAI recusa tool_choice sem tools: a volta final (so texto) vai sem as duas.
  if (tools.length > 0) {
    corpo.tools = tools
    corpo.tool_choice = 'auto'
  }
  if (p.fornecedor === 'deepseek') corpo.thinking = { type: 'disabled' }
  return corpo
}

function dialogoChat(p: ParamsConversa): Dialogo {
  const url = URL_CHAT[p.fornecedor ?? 'openai']
  if (!url) throw new ErroModelo(`modelo: ${p.fornecedor} nao usa Chat Completions`, 'http', false)
  const mensagens: MensagemOpenAI[] = [
    { role: 'system', content: p.system },
    ...p.historico.map((m): MensagemOpenAI => ({ role: m.role, content: m.content })),
  ]
  return {
    async chamar(tools, soTexto, prazo) {
      const json = JSON.stringify(corpoChat(p, mensagens, soTexto ? [] : tools))
      return comRetry(prazo, async (ms) => lerChatCompletions(await postarJson(url, json, p.apiKey, ms)))
    },
    anotarPedido(resp) {
      mensagens.push({
        role: 'assistant',
        content: resp.texto || null,
        tool_calls: resp.chamadas.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.nome, arguments: c.argsBrutos || '{}' },
        })),
      })
    },
    // Toda chamada precisa de resposta (a OpenAI exige), na ordem.
    anotarResultado(c, texto) {
      mensagens.push({ role: 'tool', content: texto, tool_call_id: c.id })
    },
    fecharResultados() {},
  }
}

// ─── Responses API (OpenAI Terra/Sol/Astra, xAI) ────────────────────────────

type ItemResponses = Record<string, unknown>

function lerResponses(json: unknown): RespostaModelo {
  const r = (json ?? {}) as { output?: unknown; usage?: { input_tokens?: number; output_tokens?: number } }
  if (!Array.isArray(r.output)) throw new ErroModelo('modelo: resposta sem saida', 'resposta_invalida', true)
  const itens = r.output.filter((i): i is ItemResponses => !!i && typeof i === 'object')
  const textos: string[] = []
  const chamadas: ChamadaTool[] = []
  for (const item of itens) {
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const parte of item.content as ItemResponses[]) {
        if (parte?.type === 'output_text' && typeof parte.text === 'string') textos.push(parte.text)
      }
    } else if (item.type === 'function_call' && typeof item.name === 'string' && item.name) {
      const args = item.arguments
      chamadas.push({
        id: typeof item.call_id === 'string' && item.call_id ? item.call_id : `call_${chamadas.length}`,
        nome: item.name,
        argsBrutos: typeof args === 'string' ? args : args && typeof args === 'object' ? JSON.stringify(args) : '{}',
      })
    }
  }
  return {
    texto: textos.join('\n'),
    chamadas,
    uso: { entrada: Number(r.usage?.input_tokens) || 0, saida: Number(r.usage?.output_tokens) || 0 },
    bruto: itens,
  }
}

/**
 * Item da saida devolvido na entrada da proxima chamada. Sem guardar no
 * fornecedor (store: false), mensagem e chamada de funcao voltam sem o `id`
 * (ele aponta para algo que nao foi guardado); o raciocinio so volta se veio
 * com o conteudo criptografado (sem ele, o item nao tem como ser lido de novo).
 */
function itemParaEntrada(item: ItemResponses): ItemResponses | null {
  if (item.type === 'message' || item.type === 'function_call') {
    const semId: ItemResponses = { ...item }
    delete semId.id
    return semId
  }
  if (item.type === 'reasoning') return typeof item.encrypted_content === 'string' && item.encrypted_content ? item : null
  return item
}

function dialogoResponses(p: ParamsConversa): Dialogo {
  const fornecedor = p.fornecedor ?? 'openai'
  const url = URL_RESPONSES[fornecedor]
  if (!url) throw new ErroModelo(`modelo: ${fornecedor} nao usa a Responses API`, 'http', false)
  const historico: ItemResponses[] = p.historico.map((m) => ({ role: m.role, content: m.content }))
  // OpenAI: prompt em `instructions`. xAI: como mensagem de sistema no inicio (o formato que ela documenta).
  const entrada: ItemResponses[] = fornecedor === 'openai' ? historico : [{ role: 'system', content: p.system }, ...historico]
  return {
    async chamar(tools, soTexto, prazo) {
      const corpo: Record<string, unknown> = { model: p.modelo, input: entrada, store: false }
      if (fornecedor === 'openai') {
        corpo.instructions = p.system
        // O raciocinio volta criptografado para seguir no loop sem guardar nada la.
        corpo.include = ['reasoning.encrypted_content']
      }
      if (p.raciocinio) corpo.reasoning = { effort: p.raciocinio }
      if (tools.length > 0) {
        corpo.tools = tools.map((t) => ({
          type: 'function',
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
        }))
        // Volta final: as ferramentas continuam declaradas (o historico tem chamadas), mas sem usar.
        corpo.tool_choice = soTexto ? 'none' : 'auto'
      }
      const json = JSON.stringify(corpo)
      return comRetry(prazo, async (ms) => lerResponses(await postarJson(url, json, p.apiKey, ms)))
    },
    anotarPedido(resp) {
      for (const item of (resp.bruto as ItemResponses[]) ?? []) {
        const volta = itemParaEntrada(item)
        if (volta) entrada.push(volta)
      }
    },
    anotarResultado(c, texto) {
      entrada.push({ type: 'function_call_output', call_id: c.id, output: texto })
    },
    fecharResultados() {},
  }
}

// ─── Loop modelo <-> ferramentas ────────────────────────────────────────────

function dialogoDe(p: ParamsConversa): Dialogo {
  const formato = p.formato ?? 'chat'
  if (formato === 'messages') {
    return dialogoAnthropic(
      { apiKey: p.apiKey, modelo: p.modelo, raciocinio: p.raciocinio ?? null, system: p.system, historico: p.historico },
      comRetry
    )
  }
  if (formato === 'responses') return dialogoResponses(p)
  return dialogoChat(p)
}

/** O fornecedor recusou o nivel de raciocinio (HTTP 400 apontando o parametro de raciocinio). */
export function recusouORaciocinio(e: unknown): boolean {
  if (!(e instanceof ErroModelo) || e.status !== 400) return false
  return /reasoning/i.test(e.param ?? '') || /reasoning/i.test(e.message)
}

export async function conversar(p: ParamsConversa): Promise<ResultadoConversa> {
  // Conta as ferramentas executadas: so repete a chamada se nada rodou ainda
  // (repetir depois de uma ferramenta rodaria a acao duas vezes).
  let executadas = 0
  const contada: ParamsConversa = {
    ...p,
    executar: (c) => {
      executadas++
      return p.executar(c)
    },
  }
  const inicio = Date.now()
  try {
    return await conversarSemMarca(contada)
  } catch (e) {
    // Rede de seguranca: o fornecedor recusou o raciocinio pedido (ex: GPT-5.4/
    // 5.6 com reasoning_effort + ferramentas no Chat Completions). Em vez de a
    // conversa ir pra equipe, repete UMA vez sem raciocinio, no formato de
    // sempre do modelo, e avisa quem chamou (raciocinioRecusado).
    if (recusouORaciocinio(e) && p.raciocinio && p.raciocinio !== 'none' && executadas === 0) {
      const recuo = raciocinioDeRecuo(p.modelo)
      const prazoMs = (p.prazoMs ?? PRAZO_TOTAL_MS) - (Date.now() - inicio)
      console.warn(`[maestro/llm] ${p.modelo} recusou o raciocinio "${p.raciocinio}": repetindo sem raciocinio`)
      try {
        const r = await conversarSemMarca({
          ...p,
          raciocinio: recuo,
          formato: formatoDaChamada(p.modelo, recuo),
          prazoMs,
        })
        return { ...r, raciocinioRecusado: p.raciocinio }
      } catch (e2) {
        if (e2 instanceof ErroModelo) e2.fornecedor = p.fornecedor ?? 'openai'
        throw e2
      }
    }
    if (e instanceof ErroModelo) e.fornecedor = p.fornecedor ?? 'openai'
    throw e
  }
}

async function conversarSemMarca(p: ParamsConversa): Promise<ResultadoConversa> {
  if (!p.apiKey) throw new ErroModelo('modelo: sem chave de API', 'sem_chave', false)

  const maxRodadas = p.maxRodadas ?? MAX_RODADAS_TOOL
  const prazo = Date.now() + (p.prazoMs ?? PRAZO_TOTAL_MS)

  const dialogo = dialogoDe(p)
  const chamadas: RegistroChamada[] = []
  const uso = { entrada: 0, saida: 0 }
  let rodadasTool = 0
  let voltas = 0
  let encerrou = false

  for (;;) {
    // Sem ferramentas na volta final: ou estourou as rodadas, ou uma
    // ferramenta encerrou a conversa (transferiu) e so falta a despedida.
    const soTexto = encerrou || rodadasTool >= maxRodadas
    const resp = await dialogo.chamar(p.tools, soTexto, prazo)
    voltas++
    uso.entrada += resp.uso.entrada
    uso.saida += resp.uso.saida

    if (soTexto || resp.chamadas.length === 0 || p.tools.length === 0) {
      return { texto: resp.texto.trim(), chamadas, uso, voltas, encerrou }
    }

    rodadasTool++
    dialogo.anotarPedido(resp)

    for (const c of resp.chamadas) {
      const t0 = Date.now()
      let r: ResultadoFerramenta
      try {
        r = await p.executar(c)
      } catch (err) {
        // Log so com o nome da ferramenta: os args podem ter dado do cliente.
        console.error(`[maestro/llm] ferramenta ${c.nome} lancou erro:`, (err as Error)?.message)
        r = {
          ok: false,
          texto: 'Não consegui executar essa ferramenta agora. Peça desculpas e ofereça transferir para um atendente. Não diga que a ação foi feita.',
        }
      }
      const texto = r.texto.slice(0, LIMITE_RESULTADO_TOOL)
      chamadas.push({
        nome: c.nome,
        args: argsComoObjeto(c.argsBrutos),
        ok: r.ok,
        resultado: texto,
        ms: Date.now() - t0,
        simulada: r.simulada === true,
      })
      dialogo.anotarResultado(c, texto)
      if (r.encerra) encerrou = true
    }
    dialogo.fecharResultados()
  }
}
