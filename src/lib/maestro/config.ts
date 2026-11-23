import { DEFAULT_BEHAVIOR_SETTINGS, getModelByValue, situacaoDoModelo, type NivelRaciocinio } from '@/lib/aiConfig'
import { consolidatePrompt } from '@/lib/promptConsolidation'

/**
 * Config do Maestro = o que o AiAgent ja tem. Nao existe config separada:
 *   - prompt     -> AiAgent.prompts.prompt_completo (consolidatePrompt)
 *   - modelo etc -> AiAgent.behaviorSettings (ver src/lib/aiConfig.ts)
 *   - chave      -> AiAgent.apiKeys.openai (senao a padrao do sistema)
 */

export const MENSAGEM_ERRO_PADRAO = 'Vou chamar um atendente para te ajudar, só um instante.'

export interface ConfigMaestro {
  modelo: string
  /** null = nao enviar (modelos de raciocinio so aceitam o padrao). */
  temperatura: number | null
  /** reasoning_effort enviado a OpenAI. null = nao enviar (modelo sem esse ajuste). */
  raciocinio: NivelRaciocinio | null
  usarEmojis: boolean
  /** Quanto tempo o "digitando..." fica no ar enquanto a IA prepara a resposta. 0 = desligado. */
  digitandoMs: number
  /** Mensagem ao cliente quando a IA falha e a conversa vai pra um atendente. */
  mensagemErro: string
  promptBase: string
}

export function comoRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Modelo de raciocinio (o-series, gpt-5.x, gpt-6.x): a API recusa (ou nao
 * documenta) `temperature`. Mandar o parametro derrubaria o turno inteiro com
 * HTTP 400; o ajuste desses modelos e o nivel de raciocinio.
 */
export function modeloAceitaTemperatura(modelo: string): boolean {
  return !/^(o\d|gpt-5|gpt-6)/i.test(modelo)
}

/**
 * Por que o Maestro nao usa o modelo escolhido (null = usa). O Maestro chama
 * a OpenAI pelo Chat Completions com ferramentas, entao:
 *   - outro provedor (Gemini, Claude): ainda nao;
 *   - modelo que so faz ferramentas pela Responses API: ainda nao;
 *   - modelo ja desligado pela OpenAI: a chamada seria recusada.
 * Nome fora da lista passa como esta (pode ser um modelo novo da OpenAI).
 */
export function motivoModeloForaDoMaestro(nome: string): string | null {
  const conhecido = getModelByValue(nome)
  if (!conhecido) return null
  if (conhecido.provider !== 'openai') return 'é de outro fornecedor (o Maestro usa só a OpenAI por enquanto)'
  if (conhecido.api === 'responses') return 'só usa ferramentas pela Responses API (o Maestro ainda usa o Chat Completions)'
  if (situacaoDoModelo(conhecido) === 'desligado') return 'foi desligado pela OpenAI'
  return null
}

/** Modelo que o Maestro de fato usa: o escolhido, ou o padrao quando o escolhido nao serve. */
export function resolverModelo(preferido: unknown): string {
  const nome = typeof preferido === 'string' ? preferido.trim() : ''
  if (!nome) return DEFAULT_BEHAVIOR_SETTINGS.preferred_model
  return motivoModeloForaDoMaestro(nome) ? DEFAULT_BEHAVIOR_SETTINGS.preferred_model : nome
}

/**
 * Nivel de raciocinio para o modelo: o escolhido, se o modelo aceita (com
 * ferramentas no Chat Completions); senao o primeiro da lista dele ('none').
 * Modelo sem a lista: null (nao envia).
 */
export function resolverRaciocinio(modelo: string, escolhido: unknown): NivelRaciocinio | null {
  const aceitos = getModelByValue(modelo)?.raciocinio
  if (!aceitos?.length) return null
  return aceitos.includes(escolhido as NivelRaciocinio) ? (escolhido as NivelRaciocinio) : aceitos[0]
}

function numeroEntre(v: unknown, min: number, max: number, padrao: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return padrao
  return Math.min(max, Math.max(min, n))
}

export function lerConfigMaestro(agente: { prompts: unknown; behaviorSettings: unknown }): ConfigMaestro {
  const b = comoRecord(agente.behaviorSettings)
  const modelo = resolverModelo(b.preferred_model)
  const erro = typeof b.error_message === 'string' ? b.error_message.trim() : ''
  return {
    modelo,
    temperatura: modeloAceitaTemperatura(modelo)
      ? numeroEntre(b.temperature, 0, 1, DEFAULT_BEHAVIOR_SETTINGS.temperature)
      : null,
    raciocinio: resolverRaciocinio(modelo, b.reasoning_effort),
    usarEmojis: typeof b.use_emojis === 'boolean' ? b.use_emojis : DEFAULT_BEHAVIOR_SETTINGS.use_emojis,
    digitandoMs: numeroEntre(b.typing_indicator_delay_ms, 0, 30_000, DEFAULT_BEHAVIOR_SETTINGS.typing_indicator_delay_ms),
    mensagemErro: (erro || MENSAGEM_ERRO_PADRAO).slice(0, 500),
    promptBase: consolidatePrompt(comoRecord(agente.prompts)),
  }
}
