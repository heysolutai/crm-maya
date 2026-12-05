import type { BehaviorSettings } from '@/lib/aiConfig'

/**
 * Como nasce o agente de IA de um canal novo (v1.94).
 *
 * Todo canal novo já entra no motor da plataforma (Maestro) com o GPT-5.6
 * Luna e raciocínio baixo. Antes nascia no n8n, com o modelo padrão antigo
 * (GPT-4.1 Mini), e o suporte trocava à mão.
 *
 * Só vale na CRIAÇÃO: agentes que já existem continuam como estão, e o padrão
 * da plataforma para quem nunca escolheu modelo (DEFAULT_BEHAVIOR_SETTINGS)
 * não muda. O suporte troca motor e modelo depois, se precisar.
 */

export const MOTOR_DO_AGENTE_NOVO = 'maestro' as const

/**
 * Modelo e raciocínio gravados no agente novo. O fornecedor vai junto, como a
 * tela de Provedores grava (ver motivoModeloIndisponivel em aiConfig).
 */
export const COMPORTAMENTO_DO_AGENTE_NOVO: Pick<BehaviorSettings, 'preferred_model' | 'model_provider' | 'reasoning_effort'> = {
  preferred_model: 'gpt-5.6-luna',
  model_provider: 'openai',
  reasoning_effort: 'low',
}

/** behaviorSettings de um agente novo: o padrão acima, com o que vier explícito por cima. */
export function comportamentoDoAgenteNovo(explicito?: Record<string, unknown> | null): Record<string, unknown> {
  return { ...COMPORTAMENTO_DO_AGENTE_NOVO, ...(explicito ?? {}) }
}
