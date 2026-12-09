import { normalizeSimpleForm, textoDoFormulario } from './agentSimpleConfig'
import { normalizarFormComercial, textoDoFormularioComercial } from './agentComercialConfig'
import { consolidatePrompt } from './promptConsolidation'

/**
 * Qual modo esta em uso no prompt do agente (a "bolinha verde" da aba Prompt):
 *   - simples:  o texto atual e exatamente o que o formulario gravado gera;
 *   - avancado: ha texto, mas escrito a mao (prompt avancado, suporte, MCP);
 *   - nenhum:   nada salvo (a IA usa o texto padrao curto do sistema).
 *
 * O modo e escolhido SO na plataforma. O MCP le daqui e so altera no formato
 * em uso; uma alteracao que trocaria o modo e recusada.
 */
export type ModoPrompt = 'simples' | 'avancado' | 'nenhum'

function comoRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Mesma comparacao da tela: ignora \r\n e espacos nas pontas. */
function limpar(texto: string): string {
  return texto.replace(/\r\n/g, '\n').trim()
}

/** Qual formulario do modo simples gerou o texto (null = escrito a mao). */
export type FormularioDoPrompt = 'restaurante' | 'comercial'

/**
 * Qual formulario gerou exatamente este texto: o do restaurante
 * (`prompts.simple`, versao atual do texto fixo ou a anterior) ou, desde a
 * v1.111, o do Comercial (`prompts.simple_comercial`). null = texto livre.
 */
export function formularioQueGerou(prompts: unknown, texto: string): FormularioDoPrompt | null {
  const p = comoRecord(prompts)
  if (p.simple && typeof p.simple === 'object' && textoDoFormulario(normalizeSimpleForm(p.simple), texto)) return 'restaurante'
  if (
    p.simple_comercial &&
    typeof p.simple_comercial === 'object' &&
    textoDoFormularioComercial(normalizarFormComercial(p.simple_comercial), texto)
  ) {
    return 'comercial'
  }
  return null
}

/** O texto e exatamente o que um formulario do modo simples gera? */
export function geradoPeloModoSimples(prompts: unknown, texto: string): boolean {
  return formularioQueGerou(prompts, texto) !== null
}

export function modoDoPrompt(prompts: unknown): ModoPrompt {
  const p = comoRecord(prompts)
  const atual = consolidatePrompt(p)
  if (!limpar(atual)) return 'nenhum'
  return geradoPeloModoSimples(p, atual) ? 'simples' : 'avancado'
}
