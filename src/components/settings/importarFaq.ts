/**
 * Leitura de planilha CSV para importar perguntas e respostas na base de
 * conhecimento. Arquivo puro (roda no navegador): sem dependencia nova.
 *
 * Aceita "pergunta;resposta", "pergunta,resposta" ou separado por tab, com ou
 * sem cabecalho, campos entre aspas (com quebra de linha e "" dentro).
 */

export interface ItemImportado {
  pergunta: string
  resposta: string
}

export const LIMITE_PERGUNTA = 500
export const LIMITE_RESPOSTA = 4000
export const MAX_ITENS_IMPORTACAO = 200

/** Separador mais provavel: o que mais aparece na primeira linha, fora de aspas. */
function separadorDe(texto: string): string {
  const candidatos = [';', ',', '\t']
  const contagem = new Map(candidatos.map((c) => [c, 0]))
  let aspas = false
  for (const ch of texto) {
    if (ch === '"') aspas = !aspas
    else if (!aspas && (ch === '\n' || ch === '\r')) break
    else if (!aspas && contagem.has(ch)) contagem.set(ch, (contagem.get(ch) ?? 0) + 1)
  }
  let melhor = ';'
  let max = -1
  for (const c of candidatos) {
    const n = contagem.get(c) ?? 0
    if (n > max) {
      melhor = c
      max = n
    }
  }
  return melhor
}

/** Linhas e colunas do CSV (aspas, "" escapado e quebra de linha dentro das aspas). */
export function lerCsv(texto: string): string[][] {
  const fonte = texto.replace(/^﻿/, '')
  const sep = separadorDe(fonte)
  const linhas: string[][] = []
  let linha: string[] = []
  let campo = ''
  let aspas = false
  for (let i = 0; i < fonte.length; i++) {
    const ch = fonte[i]
    if (aspas) {
      if (ch === '"') {
        if (fonte[i + 1] === '"') {
          campo += '"'
          i++
        } else {
          aspas = false
        }
      } else {
        campo += ch
      }
      continue
    }
    if (ch === '"') {
      aspas = true
    } else if (ch === sep) {
      linha.push(campo)
      campo = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && fonte[i + 1] === '\n') i++
      linha.push(campo)
      linhas.push(linha)
      linha = []
      campo = ''
    } else {
      campo += ch
    }
  }
  if (campo || linha.length) {
    linha.push(campo)
    linhas.push(linha)
  }
  return linhas.filter((l) => l.some((c) => c.trim()))
}

function normalizar(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

const CABECALHO_PERGUNTA = ['pergunta', 'perguntas', 'question', 'questao', 'duvida']
const CABECALHO_RESPOSTA = ['resposta', 'respostas', 'answer', 'retorno']

/**
 * Perguntas e respostas da planilha. Com cabecalho, usa as colunas de
 * "pergunta" e "resposta"; sem, a 1a e a 2a coluna. Linha sem as duas fica
 * de fora (e conta em `ignoradas`).
 */
export function itensDoCsv(texto: string): { itens: ItemImportado[]; ignoradas: number } {
  const linhas = lerCsv(texto)
  if (!linhas.length) return { itens: [], ignoradas: 0 }

  const cabecalho = linhas[0].map(normalizar)
  const colPergunta = cabecalho.findIndex((c) => CABECALHO_PERGUNTA.includes(c))
  const colResposta = cabecalho.findIndex((c) => CABECALHO_RESPOSTA.includes(c))
  const temCabecalho = colPergunta >= 0 && colResposta >= 0
  const iP = temCabecalho ? colPergunta : 0
  const iR = temCabecalho ? colResposta : 1

  const itens: ItemImportado[] = []
  let ignoradas = 0
  for (const linha of temCabecalho ? linhas.slice(1) : linhas) {
    const pergunta = (linha[iP] ?? '').trim()
    const resposta = (linha[iR] ?? '').trim()
    if (pergunta.length < 3 || !resposta) {
      ignoradas++
      continue
    }
    itens.push({ pergunta: pergunta.slice(0, LIMITE_PERGUNTA), resposta: resposta.slice(0, LIMITE_RESPOSTA) })
  }
  return { itens, ignoradas }
}

/** Item pronto para salvar (a API de FAQ exige pergunta e resposta). */
export function itemValido(i: ItemImportado): boolean {
  return i.pergunta.trim().length >= 3 && i.resposta.trim().length > 0
}
