/**
 * O que a busca na base de conhecimento (buscar_conhecimento) devolve ao
 * Maestro. Funções puras (sem banco), para testar.
 *
 * A busca acha os itens mais PARECIDOS com a pergunta, e parecido não é o
 * mesmo que responder: "Vocês abrem no feriado de 25/12?" acha "horário de
 * funcionamento seg-sáb" com nota alta (mesmo assunto), e a IA respondia o
 * horário normal como se fosse do feriado. Um corte de nota não separa esses
 * casos sem cortar respostas certas; por isso o texto pede à IA que use só o
 * que responde DIRETAMENTE e, se nada responde, siga a regra de quando não tem
 * a informação. A nota de cada item vai junto (ajuda a IA e a calibrar no
 * simular_conversa). Piloto da Maison, 02-03/12/2026.
 *
 * O n8n (POST /api/ai-tools) continua recebendo os textos de sempre.
 */

/** Itens abaixo desta semelhança (0 a 1) nem chegam à IA. */
export const NOTA_MINIMA_BASE = 0.25

export const BASE_SEM_RESPOSTA =
  'NENHUM ITEM DA BASE DE CONHECIMENTO RESPONDE A ESTA PERGUNTA. Não responda por suposição nem com um assunto parecido: siga a sua regra para quando não tem a informação (se não houver outra, diga que vai verificar com a equipe).'

const LIMITE_TEXTO = 4000

function nota(n: number): string {
  return n.toFixed(2).replace('.', ',')
}

const CABECALHO =
  'Itens da base de conhecimento mais parecidos com a pergunta (semelhança de 0 a 1). ' +
  'Use só o que responde DIRETAMENTE ao que foi perguntado. Se os itens falam de um assunto parecido mas não ' +
  'respondem (ex.: perguntou de feriado e o item fala do horário normal; perguntou se dá para comprar e o item ' +
  'fala de aluguel), não use: siga a sua regra para quando não tem a informação.\n\n'

export function textoDaBaseParaOMaestro(itens: { text: string; score: number }[]): string {
  if (!itens.length) return BASE_SEM_RESPOSTA
  const lista = itens.map((r, i) => `${i + 1}. (semelhança ${nota(r.score)}) ${r.text}`).join('\n\n')
  return (CABECALHO + lista).slice(0, LIMITE_TEXTO)
}

// ─── Resposta oficial (v1.92) ───────────────────────────────────────────────
//
// Feedback dos clientes do Comercial: a IA lia a resposta do FAQ como material
// de consulta e reescrevia do jeito dela, seca e resumida ("Vocês alugam
// acessórios?", Maison 04/12). No modo "exata" a IA não copia o texto: escreve
// o CÓDIGO da resposta ([[FAQ-1a2b3c]]) e o Maestro troca pelo texto oficial
// na hora de enviar (src/lib/maestro/resposta-oficial.ts). Assim o texto sai
// exatamente como a empresa escreveu, por construção, não por obediência.

/**
 * Como a IA usa as respostas do FAQ:
 *   - exata: envia o texto cadastrado (no máximo uma frase curta antes);
 *   - adaptar: usa as informações e escreve do jeito dela (o de sempre).
 */
export type ModoRespostaFaq = 'exata' | 'adaptar'

/**
 * Modo do agente (behaviorSettings.faq_resposta). Sem escolha salva: o
 * Comercial usa "exata"; o restaurante continua no "adaptar" de sempre.
 */
export function modoRespostaFaq(behaviorSettings: unknown, tipo: 'restaurante' | 'comercial' | undefined): ModoRespostaFaq {
  const b = behaviorSettings && typeof behaviorSettings === 'object' ? (behaviorSettings as Record<string, unknown>) : {}
  if (b.faq_resposta === 'exata' || b.faq_resposta === 'adaptar') return b.faq_resposta
  return tipo === 'comercial' ? 'exata' : 'adaptar'
}

/** Código curto e estável de um item (o mesmo FAQ tem o mesmo código em qualquer busca). */
export function codigoDaResposta(faqId: string): string | null {
  const hex = faqId.replace(/-/g, '').toLowerCase()
  return /^[0-9a-f]{6}/.test(hex) ? `FAQ-${hex.slice(0, 6)}` : null
}

export const ABRE_OFICIAL = 'Resposta oficial:\n"""\n'
export const FECHA_OFICIAL = '\n"""'

const CABECALHO_EXATA =
  'RESPOSTA OFICIAL: a empresa escreveu cada resposta do jeito que quer que o cliente leia. Quando um item responde à pergunta:\n' +
  '- Não reescreva, não resuma e não complete a resposta oficial. Escreva só o código dela (ex.: [[FAQ-1a2b3c]]) num parágrafo sozinho: o sistema troca o código pelo texto oficial, exatamente como foi escrito, mesmo que seja longo.\n' +
  '- Antes do código, se quiser, uma frase curta ligando à pergunta (ex.: "Sim!", "Boa pergunta!"), sem repetir o que a resposta oficial já diz. Se ela já começa respondendo, não precisa. Na primeira resposta da conversa, a saudação vem antes, como de costume.\n' +
  '- Se for fazer a próxima pergunta do atendimento, faça depois do código, em outro parágrafo.\n' +
  '- Se dois itens respondem a partes diferentes da pergunta, use os dois códigos, cada um no seu parágrafo.\n' +
  '- Se o cliente escreveu em outro idioma, não use o código: traduza a resposta oficial com fidelidade.\n\n'

function umaLinha(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * buscar_conhecimento no modo "exata": cada item com o código, a pergunta
 * cadastrada e a resposta oficial entre aspas triplas. Item que não cabe
 * inteiro no limite sai da lista (cortado no meio, o texto oficial seria
 * enviado pela metade). Item sem o texto separado (índice antigo) vai como no
 * modo "adaptar", sem código.
 */
export function textoDaBaseExata(itens: { text: string; score: number; metadata?: Record<string, unknown> }[]): string {
  if (!itens.length) return BASE_SEM_RESPOSTA
  let texto = CABECALHO + CABECALHO_EXATA
  let n = 0
  for (const r of itens) {
    const m = r.metadata ?? {}
    const resposta = typeof m.answer === 'string' ? m.answer.trim().replace(/"{3,}/g, '""') : ''
    const codigo = typeof m.faq_id === 'string' ? codigoDaResposta(m.faq_id) : null
    const pergunta = typeof m.question === 'string' ? umaLinha(m.question) : ''
    const item =
      codigo && resposta
        ? `${n + 1}. Código [[${codigo}]] (semelhança ${nota(r.score)})\n` +
          (pergunta ? `Pergunta cadastrada: ${pergunta}\n` : '') +
          `${ABRE_OFICIAL}${resposta}${FECHA_OFICIAL}`
        : `${n + 1}. (semelhança ${nota(r.score)}) ${r.text}`
    const proximo = `${texto}${n ? '\n\n' : ''}${item}`
    if (proximo.length > LIMITE_TEXTO) {
      if (n === 0) return (CABECALHO + `1. (semelhança ${nota(r.score)}) ${r.text}`).slice(0, LIMITE_TEXTO)
      break
    }
    texto = proximo
    n++
  }
  return texto
}
