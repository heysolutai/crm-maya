/**
 * Nome do cliente para a IA usar ({nome} da saudacao, resposta das regras).
 *
 * O nome vem do perfil do WhatsApp (senderName) ou do cadastro, e chega de
 * tudo quanto e jeito: "ANDRÉ PEREIRA", "~Ju 🌻", "Dra. Ana", so emoji, so o
 * telefone, ou um marcador como "Cliente". Em vez de deixar o modelo deduzir,
 * o sistema limpa e entrega o primeiro nome pronto (ou "sem nome").
 *
 * Funcoes puras: testaveis sem banco.
 */

/** Marcadores que nao sao nome de gente (cadastro automatico, teste). */
const NAO_E_NOME = new Set([
  'cliente',
  'cliente teste',
  'contato',
  'novo contato',
  'usuario',
  'lead',
  'teste',
  'whatsapp',
  'desconhecido',
  'sem nome',
  'unknown',
  'user',
  'anonimo',
])

/** Comeco que denuncia marcador ("Cliente 123", "Contato WhatsApp"). */
const COMECO_DE_MARCADOR = /^(cliente|contato|lead|usuario|teste)\b/

/** Tratamentos que nao sao o primeiro nome ("Dra. Ana" -> Ana). */
const TRATAMENTOS = new Set(['dr', 'dra', 'sr', 'sra', 'srta', 'prof', 'profa', 'pe', 'padre', 'mr', 'mrs', 'ms'])

/** Conectivos que ficam minusculos no nome completo ("Maria da Silva"). */
const CONECTIVOS = new Set(['da', 'de', 'do', 'das', 'dos', 'e'])

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** "ANDRÉ" / "andré" -> "André"; grafia mista ("McDonald") fica como esta. */
function ajustarCaixa(palavra: string, primeira: boolean): string {
  const tudoIgual = palavra === palavra.toUpperCase() || palavra === palavra.toLowerCase()
  if (!tudoIgual) return palavra
  const minuscula = palavra.toLocaleLowerCase('pt-BR')
  if (!primeira && CONECTIVOS.has(minuscula)) return minuscula
  return minuscula.charAt(0).toLocaleUpperCase('pt-BR') + minuscula.slice(1)
}

/** Palavras com letra, sem emoji nem simbolo (hifen e apostrofo ficam: "Ana-Clara", "D'Ávila"). */
function palavrasDoNome(nome: string | null | undefined): string[] {
  return (nome || '')
    .normalize('NFC')
    .split(/\s+/)
    .map((p) => p.replace(/[^\p{L}'’-]/gu, '').replace(/^['’-]+|['’-]+$/g, ''))
    .filter((p) => /\p{L}/u.test(p))
}

/** Nome limpo para a IA, ou null quando nao ha nome util (so telefone, emoji, marcador). */
export function nomeLimpoDoCliente(nome: string | null | undefined): string | null {
  const palavras = palavrasDoNome(nome)
  if (palavras.length === 0) return null
  const chave = semAcento(palavras.join(' '))
  if (NAO_E_NOME.has(chave) || COMECO_DE_MARCADOR.test(chave)) return null
  return palavras.map((p, i) => ajustarCaixa(p, i === 0)).join(' ')
}

/** Primeiro nome para cumprimentar ("Dra. Ana Lima" -> "Ana"), ou null. */
export function primeiroNomeDoCliente(nome: string | null | undefined): string | null {
  const limpo = nomeLimpoDoCliente(nome)
  if (!limpo) return null
  const primeiro = limpo.split(' ').find((p) => p.length >= 2 && !TRATAMENTOS.has(semAcento(p)))
  return primeiro ?? null
}
