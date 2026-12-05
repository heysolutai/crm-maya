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

/**
 * Palavra de empresa em qualquer lugar do nome ("PIZZARIA BELLA", "Loja do
 * Zé", "Studio X Ltda"): perfil de negocio, nao de pessoa. Comparado sem acento.
 */
const PALAVRAS_DE_EMPRESA = new Set([
  'pizzaria', 'restaurante', 'bar', 'lanchonete', 'padaria', 'confeitaria', 'doceria', 'cafeteria', 'hamburgueria',
  'churrascaria', 'sorveteria', 'acaiteria', 'buffet', 'delivery', 'loja', 'store', 'shop', 'boutique', 'mercado',
  'supermercado', 'distribuidora', 'comercio', 'atacado', 'ltda', 'eireli', 'mei', 'cia', 'empresa', 'grupo',
  'equipe', 'studio', 'estudio', 'salao', 'barbearia', 'clinica', 'consultorio', 'oficina', 'imobiliaria', 'imoveis',
  'petshop', 'farmacia', 'drogaria', 'academia', 'escola', 'colegio', 'igreja', 'hotel', 'pousada', 'turismo',
  'viagens', 'transportes', 'construtora', 'engenharia', 'advocacia', 'advogados', 'contabilidade', 'agencia',
  'marketing', 'digital', 'solucoes', 'servicos', 'vendas', 'atendimento', 'suporte', 'oficial', 'eventos',
])

/**
 * Apelido de parentesco ou carinho como primeira palavra ("Mãe", "Vó Lurdes",
 * "Amor"): nao e como o restaurante deve chamar o cliente.
 */
const APELIDOS = new Set([
  'mae', 'mamae', 'pai', 'papai', 'vo', 'vovo', 'avo', 'tia', 'tio', 'titia', 'titio', 'dinda', 'dindo', 'madrinha',
  'padrinho', 'irmao', 'irma', 'mano', 'mana', 'filho', 'filha', 'primo', 'prima', 'sogra', 'sogro', 'cunhado',
  'cunhada', 'esposa', 'esposo', 'marido', 'mulher', 'namorado', 'namorada', 'amor', 'amorzinho', 'mozao', 'mozinho',
  'vida', 'bebe', 'baby', 'gata', 'gato', 'lindo', 'querida', 'querido', 'casa', 'trabalho', 'eu', 'meu',
  'minha', 'chefe', 'patrao', 'patroa',
])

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

/**
 * Nome limpo para a IA, ou null quando nao ha nome de pessoa util: so
 * telefone ou emoji, marcador ("Cliente"), perfil de empresa ("PIZZARIA
 * BELLA") ou apelido de parentesco/carinho ("Mãe", "Amor"). Na duvida, sem
 * nome: cumprimentar sem nome nunca ofende; chamar de "Pizzaria" sim.
 */
export function nomeLimpoDoCliente(nome: string | null | undefined): string | null {
  const palavras = palavrasDoNome(nome)
  if (palavras.length === 0) return null
  const chaves = palavras.map(semAcento)
  const chave = chaves.join(' ')
  if (NAO_E_NOME.has(chave) || COMECO_DE_MARCADOR.test(chave)) return null
  if (chaves.some((p) => PALAVRAS_DE_EMPRESA.has(p))) return null
  const primeiraUtil = chaves.find((p) => !TRATAMENTOS.has(p))
  if (primeiraUtil && APELIDOS.has(primeiraUtil)) return null
  return palavras.map((p, i) => ajustarCaixa(p, i === 0)).join(' ')
}

/** Primeiro nome para cumprimentar ("Dra. Ana Lima" -> "Ana"), ou null. */
export function primeiroNomeDoCliente(nome: string | null | undefined): string | null {
  const limpo = nomeLimpoDoCliente(nome)
  if (!limpo) return null
  const primeiro = limpo.split(' ').find((p) => p.length >= 2 && !TRATAMENTOS.has(semAcento(p)))
  return primeiro ?? null
}

/**
 * Nome provisorio do CADASTRO (v1.95): vazio, "Novo Cliente" ou so o telefone,
 * com ou sem o 9 e com ou sem formatacao ("556182540572", "+55 61 9825-0572").
 *
 * O contato nasce assim quando a primeira mensagem chega sem nome (ex.: a
 * confirmacao de reserva que outro sistema manda antes de a pessoa escrever).
 * Esse nome e trocado pelo nome real assim que ele chegar. Antes, a troca so
 * acontecia se o nome fosse IGUAL ao telefone gravado; com DDD fora de SP/RJ/ES
 * o WhatsApp manda o numero sem o 9 e o cadastro guarda com o 9, entao nunca
 * batia e o contato ficava com o numero para sempre.
 */
export function nomeEhProvisorio(nome: string | null | undefined): boolean {
  const t = (nome ?? '').trim()
  if (!t) return true
  if (t.toLowerCase() === 'novo cliente') return true
  return /^[\d\s+().-]+$/.test(t)
}

/** O primeiro candidato que e nome de verdade (perfil do WhatsApp, agenda), sem espacos nas pontas. */
export function nomeReal(...candidatos: Array<string | null | undefined>): string | undefined {
  for (const candidato of candidatos) {
    const t = (candidato ?? '').trim()
    if (t && !nomeEhProvisorio(t)) return t
  }
  return undefined
}

/**
 * Nome para gravar no contato quando chega uma mensagem: so troca se o nome
 * atual for provisorio e o que chegou for nome de verdade. Nome real que ja
 * esta no cadastro (do perfil, da agenda ou digitado pela equipe) nunca muda.
 */
export function nomeParaTrocar(atual: string | null | undefined, chegou: string | null | undefined): string | undefined {
  if (!nomeEhProvisorio(atual)) return undefined
  return nomeReal(chegou)
}
