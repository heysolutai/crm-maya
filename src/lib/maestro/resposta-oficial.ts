import type { RegistroChamada } from './llm'
import { ABRE_OFICIAL, FECHA_OFICIAL } from '@/lib/ai-tools/base-conhecimento'

/**
 * Resposta oficial do FAQ (v1.92): o Maestro troca o código que a IA escreveu
 * ([[FAQ-1a2b3c]]) pelo texto que a empresa cadastrou, exatamente como está.
 *
 * O texto oficial vem do próprio resultado de buscar_conhecimento deste turno
 * (ver textoDaBaseExata em src/lib/ai-tools/base-conhecimento.ts): não há
 * consulta nova ao banco, e um código que não veio de uma busca deste turno
 * não vira texto nenhum.
 *
 * A troca acontece DEPOIS de quebrar a resposta em mensagens: o código é
 * curto, então a resposta oficial vai inteira numa mensagem (com os
 * parágrafos dela) e a próxima pergunta, em outra. E depois da revisão: o
 * texto da empresa ("a equipe vai te chamar") não pode disparar as checagens
 * que valem para o que a IA escreve.
 *
 * Funções puras, para testar.
 */

type Chamada = Pick<RegistroChamada, 'nome' | 'ok' | 'resultado'>

const MARCADOR = /\[\[\s*(FAQ-[0-9a-f]{6})\s*\]\]/gi

function escaparRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const BLOCO = new RegExp(
  `\\[\\[(FAQ-[0-9a-f]{6})\\]\\][^\\n]*\\n(?:Pergunta cadastrada:[^\\n]*\\n)?${escaparRegex(ABRE_OFICIAL)}([\\s\\S]*?)${escaparRegex(FECHA_OFICIAL)}`,
  'g'
)

/** Código -> texto oficial, de todas as buscas na base deste turno. */
export function respostasOficiais(chamadas: Chamada[]): Map<string, string> {
  const mapa = new Map<string, string>()
  for (const c of chamadas) {
    if (c.nome !== 'buscar_conhecimento' || !c.ok) continue
    for (const m of c.resultado.matchAll(BLOCO)) {
      const texto = m[2].trim()
      if (texto) mapa.set(chave(m[1]), texto)
    }
  }
  return mapa
}

function chave(codigo: string): string {
  return `FAQ-${codigo.slice(4).toLowerCase()}`
}

/** A resposta tem algum código de resposta oficial? */
export function temCodigo(texto: string): boolean {
  return new RegExp(MARCADOR.source, 'i').test(texto)
}

/**
 * Troca cada código pelo texto oficial. Código desconhecido (inventado, ou de
 * uma busca que não aconteceu neste turno) sai do texto: nunca chega ao
 * cliente.
 */
export function expandirRespostas(texto: string, oficiais: Map<string, string>): { texto: string; usados: string[]; desconhecidos: string[] } {
  const usados: string[] = []
  const desconhecidos: string[] = []
  const porChave = new Map([...oficiais].map(([k, v]) => [chave(k), v]))
  const trocado = texto.replace(MARCADOR, (_m, codigo: string) => {
    const oficial = porChave.get(chave(codigo))
    if (oficial === undefined) {
      desconhecidos.push(codigo)
      return ''
    }
    usados.push(chave(codigo))
    return oficial
  })
  return {
    texto: trocado
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    usados,
    desconhecidos,
  }
}

/** Expande cada mensagem já quebrada; a que fica vazia (só um código desconhecido) sai. */
export function expandirPartes(partes: string[], oficiais: Map<string, string>): string[] {
  return partes.map((p) => expandirRespostas(p, oficiais).texto).filter(Boolean)
}

// ─── A IA reescreveu a resposta oficial? ────────────────────────────────────

/** Palavras que não dizem o assunto (com 4+ letras, sem acento). */
const VAZIAS = new Set(
  (
    'para pelo pela pelos pelas como mais muito muita muitos muitas voce voces nosso nossa nossos nossas temos tem ' +
    'isso isto essa esse esta este estas estes aqui sobre qual quais quando onde pode podem posso seja sera ser estar ' +
    'tambem ainda entao porque pois mesmo cada todo toda todos todas outro outra outros outras sempre claro certo ' +
    'perfeito otimo otima legal ola tudo bem obrigado obrigada favor gente sim nao seus suas dele dela eles elas ' +
    'qualquer algum alguma alguns algumas fazer feito existe existem dias'
  ).split(' ')
)

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Raiz curta das palavras de assunto ("alugamos" e "aluguel" -> "alug"). */
function palavrasDeAssunto(texto: string): string[] {
  return (normalizar(texto).match(/[a-z]+/g) ?? []).filter((p) => p.length >= 4 && !VAZIAS.has(p)).map((p) => p.slice(0, 4))
}

function frases(texto: string): string[] {
  return texto
    .replace(/([.!?…])\s+/g, '$1\n')
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
}

function ehPergunta(frase: string): boolean {
  return /\?[\s\p{Extended_Pictographic}️]*$/u.test(frase)
}

/** Parte da frase que afirma algo (as perguntas ficam de fora: são o próximo passo do atendimento). */
function afirmacoes(texto: string): string {
  return frases(texto)
    .filter((f) => !ehPergunta(f))
    .join(' ')
}

const PARECIDO = 0.6

/** Quanto das palavras de assunto de `texto` está na resposta oficial (0 a 1) e quantas são. */
function semelhanca(texto: string, oficial: Set<string>): { proporcao: number; comuns: number; total: number } {
  const palavras = palavrasDeAssunto(texto)
  if (!palavras.length) return { proporcao: 0, comuns: 0, total: 0 }
  const comuns = palavras.filter((p) => oficial.has(p)).length
  return { proporcao: comuns / palavras.length, comuns, total: palavras.length }
}

/**
 * Código da resposta oficial que a IA reescreveu com as próprias palavras, ou
 * null. Só olha quando a IA NÃO usou código nenhum (se usou, ela escolheu) e
 * só o que ela afirmou: a maior parte das palavras de assunto tem que estar
 * no texto oficial ("Sim, alugamos acessórios!" contra "Sim! Temos uma linha
 * de acessórios para aluguel..."). Resposta de quem achou que o item não
 * responde ("no feriado ainda não temos o horário") quase não divide palavras
 * com ele e passa.
 */
export function reescreveuRespostaOficial(texto: string, oficiais: Map<string, string>): string | null {
  if (!oficiais.size || !texto.trim() || temCodigo(texto)) return null
  const afirmado = afirmacoes(texto)
  let melhor: { codigo: string; proporcao: number } | null = null
  for (const [codigo, oficial] of oficiais) {
    const s = semelhanca(afirmado, new Set(palavrasDeAssunto(oficial)))
    if (s.comuns >= 2 && s.proporcao >= PARECIDO && (!melhor || s.proporcao > melhor.proporcao)) {
      melhor = { codigo, proporcao: s.proporcao }
    }
  }
  return melhor?.codigo ?? null
}

/**
 * Último recurso da revisão (a IA reescreveu de novo depois do aviso): os
 * parágrafos que repetem a resposta oficial viram o código dela, uma vez; a
 * pergunta que vinha junto continua, num parágrafo seu. Saudação e frase de
 * abertura (sem palavras do assunto) ficam como estão.
 */
export function trocarPelaRespostaOficial(texto: string, oficiais: Map<string, string>): string {
  const codigo = reescreveuRespostaOficial(texto, oficiais)
  if (!codigo) return texto
  const oficial = new Set(palavrasDeAssunto(oficiais.get(codigo) ?? ''))
  const saida: string[] = []
  let colocou = false
  for (const paragrafo of texto.split(/\n[ \t]*\n+/)) {
    const s = semelhanca(afirmacoes(paragrafo), oficial)
    if (!(s.comuns >= 1 && s.proporcao >= 0.5)) {
      saida.push(paragrafo)
      continue
    }
    if (!colocou) {
      saida.push(`[[${codigo}]]`)
      colocou = true
    }
    const perguntas = frases(paragrafo).filter(ehPergunta)
    if (perguntas.length) saida.push(perguntas.join(' '))
  }
  return saida.join('\n\n')
}
