/**
 * Agenda da casa: o que vale em cada data no atendimento (valor de entrada,
 * rodizio, atracao/DJ, observacao). Funcoes puras (sem banco): a regra do dia
 * e resolvida AQUI, no codigo, e a IA recebe so o texto pronto daquele dia.
 *
 * Fronteira: a agenda NUNCA guarda horario, vaga, dia fechado ou reserva (nem
 * evento com reserva paga). Isso e do sistema de reservas (Reserve Maya).
 *
 * Prioridade, por categoria: data especifica > periodo > toda semana.
 * Categorias diferentes se somam no mesmo dia (entrada + DJ). Duas regras da
 * MESMA categoria e do MESMO tipo que valem no mesmo dia sao conflito: quem
 * grava recusa (regrasEmConflito), para nunca haver duvida de qual vale.
 *
 * Datas sao AAAA-MM-DD no horario de Brasilia (o mesmo calendario da IA).
 */

export const FUSO_DA_CASA = 'America/Sao_Paulo'
/**
 * Periodo maximo de uma consulta do Maestro (dias, contando o primeiro e o
 * ultimo). v1.96: era 7; agora a IA ve ate 60 dias de uma vez ("o que tem em
 * janeiro?"). Uma data so nunca teve limite de distancia.
 */
export const MAX_DIAS_CONSULTA = 60
/** O n8n segue com o limite da v1.77 (7 dias), como os textos congelados (texto-n8n.ts). */
export const MAX_DIAS_CONSULTA_N8N = 7
/**
 * Ate quantos dias a resposta lista TODOS os dias, inclusive os sem
 * programacao (como sempre foi). Acima disso (periodo longo), so os dias com
 * programacao, para a IA nao receber dezenas de dias vazios.
 */
export const DIAS_LISTA_COMPLETA = 7

export const CATEGORIAS_PADRAO = [
  { chave: 'entrada', nome: 'Valor de Entrada' },
  { chave: 'rodizio', nome: 'Rodízio' },
  { chave: 'atracao', nome: 'Atração / DJ' },
  { chave: 'observacao', nome: 'Observação' },
] as const

export type TipoRegra = 'data' | 'periodo' | 'semanal'
export const TIPOS_REGRA: TipoRegra[] = ['data', 'periodo', 'semanal']
const PRIORIDADE: Record<TipoRegra, number> = { data: 3, periodo: 2, semanal: 1 }

export interface Categoria {
  chave: string
  nome: string
  /** true = das padrao (no codigo); false = criada pelo restaurante. */
  padrao: boolean
}

export interface RegraAgenda {
  id: string
  categoria: string
  tipo: TipoRegra
  /** data: o dia. periodo: o inicio. semanal: inicio da vigencia (null = desde sempre). */
  inicio: string | null
  /** periodo: o fim. semanal: fim da vigencia (null = sem fim). data: null. */
  fim: string | null
  /** semanal: 0 = domingo ... 6 = sabado. */
  diasSemana: number[]
  textoCliente: string
  notaInterna: string | null
  ativa: boolean
  /** ISO: desempate (e versao) quando duas regras antigas ainda colidem. */
  atualizadaEm: string
}

/** O que vale num dia, ja resolvido. */
export interface DiaDaAgenda {
  data: string
  /** "sexta-feira, 27/11" */
  rotulo: string
  itens: { categoria: string; nomeCategoria: string; texto: string; notaInterna: string | null; regraId: string; tipo: TipoRegra }[]
}

const NOMES_DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']

// ─── Datas ──────────────────────────────────────────────────────────────

/** Hoje na casa (Brasilia), AAAA-MM-DD. */
export function hojeNaCasa(agora: Date = new Date()): string {
  return agora.toLocaleDateString('en-CA', { timeZone: FUSO_DA_CASA })
}

/** Meio-dia UTC do dia: conta de dias sem cair no dia anterior por fuso. */
function meioDia(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`)
}

export function dataValida(iso: unknown): iso is string {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  const d = meioDia(iso)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso
}

export function somarDias(iso: string, n: number): string {
  const d = meioDia(iso)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Dias de `a` ate `b` (b - a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((meioDia(b).getTime() - meioDia(a).getTime()) / 86_400_000)
}

/** 0 = domingo ... 6 = sabado. */
export function diaDaSemana(iso: string): number {
  return meioDia(iso).getUTCDay()
}

/** "sexta-feira, 27/11" */
export function rotuloDoDia(iso: string): string {
  const d = meioDia(iso)
  const semana = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long' }).format(d)
  const diaMes = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' }).format(d)
  return `${semana}, ${diaMes}`
}

/** "27/11/2026" */
export function dataBR(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

/** "segunda", "terca", "sábado", "sexta-feira" ou 0..6 -> 0..6 (null = nao reconheceu). */
export function lerDiaDaSemana(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 6 ? v : null
  if (typeof v !== 'string') return null
  const limpo = v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/-feira$/, '')
    .trim()
  const i = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'].indexOf(limpo)
  return i >= 0 ? i : null
}

// ─── Regras ─────────────────────────────────────────────────────────────

/** A regra vale neste dia (ignorando prioridade)? */
export function valeNoDia(r: Pick<RegraAgenda, 'tipo' | 'inicio' | 'fim' | 'diasSemana' | 'ativa'>, iso: string): boolean {
  if (!r.ativa) return false
  if (r.tipo === 'data') return r.inicio === iso
  if (r.tipo === 'periodo') return !!r.inicio && !!r.fim && r.inicio <= iso && iso <= r.fim
  if (!r.diasSemana.includes(diaDaSemana(iso))) return false
  return (!r.inicio || r.inicio <= iso) && (!r.fim || iso <= r.fim)
}

/**
 * "Nao vale neste dia" (v1.98): regra de data especifica SEM texto. Como data
 * vence periodo e semana, ela cala a categoria naquele dia (a regra de sempre
 * nao vale ali). Sem coluna nova no banco: texto vazio so e aceito assim.
 */
export function naoVale(r: Pick<RegraAgenda, 'tipo' | 'textoCliente'>): boolean {
  return r.tipo === 'data' && !r.textoCliente.trim()
}

const ganhaDe = (r: RegraAgenda, atual: RegraAgenda | undefined) =>
  !atual ||
  PRIORIDADE[r.tipo] > PRIORIDADE[atual.tipo] ||
  (PRIORIDADE[r.tipo] === PRIORIDADE[atual.tipo] && r.atualizadaEm > atual.atualizadaEm)

/** Por categoria, a regra que vale no dia (inclusive "nao vale"). */
function vencedorasDoDia(regras: RegraAgenda[], iso: string): Map<string, RegraAgenda> {
  const vencedora = new Map<string, RegraAgenda>()
  for (const r of regras) {
    if (valeNoDia(r, iso) && ganhaDe(r, vencedora.get(r.categoria))) vencedora.set(r.categoria, r)
  }
  return vencedora
}

/**
 * O que vale no dia: por categoria, a regra de maior prioridade (data >
 * periodo > semanal); empate (so em dado antigo, a gravacao recusa) fica com a
 * alterada por ultimo. "Nao vale neste dia" ganha e a categoria some do dia.
 * Categorias na ordem de `categorias`.
 */
export function resolverDia(regras: RegraAgenda[], iso: string, categorias: Categoria[]): DiaDaAgenda {
  const vencedora = vencedorasDoDia(regras, iso)
  const ordem = new Map(categorias.map((c, i) => [c.chave, i]))
  const nome = new Map(categorias.map((c) => [c.chave, c.nome]))
  const itens = [...vencedora.values()]
    .filter((r) => !naoVale(r))
    .sort((a, b) => (ordem.get(a.categoria) ?? 999) - (ordem.get(b.categoria) ?? 999))
    .map((r) => ({
      categoria: r.categoria,
      nomeCategoria: nome.get(r.categoria) ?? r.categoria,
      texto: r.textoCliente,
      notaInterna: r.notaInterna,
      regraId: r.id,
      tipo: r.tipo,
    }))
  return { data: iso, rotulo: rotuloDoDia(iso), itens }
}

/** Uma mudanca "so neste dia" (para a tela: painel do dia e marca no calendario). */
export interface ExcecaoDoDia {
  categoria: string
  /** A regra de data especifica deste dia (a mudanca). */
  regraId: string
  /** true = "Nao vale neste dia": a categoria fica sem nada neste dia. */
  naoVale: boolean
  /** A regra de sempre (semanal ou periodo) que ela substitui neste dia; null se nao ha. */
  substitui: { regraId: string; texto: string; quando: string } | null
}

/** Dia do calendario da tela: o que vale e as mudancas "so neste dia". */
export type DiaDoCalendario = DiaDaAgenda & { excecoes: ExcecaoDoDia[] }

/**
 * As mudancas "so neste dia": regra de data especifica que vence uma regra de
 * sempre (toda semana ou periodo) da mesma categoria. Data especifica sozinha
 * nao e mudanca; "nao vale" sempre aparece (mesmo sem regra embaixo, para a
 * tela oferecer "Voltar ao normal").
 */
export function excecoesDoDia(regras: RegraAgenda[], iso: string): ExcecaoDoDia[] {
  const excecoes: ExcecaoDoDia[] = []
  for (const [categoria, vencedora] of vencedorasDoDia(regras, iso)) {
    if (vencedora.tipo !== 'data') continue
    const deSempre = vencedorasDoDia(
      regras.filter((r) => r.categoria === categoria && r.tipo !== 'data'),
      iso
    ).get(categoria)
    if (!deSempre && !naoVale(vencedora)) continue
    excecoes.push({
      categoria,
      regraId: vencedora.id,
      naoVale: naoVale(vencedora),
      substitui: deSempre ? { regraId: deSempre.id, texto: deSempre.textoCliente, quando: descreverQuando(deSempre) } : null,
    })
  }
  return excecoes
}

/**
 * As proximas datas em que uma regra vale, a partir de `de` (previa do
 * formulario: "ter 08/12, ter 15/12..."). Procura ate um ano a frente.
 */
export function proximasDatas(r: Pick<RegraAgenda, 'tipo' | 'inicio' | 'fim' | 'diasSemana'>, de: string, quantas = 4): string[] {
  const datas: string[] = []
  const regra = { ...r, ativa: true }
  const inicio = r.inicio && r.inicio > de ? r.inicio : de
  for (let i = 0, d = inicio; i < 366 && datas.length < quantas; i++, d = somarDias(d, 1)) {
    if (r.fim && d > r.fim) break
    if (valeNoDia(regra, d)) datas.push(d)
  }
  return datas
}

const MIN = '0000-01-01'
const MAX = '9999-12-31'

/** As duas regras (mesma categoria e tipo) valeriam no mesmo dia? */
function colidem(a: Omit<RegraAgenda, 'id' | 'atualizadaEm'>, b: Omit<RegraAgenda, 'id' | 'atualizadaEm'>): boolean {
  if (a.tipo === 'data') return a.inicio === b.inicio
  if (a.tipo === 'periodo') return !!a.inicio && !!a.fim && !!b.inicio && !!b.fim && a.inicio <= b.fim && b.inicio <= a.fim
  if (!a.diasSemana.some((d) => b.diasSemana.includes(d))) return false
  return (a.inicio ?? MIN) <= (b.fim ?? MAX) && (b.inicio ?? MIN) <= (a.fim ?? MAX)
}

/**
 * Regras ativas da mesma categoria e do mesmo tipo que valeriam num mesmo dia
 * que `nova` (vazio = pode gravar). `nova.id` (edicao) nao conflita consigo.
 */
export function regrasEmConflito(nova: Omit<RegraAgenda, 'id' | 'atualizadaEm'> & { id?: string }, todas: RegraAgenda[]): RegraAgenda[] {
  if (!nova.ativa) return []
  return todas.filter((r) => r.id !== nova.id && r.ativa && r.categoria === nova.categoria && r.tipo === nova.tipo && colidem(nova, r))
}

/** "em 25/12/2026" | "de 01/12/2026 a 31/12/2026" | "toda sexta e sábado (a partir de 01/12/2026)" */
export function descreverQuando(r: Pick<RegraAgenda, 'tipo' | 'inicio' | 'fim' | 'diasSemana'>): string {
  if (r.tipo === 'data') return r.inicio ? `em ${dataBR(r.inicio)}` : 'sem data'
  if (r.tipo === 'periodo') return r.inicio && r.fim ? `de ${dataBR(r.inicio)} a ${dataBR(r.fim)}` : 'sem período'
  const dias = [...r.diasSemana].sort((a, b) => a - b).map((d) => NOMES_DIAS[d])
  const lista = dias.length > 1 ? `${dias.slice(0, -1).join(', ')} e ${dias[dias.length - 1]}` : dias[0] ?? '?'
  const vigencia =
    r.inicio && r.fim
      ? ` (de ${dataBR(r.inicio)} a ${dataBR(r.fim)})`
      : r.inicio
        ? ` (a partir de ${dataBR(r.inicio)})`
        : r.fim
          ? ` (até ${dataBR(r.fim)})`
          : ''
  return `${dias.length === 1 && (dias[0] === 'sábado' || dias[0] === 'domingo') ? 'todo' : 'toda'} ${lista}${vigencia}`
}

/** A regra ja nao vale para nenhum dia de hoje em diante? */
export function regraVencida(r: Pick<RegraAgenda, 'tipo' | 'inicio' | 'fim'>, hoje: string): boolean {
  if (r.tipo === 'data') return !!r.inicio && r.inicio < hoje
  return !!r.fim && r.fim < hoje
}

/** Problemas da regra (vazio = valida). Mesmas regras na tela e no MCP. */
export function problemasDaRegra(r: Omit<RegraAgenda, 'id' | 'atualizadaEm'>, categorias: Categoria[]): string[] {
  const p: string[] = []
  if (!categorias.some((c) => c.chave === r.categoria)) {
    p.push(`categoria "${r.categoria}" não existe (use: ${categorias.map((c) => c.chave).join(', ')})`)
  }
  if (r.tipo === 'data') {
    if (!dataValida(r.inicio)) p.push('data específica: informe a data (AAAA-MM-DD)')
    if (r.fim || r.diasSemana.length) p.push('data específica não tem fim nem dias da semana')
  } else if (r.tipo === 'periodo') {
    if (!dataValida(r.inicio) || !dataValida(r.fim)) p.push('período: informe início e fim (AAAA-MM-DD)')
    else if (r.inicio! > r.fim!) p.push('período: o início vem depois do fim')
    if (r.diasSemana.length) p.push('período não tem dias da semana (para "toda sexta", use o tipo semanal)')
  } else {
    if (!r.diasSemana.length || r.diasSemana.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      p.push('toda semana: informe os dias da semana')
    }
    if (new Set(r.diasSemana).size !== r.diasSemana.length) p.push('toda semana: dia da semana repetido')
    if (r.inicio && !dataValida(r.inicio)) p.push('vigência: início inválido (AAAA-MM-DD)')
    if (r.fim && !dataValida(r.fim)) p.push('vigência: fim inválido (AAAA-MM-DD)')
    if (r.inicio && r.fim && dataValida(r.inicio) && dataValida(r.fim) && r.inicio > r.fim) p.push('vigência: o início vem depois do fim')
  }
  // Sem texto so a data especifica ("Nao vale neste dia"); quem grava confere se foi pedido assim (servico.ts).
  if (!r.textoCliente.trim() && r.tipo !== 'data') p.push('informe o texto para o cliente')
  if (r.textoCliente.length > 500) p.push('texto para o cliente: no máximo 500 caracteres')
  if ((r.notaInterna ?? '').length > 500) p.push('nota interna: no máximo 500 caracteres')
  return p
}

// ─── Avisos ao gravar ───────────────────────────────────────────────────

/** Minusculas e sem acento, para achar palavras ("Não abre" -> "nao abre"). */
function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/** Onde o dono ajusta o calendario de reservas (o alerta da tela leva para la). */
export const LINK_RESERVE_MAYA = 'https://reservemaya.com.br/login'

export interface AvisoDaRegra {
  /** reservas = pode conflitar com o calendario de reservas (o alerta traz o link do Reserve Maya). */
  tipo: 'reservas' | 'valor_na_atracao' | 'todo_dia'
  titulo: string
  texto: string
}

/**
 * Indicios de que o dono quer mudar o calendario de reservas por aqui, na ordem
 * de gravidade. O alerta mostra UM so (o primeiro): pouca informacao, direto.
 */
const CONFLITOS_COM_RESERVAS: { padrao: RegExp; titulo: string; texto: string }[] = [
  {
    padrao:
      /\bfechad[oa]s?\b|\b(fechamos|fecharemos)\b|\b(casa|restaurante) fecha(ra)?\b|\bnao (abre|abrimos|abriremos|abrira|funciona|funcionamos|funcionara|atende|atendemos)\b/,
    titulo: 'Isto não fecha o dia para reservas',
    texto: 'Para não receber reservas nessa data, bloqueie no Reserve Maya.',
  },
  {
    padrao: /\bpagamento antecipado\b|\bpre ?-?pag[oa]s?\b|\bpag(ar|o|a|amento) antecipad[oa]?(mente)?\b|\breservas? (pag|antecipad)[a-z]*\b/,
    titulo: 'Isto não cria reserva com pagamento antecipado',
    texto: 'Valor e cobrança de reserva paga são cadastrados no Reserve Maya.',
  },
  {
    padrao:
      /\b(abrimos|abriremos)\b|\babr(e|ira) (as|so|somente|apenas|mais|a partir|normal)|\b(casa|restaurante) abre\b|\bhorario de (funcionamento|reserva|reservas)\b|\bfuncionamento\b/,
    titulo: 'Isto não muda o horário das reservas',
    texto: 'Os horários do dia são ajustados no Reserve Maya.',
  },
  {
    padrao: /\bvagas?\b|\blotad[oa]s?\b|\besgotad[oa]s?\b|\bsem mesas?\b/,
    titulo: 'Isto não muda as vagas',
    texto: 'A disponibilidade de mesas é ajustada no Reserve Maya.',
  },
  {
    padrao: /\breserv(a|as|ar|e|ado|ada|ados|adas)\b/,
    titulo: 'Isto não altera as reservas',
    texto: 'Se for uma regra de reserva, ajuste no Reserve Maya.',
  },
]

/** Usos comuns no cardapio que nao falam do calendario ("menu fechado", "vinho reserva"). */
const USOS_LIVRES = /\b(cardapio|menu|pacote|preco|valor)s? fechad[oa]s?\b|\b(gran|vinhos?|whisky|uisque) reserva\b/g

/**
 * Alertas de uma regra (vazio = nada a alertar). Nao bloqueiam: a tela mostra
 * enquanto o dono digita; no MCP, gravar com alerta exige confirmar_avisos.
 * Palavras como "reserva" aparecem em texto legitimo ("gratis para quem tem
 * reserva"), por isso e alerta e nao recusa.
 */
export function alertasDaRegra(r: Pick<RegraAgenda, 'categoria' | 'tipo' | 'inicio' | 'fim' | 'diasSemana' | 'textoCliente'>): AvisoDaRegra[] {
  const alertas: AvisoDaRegra[] = []
  const texto = normalizar(r.textoCliente).replace(USOS_LIVRES, ' ')
  const conflito = CONFLITOS_COM_RESERVAS.find((c) => c.padrao.test(texto))
  if (conflito) alertas.push({ tipo: 'reservas', titulo: conflito.titulo, texto: conflito.texto })
  if (r.categoria === 'atracao' && /r\$\s*\d|\d+([.,]\d+)?\s*reais\b/.test(texto)) {
    alertas.push({
      tipo: 'valor_na_atracao',
      titulo: 'Valor junto da atração',
      texto: 'Se for o preço para entrar, crie outra regra em Valor de Entrada.',
    })
  }
  if (r.tipo === 'semanal' && new Set(r.diasSemana).size === 7 && !r.inicio && !r.fim) {
    alertas.push({ tipo: 'todo_dia', titulo: 'Vale todos os dias', texto: 'O que vale sempre fica melhor na base de conhecimento.' })
  }
  return alertas
}

/** Os mesmos alertas em texto corrido (MCP do Hermes: previa e recusa). */
export function avisosDaRegra(r: Parameters<typeof alertasDaRegra>[0]): string[] {
  return alertasDaRegra(r).map((a) => `${a.titulo}. ${a.texto}${a.tipo === 'reservas' ? ` (${LINK_RESERVE_MAYA.replace('https://', '')})` : ''}`)
}

// ─── Texto para a IA ────────────────────────────────────────────────────

function notasDoDia(dia: DiaDaAgenda): string[] {
  return dia.itens.map((i) => i.notaInterna?.trim()).filter((n): n is string => !!n)
}

/**
 * Palavras de bastidor que o cliente nao ouve (v1.97: a IA disse "nao ha
 * programacao especial cadastrada"). Vai nas duas respostas: com e sem itens.
 */
export const SEM_BASTIDORES = 'Não fale em agenda, cadastro, cadastrada, registrada ou sistema.'

/** Como a IA usa os itens: abertura dela, conteudo fiel, sem rotulo. */
const COMO_INFORMAR =
  'Só o começo da resposta é seu: uma frase curta e natural, ligada ao que o cliente perguntou (ex.: "Na sexta, 27/11, ..."). ' +
  'O texto de cada item vai completo e fiel: nomes, valores, horários e condições exatamente como estão, sem resumir, arredondar, juntar com outra informação nem acrescentar nada. ' +
  'Não copie o nome da categoria como rótulo (ex.: "Atração / DJ:"); use a categoria só para a frase fazer sentido (ex.: "a entrada é R$ 30,00 por pessoa"). ' +
  SEM_BASTIDORES

/**
 * Dia sem item. A frase depende do que o cliente perguntou: programacao ->
 * "nao temos programacao especial nesse dia", sem afirmar que nao havera;
 * valor ou regra da casa -> base de conhecimento (e o texto do agente, para
 * quem ainda tem preco la), sem falar de programacao. `nesse`: "nesse dia",
 * "nesses dias" ou "nesse período", para a frase modelo.
 */
function semProgramacao(quando: string, nesse: string): string {
  return (
    `Não há programação especial para ${quando}. ` +
    `Se o cliente perguntou da programação (atração, DJ, o que tem no dia), diga só isso, numa frase simples como "Não temos programação especial ${nesse}.", sem afirmar que não haverá atração, DJ ou cobrança. ` +
    'Se perguntou de um valor ou regra da casa (entrada, rolha, couvert, taxa...), não fale de programação: busque na base de conhecimento (buscar_conhecimento) e responda com o que vier; se não vier, use os dados do restaurante no texto do agente, se houver. Não invente valores. ' +
    SEM_BASTIDORES
  )
}

/**
 * Resposta de consultar_agenda (Maestro): os dias com os itens separados (sem
 * rotulo nem pontuacao colada no texto do dono) e a instrucao pronta. A nota
 * interna vai num campo separado, com o nome marcando que nao se diz.
 * O n8n recebe o texto congelado da v1.77 (texto-n8n.ts).
 */
/**
 * v1.104: nome sugerido para um assunto novo, a partir do texto da regra
 * ("Happy Hour: 16h30 às 19h (...)" -> "Happy Hour"; "- Almoço executivo:
 * 11h30..." -> "Almoço executivo"). Vazio quando não dá para sugerir.
 */
export function sugerirAssunto(texto: string): string {
  const t = texto.trim().replace(/^[-–•*\s]+/, '')
  const antes = (t.split(/[:(–]| - /)[0] ?? '').trim()
  const base = antes && antes.length <= 40 ? antes : t.split(/\s+/).slice(0, 3).join(' ')
  const limpo = base
    .replace(/[^\p{L}\p{N}\s&/]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim()
  return limpo ? limpo.charAt(0).toUpperCase() + limpo.slice(1) : ''
}

/** v1.102: evento especial do Reserve Maya num dia aberto vira um item do dia para a IA. */
export const CATEGORIA_EVENTO_RESERVE_MAYA = 'evento_reserve_maya'

export function itemDoEventoReserveMaya(ev: { nome: string; inicio: string | null; fim: string | null; esgotado: boolean }): DiaDaAgenda['itens'][number] {
  const hora = ev.inicio && ev.fim && ev.inicio !== ev.fim ? ` das ${ev.inicio} às ${ev.fim}` : ev.inicio ? ` às ${ev.inicio}` : ''
  return {
    categoria: CATEGORIA_EVENTO_RESERVE_MAYA,
    nomeCategoria: 'Evento (sistema de reservas)',
    texto: `${ev.nome}${hora}${ev.esgotado ? ' (esgotado)' : ''}`,
    notaInterna: null,
    regraId: 'reserve-maya',
    tipo: 'data',
  }
}

export const LINHA_EVENTO_RESERVE_MAYA =
  'Itens da categoria "Evento (sistema de reservas)" vêm do sistema de reservas: valor, vagas e reserva desse evento só por ele. Não invente.'

/** Junta uma linha à instrução da resposta (JSON ou texto simples). */
export function comInstrucaoExtra(resposta: string, linha: string): string {
  try {
    const obj = JSON.parse(resposta) as { instruction?: string } & Record<string, unknown>
    if (obj && typeof obj === 'object') return JSON.stringify({ ...obj, instruction: `${obj.instruction ?? ''} ${linha}`.trim() })
  } catch {
    // texto simples
  }
  return `${resposta} ${linha}`
}

/**
 * Dias fechados no Reserve Maya (data -> motivo que pode ser dito ao cliente).
 * v1.99: o Reserve Maya manda no funcionamento; a programação do Chat nesses
 * dias não chega à IA.
 */
export type FechadosNoReserveMaya = Map<string, string | null>

/**
 * Com dia fechado no Reserve Maya no período: esses dias saem da programação e
 * a instrução manda dizer que a casa estará fechada. Os outros dias seguem a
 * resposta de sempre (dias_fechados vem à parte, para a IA não misturar).
 */
function respostaComFechados(dias: DiaDaAgenda[], fechados: FechadosNoReserveMaya): string {
  const fechadosAqui = dias.filter((d) => fechados.has(d.data))
  const abertos = dias.filter((d) => !fechados.has(d.data))
  const lista = fechadosAqui.map((d) => {
    const motivo = fechados.get(d.data)
    return motivo ? `${d.rotulo} (${motivo})` : d.rotulo
  })
  const linha =
    `A casa estará fechada em ${lista.join(', ')}, segundo o sistema de reservas. ` +
    'Diga isso ao cliente e não informe programação, atração nem valores desses dias.'
  const diasFechados = fechadosAqui.map((d) => ({ date: d.data, date_label: d.rotulo, fechado: true, motivo_fechamento: fechados.get(d.data) ?? null }))
  if (!abertos.length) return JSON.stringify({ dias_fechados: diasFechados, instruction: `${linha} ${SEM_BASTIDORES}` })
  const resto = respostaDaConsulta(abertos)
  try {
    const obj = JSON.parse(resto) as { instruction?: string } & Record<string, unknown>
    return JSON.stringify({ ...obj, dias_fechados: diasFechados, instruction: `${linha} Nos outros dias: ${obj.instruction ?? ''}`.trim() })
  } catch {
    // Período longo sem programação: a resposta é texto simples.
    return JSON.stringify({ dias_fechados: diasFechados, instruction: `${linha} Nos outros dias: ${resto}` })
  }
}

export function respostaDaConsulta(dias: DiaDaAgenda[], fechados?: FechadosNoReserveMaya): string {
  if (fechados?.size && dias.some((d) => fechados.has(d.data))) return respostaComFechados(dias, fechados)
  if (dias.length > DIAS_LISTA_COMPLETA) return respostaDoPeriodoLongo(dias)
  const comAlgo = dias.filter((d) => d.itens.length)
  const vazios = dias.filter((d) => !d.itens.length)
  const instrucao = comAlgo.length
    ? [
        'Responda com os itens de cada dia em "dias".',
        COMO_INFORMAR,
        'Se o cliente perguntou de um assunto (ex.: entrada), informe esse item completo; se perguntou de forma geral ("o que tem sexta?"), informe todos os itens do dia.',
        'Para essa data e esse assunto, isto vale mais que a base de conhecimento. Se o assunto que ele perguntou não está nos itens (ex.: rolha), vale a base: busque lá (buscar_conhecimento).',
        vazios.length
          ? `Nos dias sem itens (${vazios.map((d) => d.rotulo).join(', ')}): não há programação especial; diga isso só se o cliente perguntou da programação, sem afirmar que não haverá atração, DJ ou cobrança.`
          : null,
        'Nunca diga ao cliente o que vier em nota_interna_NAO_DIZER_AO_CLIENTE.',
      ]
        .filter(Boolean)
        .join(' ')
    : dias.length === 1
      ? semProgramacao(dias[0].rotulo, 'nesse dia')
      : semProgramacao('estes dias', 'nesses dias')
  return JSON.stringify({
    dias: dias.map((d) => ({
      date: d.data,
      date_label: d.rotulo,
      itens: d.itens.map((i) => ({ categoria: i.categoria, nome_categoria: i.nomeCategoria, texto: i.texto })),
      ...(notasDoDia(d).length ? { nota_interna_NAO_DIZER_AO_CLIENTE: notasDoDia(d) } : {}),
    })),
    instruction: instrucao,
  })
}

/**
 * Periodo longo (mais de 7 dias, ate 60): so os dias COM programacao vao em
 * "dias"; os outros viram uma contagem. A instrucao pede para responder so o
 * que o cliente perguntou e, se forem muitas datas, citar as mais proximas
 * (WhatsApp nao e lugar de lista de 60 dias). Item continua completo e fiel.
 */
function respostaDoPeriodoLongo(dias: DiaDaAgenda[]): string {
  const primeiro = dias[0]
  const ultimo = dias[dias.length - 1]
  const periodo = `de ${primeiro.rotulo} a ${ultimo.rotulo}`
  const comAlgo = dias.filter((d) => d.itens.length)
  if (!comAlgo.length) return semProgramacao(`o período ${periodo}`, 'nesse período')
  const vazios = dias.length - comAlgo.length
  const instrucao = [
    `Período ${periodo}: em "dias" estão só as datas com programação.`,
    vazios
      ? `Nas outras ${vazios} datas do período não há programação especial; diga isso só se o cliente perguntou da programação, sem afirmar que não haverá atração, DJ ou cobrança.`
      : null,
    'Responda com os itens de cada dia em "dias".',
    COMO_INFORMAR,
    'Se o cliente perguntou de um assunto (ex.: entrada), informe esse item completo; se perguntou de forma geral ("o que tem sexta?"), informe todos os itens do dia.',
    'Para essa data e esse assunto, isto vale mais que a base de conhecimento. Se o assunto que ele perguntou não está nos itens (ex.: rolha), vale a base: busque lá (buscar_conhecimento).',
    'Período longo: responda só o que o cliente perguntou. Se forem muitas datas, não mande tudo de uma vez: cite as mais próximas e pergunte se ele quer saber de outra data.',
    'Nunca diga ao cliente o que vier em nota_interna_NAO_DIZER_AO_CLIENTE.',
  ]
    .filter(Boolean)
    .join(' ')
  return JSON.stringify({
    periodo: { inicio: primeiro.data, fim: ultimo.data, dias_no_periodo: dias.length, dias_com_programacao: comAlgo.length },
    dias: comAlgo.map((d) => ({
      date: d.data,
      date_label: d.rotulo,
      itens: d.itens.map((i) => ({ categoria: i.categoria, nome_categoria: i.nomeCategoria, texto: i.texto })),
      ...(notasDoDia(d).length ? { nota_interna_NAO_DIZER_AO_CLIENTE: notasDoDia(d) } : {}),
    })),
    instruction: instrucao,
  })
}

/**
 * Bloco colado no fim da confirmacao de reserva (Maestro): a programacao do
 * dia, para a IA contar uma unica vez sem outra busca. Cada texto entre aspas
 * (fiel, sem ponto colado); a categoria antes dele so da sentido a frase.
 * null = nada no dia. O n8n recebe o texto congelado da v1.77 (texto-n8n.ts).
 */
export function blocoDaReserva(dia: DiaDaAgenda): string | null {
  if (!dia.itens.length) return null
  const notas = notasDoDia(dia)
  const itens = dia.itens.map((i) => `${i.nomeCategoria}: "${i.texto.trim()}"`).join('; ')
  return [
    `\n\nProgramação de ${dia.rotulo} (Agenda da casa) — ${itens}.`,
    'Depois de enviar a confirmação acima, conte isso ao cliente uma única vez, numa frase curta e natural: o texto entre aspas vai completo e fiel; o nome antes dele (ex.: Valor de Entrada) serve só para a frase fazer sentido, não copie como rótulo. Se a programação desse dia já foi dita nesta conversa, não repita.',
    notas.length ? `Nota interna (NÃO diga ao cliente): ${notas.join(' | ')}` : null,
  ]
    .filter(Boolean)
    .join(' ')
}
