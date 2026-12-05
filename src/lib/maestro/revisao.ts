import type { RegistroChamada, ResultadoConversa } from './llm'
import { respostasOficiais, reescreveuRespostaOficial, trocarPelaRespostaOficial } from './resposta-oficial'
import { palavrasProibidasNoTexto, tirarPalavrasProibidas } from '@/lib/personalidade'

/**
 * Revisao da resposta do Maestro ANTES de enviar (v1.89, piloto da Maison).
 *
 * O que o modelo escreve as vezes nao bate com o que ele fez:
 *   - promete passar para a consultora/equipe sem chamar o encaminhamento
 *     (a cliente fica esperando e ninguem e avisado);
 *   - diz "vou verificar/consultar" sem consultar nada;
 *   - cita termos internos ("base de conhecimento", "o sistema mostra",
 *     "a ferramenta") para a cliente;
 *   - solta uma palavra de outro alfabeto ("Ficou alguma dúvida? даара").
 *
 * Quando acontece, o modelo refaz UMA vez a resposta, com o aviso do que estava
 * errado e com as ferramentas disponiveis (pode encaminhar ou consultar agora).
 * Nunca encaminha so pelo texto. As duas primeiras checagens valem so no
 * Comercial (onde foram medidas; no restaurante o prompt padrao manda dizer
 * "vou verificar com a equipe"); o outro alfabeto vale para todos.
 *
 * v1.92: resposta oficial do FAQ reescrita pela IA (no modo "exata", ver
 * ./resposta-oficial). Vale para quem estiver nesse modo (o Comercial, por
 * padrao): refaz uma vez pedindo o codigo; se ela insistir, o proprio sistema
 * troca o trecho reescrito pelo codigo (e o envio, pelo texto oficial).
 *
 * v1.93: palavra proibida no painel de Personalidade. Refaz uma vez dizendo
 * quais; se a IA insistir, o sistema tira a palavra.
 */

export type ProblemaResposta =
  | 'promessa_encaminhar'
  | 'promessa_consulta'
  | 'palavra_interna'
  | 'outro_alfabeto'
  | 'faq_reescrito'
  | 'palavra_proibida'

export const ROTULO_PROBLEMA: Record<ProblemaResposta, string> = {
  promessa_encaminhar: 'prometeu passar para a equipe sem encaminhar',
  promessa_consulta: 'disse que ia consultar sem consultar',
  palavra_interna: 'citou termo interno para o cliente',
  outro_alfabeto: 'escreveu em outro alfabeto',
  faq_reescrito: 'reescreveu a resposta oficial do FAQ',
  palavra_proibida: 'usou palavra proibida na Personalidade',
}

/** Ferramentas que de fato passam a conversa (ou a duvida) para alguem da equipe. */
export const FERRAMENTAS_DE_ENCAMINHAR = new Set([
  'transferir_para_humano',
  'encaminhar_para_eventos',
  'encaminhar_para_especialista',
  // Comercial: grava a duvida no card e o roteiro manda dizer que o especialista responde.
  'atualizar_qualificacao',
])

/** Alfabetos que nunca fazem sentido numa conversa em portugues (cirilico, hebraico, arabe, tailandes, japones, chines, coreano). */
const OUTRO_ALFABETO = /[Ѐ-ӿ֐-׿؀-ۿ฀-๿぀-ヿ㐀-鿿가-힯]/
// A palavra sai, a pontuacao colada nela fica ("好的," -> ",").
const PALAVRA_DE_OUTRO_ALFABETO = /[^\s.,!?;:]*[Ѐ-ӿ֐-׿؀-ۿ฀-๿぀-ヿ㐀-鿿가-힯][^\s.,!?;:]*/g

const QUEM_DA_EQUIPE = '(consultor(a|as|es)?|especialista(s)?|equipe|time|atendente(s)?|gerente|responsave(l|is)|vendedor(a|as|es)?|colega(s)?|setor)'

const PROMESSA_ENCAMINHAR = [
  // "vou deixar com a consultora", "vou passar para a equipe", "vou verificar com o gerente"
  new RegExp(
    '\\b(vou|vamos|irei|iremos|ja vou)\\s+(te\\s+|lhe\\s+)?(deixar|passar|encaminhar|transferir|direcionar|repassar|conectar|acionar|chamar|avisar|verificar|consultar|confirmar|checar|ver|falar)\\b[^.!?\\n]{0,60}\\b' +
      QUEM_DA_EQUIPE +
      '\\b'
  ),
  // "a consultora vai te chamar", "a equipe vai entrar em contato"
  new RegExp(
    '\\b' + QUEM_DA_EQUIPE + '\\s+(ja\\s+)?(vai|vao|ira|irao)\\s+(te\\s+|lhe\\s+)?(chamar|ligar|entrar em contato|retornar|contatar|responder)\\b'
  ),
]

const PROMESSA_CONSULTA =
  /\b(vou|vamos|irei|deixa eu|deixe-me|deixa-me|ja vou)\s+(dar uma\s+|so\s+)?(verificar|consultar|checar|conferir|pesquisar)\b/

const PALAVRAS_INTERNAS = [
  /\bbase de (conhecimento|dados)\b/,
  /\b(o|no|pelo|segundo o|conforme o)\s+sistema\s+(nao\s+)?(mostra|indica|informa|diz|registra|registrou|retorna|retornou|consta|aparece|encontrou)\b/,
  /\b(a|na|pela)\s+ferramenta\b/,
  /\b(minhas|nas minhas|segundo as minhas)\s+instrucoes\b/,
  /\b(meu|o meu)\s+(prompt|roteiro)\b/,
  /\b(function call|tool call|chamada de funcao)\b/,
]

/** Minusculas e sem acento: as regras acima nao dependem de como o modelo acentuou. */
function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

export interface ContextoRevisao {
  texto: string
  chamadas: RegistroChamada[]
  /** Uma ferramenta encerrou o turno (transferiu, encaminhou com pausa). */
  encerrou: boolean
  /** Comercial: promessa sem acao e termos internos tambem sao conferidos. */
  comercial: boolean
  /** A conversa ja foi passada para a equipe antes (card encaminhado ou atendimento aberto). */
  jaEncaminhada: boolean
  /** Ultima mensagem do cliente (se ele escreveu em outro alfabeto, a IA pode responder nele). */
  textoDoCliente: string
  /** Palavras que a empresa proibiu no painel de Personalidade (v1.93). */
  proibidas?: string[]
}

export function problemasDaResposta(c: ContextoRevisao): ProblemaResposta[] {
  const problemas: ProblemaResposta[] = []
  if (!c.texto.trim()) return problemas
  const t = normalizar(c.texto)

  if (c.comercial) {
    const encaminhou =
      c.encerrou || c.jaEncaminhada || c.chamadas.some((x) => x.ok && FERRAMENTAS_DE_ENCAMINHAR.has(x.nome))
    const prometeuEncaminhar = PROMESSA_ENCAMINHAR.some((r) => r.test(t))
    if (prometeuEncaminhar && !encaminhou) problemas.push('promessa_encaminhar')
    // "vou verificar" sem NENHUMA consulta no turno (com a equipe ja caiu na regra acima).
    if (!prometeuEncaminhar && PROMESSA_CONSULTA.test(t) && c.chamadas.length === 0) problemas.push('promessa_consulta')
    if (PALAVRAS_INTERNAS.some((r) => r.test(t))) problemas.push('palavra_interna')
  }

  if (OUTRO_ALFABETO.test(c.texto) && !OUTRO_ALFABETO.test(c.textoDoCliente)) problemas.push('outro_alfabeto')
  if (reescreveuRespostaOficial(c.texto, respostasOficiais(c.chamadas))) problemas.push('faq_reescrito')
  if (palavrasProibidasNoTexto(c.texto, c.proibidas).length) problemas.push('palavra_proibida')
  return problemas
}

/** Tira as palavras de outro alfabeto (ultimo recurso, se o modelo insistir). */
export function tirarOutroAlfabeto(texto: string): string {
  return texto
    .replace(PALAVRA_DE_OUTRO_ALFABETO, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([?.!,;:])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

const INSTRUCAO: Record<ProblemaResposta, string> = {
  promessa_encaminhar:
    'Você prometeu passar a conversa para alguém (consultora, especialista, equipe) sem chamar a ferramenta de encaminhamento: ninguém seria avisado e o cliente ficaria esperando. Se o caso precisa mesmo da equipe, chame a ferramenta de encaminhamento adequada agora; se não precisa, responda sem prometer contato.',
  promessa_consulta:
    'Você disse que ia consultar/verificar, mas não consultou nada. Consulte agora (chame a ferramenta) e responda com o resultado, ou responda sem prometer uma consulta que não vai acontecer.',
  palavra_interna:
    'Você citou termos internos (base de conhecimento, sistema, ferramenta, instruções). O cliente não conhece isso: diga a mesma coisa sem esses termos.',
  outro_alfabeto: 'Você escreveu palavras em outro alfabeto. Escreva só em português.',
  faq_reescrito:
    'Você reescreveu com as suas palavras uma resposta oficial da base. Ela vai exatamente como a empresa escreveu: se ela responde à pergunta do cliente, escreva o código dela num parágrafo sozinho no lugar do seu texto (antes, no máximo uma frase curta; a próxima pergunta, se houver, em outro parágrafo). Se ela não responde à pergunta, responda sem usar o conteúdo dela.',
  palavra_proibida: 'Você usou palavras que a empresa proibiu. Escreva a mesma resposta sem elas, trocando por outras palavras.',
}

function instrucao(p: ProblemaResposta, texto: string, chamadas: RegistroChamada[], proibidas?: string[]): string {
  if (p === 'palavra_proibida') {
    const usadas = palavrasProibidasNoTexto(texto, proibidas)
    return usadas.length ? `${INSTRUCAO[p]} Proibidas que apareceram: ${usadas.map((x) => `"${x}"`).join(', ')}.` : INSTRUCAO[p]
  }
  if (p !== 'faq_reescrito') return INSTRUCAO[p]
  const codigo = reescreveuRespostaOficial(texto, respostasOficiais(chamadas))
  return codigo ? `${INSTRUCAO[p]} O código é [[${codigo}]].` : INSTRUCAO[p]
}

/** O aviso que vai junto do prompt na segunda tentativa. */
export function notaDeRevisao(texto: string, problemas: ProblemaResposta[], chamadas: RegistroChamada[], proibidas?: string[]): string {
  const feitas = chamadas.length
    ? chamadas.map((c) => `- ${c.nome}: ${c.resultado.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')
    : '- nenhuma'
  return [
    '## Revisão da sua resposta (ela NÃO foi enviada)',
    `Você escreveu: «${texto.slice(0, 1500)}»`,
    '',
    'O que precisa mudar:',
    ...problemas.map((p) => `- ${instrucao(p, texto, chamadas, proibidas)}`),
    '',
    'Ferramentas que você já chamou nesta resposta (não repita; use o resultado):',
    feitas,
    '',
    'Escreva agora a resposta certa para o cliente.',
  ].join('\n')
}

export interface ResultadoRevisao {
  conversa: ResultadoConversa
  /** O que foi revisado, em palavras (vai para o Registro da IA). null = nada a revisar. */
  motivo: string | null
}

/**
 * Confere a resposta e, se precisar, refaz UMA vez. `refazer` recebe a nota e
 * devolve a nova conversa (ou null se nao der tempo); erro na segunda tentativa
 * mantem a primeira resposta (nunca derruba o turno).
 */
export async function revisarResposta(p: {
  conversa: ResultadoConversa
  contexto: Omit<ContextoRevisao, 'texto' | 'chamadas' | 'encerrou'>
  refazer: (nota: string) => Promise<ResultadoConversa | null>
}): Promise<ResultadoRevisao> {
  const primeira = p.conversa
  const antes = problemasDaResposta({ ...p.contexto, texto: primeira.texto, chamadas: primeira.chamadas, encerrou: primeira.encerrou })
  if (!antes.length) return { conversa: primeira, motivo: null }

  let segunda: ResultadoConversa | null = null
  try {
    segunda = await p.refazer(notaDeRevisao(primeira.texto, antes, primeira.chamadas, p.contexto.proibidas))
  } catch (err) {
    console.error('[maestro/revisao] falha ao refazer a resposta:', (err as Error)?.message)
  }

  let conversa: ResultadoConversa = primeira
  if (segunda && segunda.texto.trim()) {
    conversa = {
      texto: segunda.texto,
      chamadas: [...primeira.chamadas, ...segunda.chamadas],
      uso: { entrada: primeira.uso.entrada + segunda.uso.entrada, saida: primeira.uso.saida + segunda.uso.saida },
      voltas: primeira.voltas + segunda.voltas,
      encerrou: primeira.encerrou || segunda.encerrou,
      ...(primeira.raciocinioRecusado || segunda.raciocinioRecusado
        ? { raciocinioRecusado: primeira.raciocinioRecusado ?? segunda.raciocinioRecusado }
        : {}),
    }
  }

  let depois = problemasDaResposta({ ...p.contexto, texto: conversa.texto, chamadas: conversa.chamadas, encerrou: conversa.encerrou })
  if (depois.includes('outro_alfabeto')) {
    conversa = { ...conversa, texto: tirarOutroAlfabeto(conversa.texto) }
    depois = depois.filter((x) => x !== 'outro_alfabeto')
  }
  if (depois.includes('palavra_proibida')) {
    conversa = { ...conversa, texto: tirarPalavrasProibidas(conversa.texto, p.contexto.proibidas) }
    depois = depois.filter((x) => x !== 'palavra_proibida')
  }
  let trocouPelaOficial = false
  if (depois.includes('faq_reescrito')) {
    conversa = { ...conversa, texto: trocarPelaRespostaOficial(conversa.texto, respostasOficiais(conversa.chamadas)) }
    depois = depois.filter((x) => x !== 'faq_reescrito')
    trocouPelaOficial = true
  }

  const rotulos = antes.map((x) => ROTULO_PROBLEMA[x]).join('; ')
  const oficial = trocouPelaOficial ? ' O sistema trocou o trecho pela resposta oficial do FAQ.' : ''
  const motivo = depois.length
    ? `Resposta revisada antes de enviar (${rotulos}), mas ainda: ${depois.map((x) => ROTULO_PROBLEMA[x]).join('; ')}.${oficial}`
    : `Resposta refeita antes de enviar: ${rotulos}.${oficial}`
  return { conversa, motivo }
}
