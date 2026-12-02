/**
 * Tipo de negocio da empresa (v1.83). Arquivo puro: tela, API, IA e MCP usam
 * o mesmo.
 *
 *   - restaurante: o padrao. Tudo como sempre foi (Reserve Maya, eventos,
 *     agenda da casa, avaliacao).
 *   - comercial: atendimento comercial (SDR). A IA qualifica o lead e encaminha
 *     para um especialista; os textos do sistema nao falam de restaurante.
 *
 * Fica em Company.settings.segment (a mesma chave que ja filtra as
 * integracoes do catalogo por segmento). SO o valor exato "comercial" liga o
 * modo Comercial: vazio ou qualquer outro valor e restaurante, para nenhuma
 * empresa mudar de comportamento sem o super-admin escolher.
 */

export type TipoNegocio = 'restaurante' | 'comercial'

export const TIPO_COMERCIAL = 'comercial'

export const TIPOS_NEGOCIO: { value: TipoNegocio; label: string; hint: string }[] = [
  {
    value: 'restaurante',
    label: 'Restaurante',
    hint: 'Reservas, eventos, agenda da casa e avaliação. É o padrão.',
  },
  {
    value: 'comercial',
    label: 'Comercial (SDR)',
    hint: 'A IA qualifica o lead e encaminha para um especialista. Sem textos de restaurante.',
  },
]

export function rotuloDoTipo(tipo: TipoNegocio): string {
  return TIPOS_NEGOCIO.find((t) => t.value === tipo)?.label ?? 'Restaurante'
}

function comoObjeto(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Tipo a partir de Company.settings. So "comercial" exato vira Comercial. */
export function tipoNegocio(settings: unknown): TipoNegocio {
  return comoObjeto(settings).segment === TIPO_COMERCIAL ? 'comercial' : 'restaurante'
}

export function ehComercial(settings: unknown): boolean {
  return tipoNegocio(settings) === 'comercial'
}

/**
 * Chaves de Company.settings que so mudam pela rota propria e validada de
 * cada uma: o tipo, so o super-admin (/api/admin/tipo-negocio); a
 * qualificacao comercial, o administrador da empresa
 * (/api/comercial/qualificacao). As rotas genericas de settings mantem o
 * valor atual dessas chaves, venha o que vier no corpo.
 */
export const CHAVES_PROTEGIDAS = ['segment', 'comercial'] as const

/**
 * `novo` com as chaves protegidas exatamente como estao em `atual` (inclusive
 * ausentes). Usado quando quem grava nao e super-admin, ou quando a rota
 * generica substitui o JSON inteiro.
 */
export function manterChavesProtegidas(atual: unknown, novo: Record<string, unknown>): Record<string, unknown> {
  const antes = comoObjeto(atual)
  const resultado: Record<string, unknown> = { ...novo }
  for (const chave of CHAVES_PROTEGIDAS) {
    if (chave in antes) resultado[chave] = antes[chave]
    else delete resultado[chave]
  }
  return resultado
}
