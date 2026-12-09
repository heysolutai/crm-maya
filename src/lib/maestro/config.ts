import {
  DEFAULT_BEHAVIOR_SETTINGS,
  FORNECEDORES,
  fornecedorDoModelo,
  formatoDaChamada,
  getModelByValue,
  motivoModeloIndisponivel,
  type Fornecedor,
  type FormatoChamada,
  type NivelRaciocinio,
} from '@/lib/aiConfig'
import { buildPromptCompleto, normalizeSimpleForm } from '@/lib/agentSimpleConfig'
import { buildPromptComercial, normalizarFormComercial } from '@/lib/agentComercialConfig'
import { consolidatePrompt } from '@/lib/promptConsolidation'
import { formularioQueGerou } from '@/lib/promptModo'
import { lerPersonalidade, type Personalidade } from '@/lib/personalidade'

/**
 * Config do Maestro = o que o AiAgent ja tem. Nao existe config separada:
 *   - prompt     -> AiAgent.prompts.prompt_completo (consolidatePrompt); no modo
 *                   simples, montado na hora pelos campos (ver textoDoAgente)
 *   - modelo etc -> AiAgent.behaviorSettings (ver src/lib/aiConfig.ts)
 *   - chave      -> AiAgent.apiKeys.<fornecedor> (OpenAI: senao a padrao do sistema)
 */

export const MENSAGEM_ERRO_PADRAO = 'Vou chamar um atendente para te ajudar, só um instante.'

export interface ConfigMaestro {
  modelo: string
  /** Quem atende o modelo e em que formato (Chat Completions, Responses, Messages). */
  fornecedor: Fornecedor
  formato: FormatoChamada
  /** null = nao enviar (modelos de raciocinio so aceitam o padrao). */
  temperatura: number | null
  /** Nivel de raciocinio enviado ao fornecedor. null = nao enviar (modelo sem esse ajuste). */
  raciocinio: NivelRaciocinio | null
  usarEmojis: boolean
  /** Quanto tempo o "digitando..." fica no ar enquanto a IA prepara a resposta. 0 = desligado. */
  digitandoMs: number
  /** Mensagem ao cliente quando a IA falha e a conversa vai pra um atendente. */
  mensagemErro: string
  promptBase: string
  /** Painel de Personalidade (v1.93). null = nada escolhido: tudo como antes. */
  personalidade: Personalidade | null
}

export function comoRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Temperatura so onde o fornecedor aceita com seguranca:
 *   - OpenAI: modelo de raciocinio (o-series, gpt-5.x, gpt-6.x) recusa; os outros aceitam;
 *   - DeepSeek: aceita (o raciocinio dele vai sempre desligado);
 *   - Claude recusa; Gemini 3+ e Grok pedem o padrao do fornecedor: nao envia.
 * Mandar onde nao pode derrubaria o turno inteiro com HTTP 400.
 */
export function modeloAceitaTemperatura(modelo: string): boolean {
  const fornecedor = fornecedorDoModelo(modelo)
  if (fornecedor === 'deepseek') return true
  if (fornecedor !== 'openai') return false
  return !/^(o\d|gpt-5|gpt-6)/i.test(modelo)
}

/**
 * Por que o Maestro nao usa o modelo escolhido (null = usa). Ver
 * motivoModeloIndisponivel em aiConfig: desligado, sem a chave do fornecedor,
 * ou escolha antiga de fornecedor novo.
 */
export function motivoModeloForaDoMaestro(
  nome: string,
  ctx: { apiKeys?: unknown; fornecedorSalvo?: unknown; escolhaDireta?: boolean } = {}
): string | null {
  return motivoModeloIndisponivel(nome, ctx)
}

/** Modelo que o Maestro de fato usa: o escolhido, ou o padrao quando o escolhido nao serve. */
export function resolverModelo(
  preferido: unknown,
  ctx: { apiKeys?: unknown; fornecedorSalvo?: unknown; escolhaDireta?: boolean } = {}
): string {
  const nome = typeof preferido === 'string' ? preferido.trim() : ''
  if (!nome) return DEFAULT_BEHAVIOR_SETTINGS.preferred_model
  return motivoModeloIndisponivel(nome, ctx) ? DEFAULT_BEHAVIOR_SETTINGS.preferred_model : nome
}

/**
 * Nivel de raciocinio para o modelo: o escolhido, se o modelo aceita; senao o
 * primeiro da lista dele. Modelo sem a lista: null (nao envia).
 */
export function resolverRaciocinio(modelo: string, escolhido: unknown): NivelRaciocinio | null {
  const aceitos = getModelByValue(modelo)?.raciocinio
  if (!aceitos?.length) return null
  return aceitos.includes(escolhido as NivelRaciocinio) ? (escolhido as NivelRaciocinio) : aceitos[0]
}

/**
 * Texto do agente que a IA recebe (parte 1 do prompt). Modo simples: montado
 * na hora pelos campos salvos, sempre com o texto fixo ATUAL do formulario
 * (agente salvo com a versao anterior ja recebe as frases novas, sem precisar
 * salvar de novo). Modo avancado: o texto salvo, como esta.
 */
export function textoDoAgente(prompts: unknown): string {
  const p = comoRecord(prompts)
  const salvo = consolidatePrompt(p)
  if (!salvo.trim()) return salvo
  // v1.111: dois formularios (restaurante e Comercial); cada um remonta o proprio texto.
  const formulario = formularioQueGerou(p, salvo)
  if (formulario === 'restaurante') return buildPromptCompleto(normalizeSimpleForm(p.simple))
  if (formulario === 'comercial') return buildPromptComercial(normalizarFormComercial(p.simple_comercial))
  return salvo
}

function numeroEntre(v: unknown, min: number, max: number, padrao: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return padrao
  return Math.min(max, Math.max(min, n))
}

export interface OpcoesConfig {
  /**
   * Modelo escolhido agora (teste do Hermes, ou o padrao na protecao contra
   * erro): substitui o salvo, ainda sujeito a chave do fornecedor.
   */
  modelo?: string
  /** Nivel de raciocinio junto do modelo escolhido agora (senao o salvo). */
  raciocinio?: NivelRaciocinio
}

export function lerConfigMaestro(
  agente: { prompts: unknown; behaviorSettings: unknown; apiKeys?: unknown },
  opcoes: OpcoesConfig = {}
): ConfigMaestro {
  const b = comoRecord(agente.behaviorSettings)
  const modelo = opcoes.modelo
    ? resolverModelo(opcoes.modelo, { apiKeys: agente.apiKeys, escolhaDireta: true })
    : resolverModelo(b.preferred_model, { apiKeys: agente.apiKeys, fornecedorSalvo: b.model_provider })
  const fornecedor = fornecedorDoModelo(modelo)
  const erro = typeof b.error_message === 'string' ? b.error_message.trim() : ''
  const raciocinio = resolverRaciocinio(modelo, opcoes.modelo ? (opcoes.raciocinio ?? b.reasoning_effort) : b.reasoning_effort)
  return {
    modelo,
    fornecedor,
    // GPT-5.4/5.6 com raciocinio vao pela Responses API (ver formatoDaChamada).
    formato: formatoDaChamada(modelo, raciocinio),
    temperatura: modeloAceitaTemperatura(modelo)
      ? numeroEntre(b.temperature, 0, 1, DEFAULT_BEHAVIOR_SETTINGS.temperature)
      : null,
    raciocinio,
    usarEmojis: typeof b.use_emojis === 'boolean' ? b.use_emojis : DEFAULT_BEHAVIOR_SETTINGS.use_emojis,
    digitandoMs: numeroEntre(b.typing_indicator_delay_ms, 0, 30_000, DEFAULT_BEHAVIOR_SETTINGS.typing_indicator_delay_ms),
    mensagemErro: (erro || MENSAGEM_ERRO_PADRAO).slice(0, 500),
    promptBase: textoDoAgente(agente.prompts),
    personalidade: lerPersonalidade(b.personalidade),
  }
}

/** Config com o modelo padrao da plataforma (OpenAI): a protecao quando outro fornecedor falha. */
export function configPadrao(config: ConfigMaestro, agente: { prompts: unknown; behaviorSettings: unknown }): ConfigMaestro {
  const padrao = lerConfigMaestro({ prompts: agente.prompts, behaviorSettings: agente.behaviorSettings }, {
    modelo: DEFAULT_BEHAVIOR_SETTINGS.preferred_model,
  })
  return { ...config, modelo: padrao.modelo, fornecedor: padrao.fornecedor, formato: padrao.formato, temperatura: padrao.temperatura, raciocinio: padrao.raciocinio }
}

/** Rotulo curto do fornecedor (tela e relatorio). */
export function rotuloDoFornecedor(f: Fornecedor): string {
  return FORNECEDORES[f].label
}
