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

export function textoDaBaseParaOMaestro(itens: { text: string; score: number }[]): string {
  if (!itens.length) return BASE_SEM_RESPOSTA
  const lista = itens.map((r, i) => `${i + 1}. (semelhança ${nota(r.score)}) ${r.text}`).join('\n\n')
  return (
    'Itens da base de conhecimento mais parecidos com a pergunta (semelhança de 0 a 1). ' +
    'Use só o que responde DIRETAMENTE ao que foi perguntado. Se os itens falam de um assunto parecido mas não ' +
    'respondem (ex.: perguntou de feriado e o item fala do horário normal; perguntou se dá para comprar e o item ' +
    'fala de aluguel), não use: siga a sua regra para quando não tem a informação.\n\n' +
    lista
  ).slice(0, LIMITE_TEXTO)
}
