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
/** Periodo maximo de uma consulta (dias, contando o primeiro e o ultimo). */
export const MAX_DIAS_CONSULTA = 7

export const CATEGORIAS_PADRAO = [
  { chave: 'entrada', nome: 'Entrada' },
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
 * O que vale no dia: por categoria, a regra de maior prioridade (data >
 * periodo > semanal); empate (so em dado antigo, a gravacao recusa) fica com a
 * alterada por ultimo. Categorias na ordem de `categorias`.
 */
export function resolverDia(regras: RegraAgenda[], iso: string, categorias: Categoria[]): DiaDaAgenda {
  const vencedora = new Map<string, RegraAgenda>()
  for (const r of regras) {
    if (!valeNoDia(r, iso)) continue
    const atual = vencedora.get(r.categoria)
    const ganha =
      !atual ||
      PRIORIDADE[r.tipo] > PRIORIDADE[atual.tipo] ||
      (PRIORIDADE[r.tipo] === PRIORIDADE[atual.tipo] && r.atualizadaEm > atual.atualizadaEm)
    if (ganha) vencedora.set(r.categoria, r)
  }
  const ordem = new Map(categorias.map((c, i) => [c.chave, i]))
  const nome = new Map(categorias.map((c) => [c.chave, c.nome]))
  const itens = [...vencedora.values()]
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
  if (!r.textoCliente.trim()) p.push('informe o texto para o cliente')
  if (r.textoCliente.length > 500) p.push('texto para o cliente: no máximo 500 caracteres')
  if ((r.notaInterna ?? '').length > 500) p.push('nota interna: no máximo 500 caracteres')
  return p
}

// ─── Texto para a IA ────────────────────────────────────────────────────

const primeiraMaiuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "Entrada: R$ 30 por pessoa; Atração / DJ: DJ Fulano" (observacao vai sem o rotulo). */
export function frasesDoDia(dia: DiaDaAgenda): string {
  return dia.itens.map((i) => (i.categoria === 'observacao' ? i.texto : `${i.nomeCategoria}: ${i.texto}`)).join('; ')
}

function notasDoDia(dia: DiaDaAgenda): string[] {
  return dia.itens.map((i) => i.notaInterna?.trim()).filter((n): n is string => !!n)
}

/**
 * Dia sem regra: nao inventar atracao nem valor, MAS os precos fixos da casa
 * (campo Precos, base de conhecimento) continuam valendo. Sem isso, a agenda
 * ligada e ainda vazia faria a IA deixar de informar a entrada de sempre.
 */
const SEM_PROGRAMACAO =
  'Não invente atração nem valor. Para preços fixos da casa, use os dados do restaurante ou a base de conhecimento.'

/**
 * Resposta de consultar_agenda: os dias resolvidos e a instrucao pronta. A nota
 * interna vai num campo separado, marcado para nao dizer ao cliente.
 */
export function respostaDaConsulta(dias: DiaDaAgenda[]): string {
  const comAlgo = dias.filter((d) => d.itens.length)
  const instrucao = comAlgo.length
    ? [
        ...dias.map((d) =>
          d.itens.length ? `${primeiraMaiuscula(d.rotulo)}: ${frasesDoDia(d)}.` : `${primeiraMaiuscula(d.rotulo)}: sem programação especial cadastrada.`
        ),
        'Informe ao cliente exatamente assim.',
        comAlgo.length < dias.length ? `Nos dias sem programação: ${SEM_PROGRAMACAO.charAt(0).toLowerCase()}${SEM_PROGRAMACAO.slice(1)}` : null,
        'Nunca diga ao cliente o que vier em nota interna.',
      ]
        .filter(Boolean)
        .join(' ')
    : `Sem programação especial cadastrada para ${dias.length === 1 ? 'esta data' : 'estas datas'}. ${SEM_PROGRAMACAO}`
  return JSON.stringify({
    dias: dias.map((d) => ({
      date: d.data,
      date_label: d.rotulo,
      programacao: d.itens.map((i) => ({ categoria: i.nomeCategoria, texto: i.texto })),
      ...(notasDoDia(d).length ? { nota_interna_NAO_DIZER_AO_CLIENTE: notasDoDia(d) } : {}),
    })),
    instruction: instrucao,
  })
}

/**
 * Bloco colado no fim da confirmacao de reserva: a programacao do dia, para a
 * IA contar uma unica vez sem precisar de outra busca. null = nada no dia.
 */
export function blocoDaReserva(dia: DiaDaAgenda): string | null {
  if (!dia.itens.length) return null
  const notas = notasDoDia(dia)
  return [
    `\n\nProgramação de ${dia.rotulo} (Agenda da casa): ${frasesDoDia(dia)}.`,
    'Depois de enviar a confirmação acima, conte isso ao cliente uma única vez, numa frase curta. Se a programação desse dia já foi dita nesta conversa, não repita.',
    notas.length ? `Nota interna (NÃO diga ao cliente): ${notas.join(' | ')}` : null,
  ]
    .filter(Boolean)
    .join(' ')
}
