/**
 * Regra de data no lugar errado (v1.98). Um trecho do prompt ou da base de
 * conhecimento que junta UM DIA ("toda terça", "dia 15/12", "no Natal") com
 * PROGRAMAÇÃO OU VALOR ("chope em dobro", "DJ", "entrada") deveria estar na
 * Agenda da Casa: lá a IA sabe qual regra vale em cada dia, inclusive as
 * mudanças de um dia só. No texto, a IA pode repetir a regra numa data em que
 * ela mudou (ex.: falar do chope na terça em que a promoção virou caipirinha).
 *
 * Só avisa: a tela e o MCP mostram, nada é bloqueado (detector de palavras
 * erra às vezes). Horário de funcionamento ("terça a domingo, das 18h às 23h")
 * não entra: não tem programação nem valor.
 */

/** Minúsculas e sem acento ("Terça" -> "terca"). */
function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

const MESES = 'janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro'

/** Um dia: da semana, data, mês ou data comemorativa. */
const DIA = new RegExp(
  [
    '\\b(segunda|terca|quarta|quinta|sexta)s?(-? ?feiras?)?\\b',
    '\\b(sabado|domingo)s?\\b',
    '\\bfins? de semana\\b',
    '\\b\\d{1,2}/\\d{1,2}(/\\d{2,4})?\\b',
    `\\b\\d{1,2} de (${MESES})\\b`,
    `\\b(em|no mes de|durante|todo) (${MESES})\\b`,
    '\\b(natal|reveillon|ano novo|carnaval|pascoa|dia das maes|dia dos pais|dia dos namorados|feriados?|vesperas?)\\b',
  ].join('|')
)

/** O que a Agenda guarda: programação do dia ou valor que muda por data. */
const PROGRAMACAO_OU_VALOR = new RegExp(
  [
    '\\b(djs?|bandas?|musica ao vivo|som ao vivo|ao vivo|shows?|atracao|atracoes|apresentac(ao|oes)|pagode|samba|sertanejo|forro|jazz|karaoke|stand ?up)\\b',
    '\\b(promocao|promocoes|promo|em dobro|dobradinha|happy ?hour|desconto|descontos|cortesia|gratis|meia entrada|open ?(bar|food)|festival|noite d[aeo]s?)\\b',
    '\\b(entrada|couvert|rodizio|feijoada|chopp?s?|chopes?|menu especial|cardapio especial|prato do dia)\\b',
  ].join('|')
)

const MAX_TRECHO = 140

/** Frases do texto (linha, ou frase terminada em . ! ? ;). */
function frases(texto: string): string[] {
  return texto
    .split(/\n+/)
    .flatMap((linha) => linha.split(/(?<=[.!?;])\s+/))
    .map((f) => f.replace(/^[\s\-*•]+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/**
 * Trechos que parecem regra que muda por data (vazio = nada a avisar), na
 * ordem do texto, sem repetir, cortados em 140 caracteres.
 */
export function trechosQueSaoDaAgenda(texto: string | null | undefined): string[] {
  if (!texto?.trim()) return []
  const achados: string[] = []
  for (const frase of frases(texto)) {
    const n = normalizar(frase)
    if (!DIA.test(n) || !PROGRAMACAO_OU_VALOR.test(n)) continue
    const trecho = frase.length > MAX_TRECHO ? `${frase.slice(0, MAX_TRECHO - 1).trimEnd()}…` : frase
    if (!achados.includes(trecho)) achados.push(trecho)
  }
  return achados
}

/** O aviso em uma frase (MCP do Hermes). null = nada a avisar. */
export function avisoDeAgendaNoTexto(texto: string | null | undefined): string | null {
  const trechos = trechosQueSaoDaAgenda(texto)
  if (!trechos.length) return null
  const lista = trechos.slice(0, 3).map((t) => `"${t}"`).join('; ')
  const mais = trechos.length > 3 ? ` (e mais ${trechos.length - 3})` : ''
  return (
    `Parece regra que muda por data: ${lista}${mais}. ` +
    'O que muda por data fica na Agenda da Casa (alterar_agenda): lá a IA sabe qual regra vale em cada dia, inclusive as mudanças de um dia só. ' +
    'No texto, a IA pode repetir essa regra numa data em que ela mudou. Mostre isto ao responsável.'
  )
}
