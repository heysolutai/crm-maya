import { Prisma, type AgendaRule } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import {
  CATEGORIAS_PADRAO,
  MAX_DIAS_CONSULTA,
  MAX_DIAS_CONSULTA_N8N,
  avisosDaRegra,
  dataValida,
  descreverQuando,
  diasEntre,
  excecoesDoDia,
  hojeNaCasa,
  lerDiaDaSemana,
  naoVale,
  problemasDaRegra,
  regraVencida,
  regrasEmConflito,
  resolverDia,
  respostaDaConsulta,
  comInstrucaoExtra,
  dataBR,
  rotuloDoDia,
  SEM_BASTIDORES,
  itemDoEventoReserveMaya,
  LINHA_EVENTO_RESERVE_MAYA,
  LINK_RESERVE_MAYA,
  somarDias,
  sugerirAssunto,
  type Categoria,
  type DiaDaAgenda,
  type DiaDoCalendario,
  type RegraAgenda,
  type TipoRegra,
} from './regras'
import { respostaDaConsultaN8n } from './texto-n8n'
import { datasFechadasNoReserveMaya, diasDoPeriodo, type EventoReserveMaya } from '@/lib/reserve-maya/calendario'

/**
 * Agenda da casa com banco: ler, consultar por data e alterar (em lote, com
 * previa, versao, historico e desfazer). Uma camada so, reutilizada pelo MCP do
 * Hermes (super-admin) e, depois, pelo MCP dos donos e pela tela: quem chama
 * decide a permissao; aqui tudo e filtrado pelo companyId recebido.
 */

/** Erro com frase pronta (validacao, conflito, versao): a rota devolve como esta. */
export class ErroAgenda extends Error {
  readonly status: 400 | 404 | 409

  constructor(message: string, status: 400 | 404 | 409 = 400) {
    super(message)
    this.name = 'ErroAgenda'
    this.status = status
  }
}

/** Quem alterou: o historico guarda (Hermes hoje; o dono pelo MCP dele depois). */
export type OrigemAlteracao = 'mcp' | 'dono' | 'tela'

const MAX_CATEGORIAS_PROPRIAS = 20
const versaoDe = (d: Date) => d.toISOString()
const json = (v: unknown) => v as Prisma.InputJsonValue
const paraBanco = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00.000Z`) : null)
const doBanco = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)

function daLinha(l: AgendaRule): RegraAgenda {
  return {
    id: l.id,
    categoria: l.category,
    tipo: l.kind as TipoRegra,
    inicio: doBanco(l.startDate),
    fim: doBanco(l.endDate),
    diasSemana: [...l.weekdays].sort((a, b) => a - b),
    textoCliente: l.clientText,
    notaInterna: l.internalNote,
    ativa: l.isActive,
    atualizadaEm: l.updatedAt.toISOString(),
  }
}

/** O que vai no historico (antes/depois) e na previa. */
export interface FotoRegra {
  categoria: string
  tipo: TipoRegra
  inicio: string | null
  fim: string | null
  diasSemana: number[]
  textoCliente: string
  notaInterna: string | null
  ativa: boolean
}

function foto(r: Omit<RegraAgenda, 'id' | 'atualizadaEm'>): FotoRegra {
  return {
    categoria: r.categoria,
    tipo: r.tipo,
    inicio: r.inicio,
    fim: r.fim,
    diasSemana: [...r.diasSemana].sort((a, b) => a - b),
    textoCliente: r.textoCliente,
    notaInterna: r.notaInterna,
    ativa: r.ativa,
  }
}

const mesmaFoto = (a: FotoRegra, b: FotoRegra) => JSON.stringify(foto(a)) === JSON.stringify(foto(b))

function dadosDaFoto(f: FotoRegra) {
  return {
    category: f.categoria,
    kind: f.tipo,
    startDate: paraBanco(f.inicio),
    endDate: paraBanco(f.fim),
    weekdays: f.diasSemana,
    clientText: f.textoCliente,
    internalNote: f.notaInterna,
    isActive: f.ativa,
  }
}

// ─── Leitura ────────────────────────────────────────────────────────────

/** Categorias da casa: as padrao e as proprias (na ordem: padrao, depois por nome). */
const CHAVES_PADRAO: string[] = CATEGORIAS_PADRAO.map((c) => c.chave)

/** Nome sem acento, minúsculo e sem espaços sobrando (para achar nome repetido). */
const nomeComparavel = (nome: string) =>
  nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Assuntos da casa (na tela: "Assunto"; no código: categoria). Os de fábrica
 * vêm primeiro e, desde a v1.104, podem ter o nome trocado pelo restaurante:
 * a troca fica numa linha de AgendaCategory com a chave de fábrica.
 */
export async function categoriasDaCasa(companyId: string): Promise<Categoria[]> {
  const proprias = await prisma.agendaCategory.findMany({ where: { companyId }, orderBy: { name: 'asc' } })
  const nomeTrocado = new Map(proprias.filter((c) => CHAVES_PADRAO.includes(c.key)).map((c) => [c.key, c.name]))
  return [
    ...CATEGORIAS_PADRAO.map((c) => ({ chave: c.chave, nome: nomeTrocado.get(c.chave) ?? c.nome, padrao: true })),
    ...proprias.filter((c) => !CHAVES_PADRAO.includes(c.key)).map((c) => ({ chave: c.key, nome: c.name, padrao: false })),
  ]
}

/** Já existe outro assunto com esse nome (sem contar o próprio `chave`)? */
async function nomeRepetido(companyId: string, nome: string, chave?: string): Promise<string | null> {
  const alvo = nomeComparavel(nome)
  const igual = (await categoriasDaCasa(companyId)).find((c) => c.chave !== chave && nomeComparavel(c.nome) === alvo)
  return igual ? igual.nome : null
}

async function regrasDaCasa(companyId: string, so: { ativas?: boolean } = {}): Promise<RegraAgenda[]> {
  const linhas = await prisma.agendaRule.findMany({
    where: { companyId, ...(so.ativas ? { isActive: true } : {}) },
    orderBy: { createdAt: 'asc' },
  })
  return linhas.map(daLinha)
}

/** O dia resolvido (para o bloco da confirmacao de reserva). */
export async function diaDaAgenda(companyId: string, iso: string): Promise<DiaDaAgenda> {
  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId, { ativas: true }), categoriasDaCasa(companyId)])
  return resolverDia(regras, iso, categorias)
}

/** Quem le a resposta de consultar_agenda: o n8n recebe o texto congelado da v1.77. */
export type FormatoDaConsulta = 'maestro' | 'n8n'

/**
 * consultar_agenda (IA e MCP): uma data (sem limite de distancia), ou um
 * periodo de ate 60 dias no Maestro (7 no n8n, como na v1.77). Nunca devolve
 * data passada (periodo que comeca no passado comeca hoje).
 *
 * v1.99 (so Maestro, com `restaurantId`): o dia fechado no calendario do
 * Reserve Maya vence a programacao do Chat (a IA diz que a casa estara
 * fechada). Calendario desligado ou fora do ar: a resposta de sempre.
 */
export async function consultarAgendaParaIA(
  companyId: string,
  args: { data?: unknown; data_inicio?: unknown; data_fim?: unknown; assunto?: unknown },
  agora: Date = new Date(),
  formato: FormatoDaConsulta = 'maestro',
  restaurantId?: string | null
): Promise<{
  ok: boolean
  result: string
  error?: string
  dias?: DiaDaAgenda[]
  /** v1.105 (auditoria do MCP): o que veio do Reserve Maya e entrou na resposta da IA. */
  reserveMaya?: { fechados: Record<string, string | null>; eventos: Record<string, EventoReserveMaya[]> }
}> {
  const hoje = hojeNaCasa(agora)
  const data = typeof args.data === 'string' ? args.data.trim() : ''
  const ini = typeof args.data_inicio === 'string' ? args.data_inicio.trim() : ''
  const fimBruto = typeof args.data_fim === 'string' ? args.data_fim.trim() : ''
  // v1.113 (só Maestro): sem data e com assunto ("tem open wine?") procura nos próximos dias.
  const assunto = formato === 'maestro' && typeof args.assunto === 'string' ? args.assunto.trim().slice(0, 120) : ''
  if (!data && !ini && !fimBruto && assunto) {
    const busca = await buscarAssuntoNaAgenda(companyId, assunto, agora, restaurantId)
    return { ok: true, result: respostaDaBuscaPorAssunto(assunto, busca) }
  }
  let inicio = data || ini || fimBruto
  let fim = data || fimBruto || ini
  if (!inicio) {
    return {
      ok: false,
      result:
        formato === 'maestro'
          ? 'Informe a data que o cliente disse (AAAA-MM-DD) ou, se ele perguntou se a casa tem algo sem dizer o dia, o assunto (ex.: "open wine").'
          : 'Informe a data que o cliente disse (AAAA-MM-DD). Se ele não disse, pergunte qual dia interessa.',
      error: 'sem data',
    }
  }
  if (!dataValida(inicio) || !dataValida(fim)) {
    return { ok: false, result: 'Data inválida. Use AAAA-MM-DD, convertendo pelo calendário o que o cliente disse.', error: 'data invalida' }
  }
  if (fim < inicio) [inicio, fim] = [fim, inicio]
  const maxDias = formato === 'n8n' ? MAX_DIAS_CONSULTA_N8N : MAX_DIAS_CONSULTA
  if (diasEntre(inicio, fim) + 1 > maxDias) {
    return {
      ok: false,
      result: `Período longo demais (no máximo ${maxDias} dias). Pergunte ao cliente qual data ou semana interessa.`,
      error: 'periodo longo',
    }
  }
  if (fim < hoje) {
    return { ok: false, result: 'Essa data já passou. Pergunte ao cliente qual data interessa.', error: 'data passada' }
  }
  if (inicio < hoje) inicio = hoje

  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId, { ativas: true }), categoriasDaCasa(companyId)])
  const dias: DiaDaAgenda[] = []
  for (let d = inicio; d <= fim; d = somarDias(d, 1)) dias.push(resolverDia(regras, d, categorias))
  if (formato === 'n8n') return { ok: true, result: respostaDaConsultaN8n(dias), dias }

  // Reserve Maya: dia fechado vence a programacao; evento especial de dia aberto
  // entra como item do dia (v1.102). Nunca derruba a consulta (sem resposta = como sempre).
  const fechados = new Map<string, string | null>()
  const eventos = new Map<string, EventoReserveMaya[]>()
  if (restaurantId) {
    try {
      for (const d of (await diasDoPeriodo(restaurantId, inicio, fim)).values()) {
        if (!d.aberto) fechados.set(d.data, d.motivo)
        else if (d.eventos?.length) eventos.set(d.data, d.eventos)
      }
    } catch (err) {
      console.warn('[agenda] calendario do Reserve Maya indisponivel:', (err as Error)?.message)
    }
  }
  const diasParaIA = eventos.size
    ? dias.map((d) => (eventos.has(d.data) ? { ...d, itens: [...d.itens, ...eventos.get(d.data)!.map(itemDoEventoReserveMaya)] } : d))
    : dias
  const resposta = respostaDaConsulta(diasParaIA, fechados)
  return {
    ok: true,
    result: eventos.size ? comInstrucaoExtra(resposta, LINHA_EVENTO_RESERVE_MAYA) : resposta,
    dias,
    reserveMaya: { fechados: Object.fromEntries(fechados), eventos: Object.fromEntries(eventos) },
  }
}

// ─── Busca por assunto, sem data (v1.113) ───────────────────────────────

/** Quantos dias para frente a busca por assunto olha ("tem open wine?"). */
export const DIAS_BUSCA_ASSUNTO = 30

/** Sem acento, minúsculo, só letras/números (para comparar "Open Wine" com "open wine"). */
function normalizarBusca(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Palavras que não dizem o assunto ("tem", "vocês", "de"...). */
const PALAVRAS_DE_LIGACAO = new Set(
  'tem voces voce vcs de da do das dos e o a os as um uma uns umas no na nos nas pra para por com que qual quais quando como hoje amanha casa ai ha algum alguma alguns algumas aqui esse essa isso esta este sobre ter vai vao sera'.split(
    ' '
  )
)

export function palavrasDaBusca(t: string): string[] {
  return [...new Set(normalizarBusca(t).split(' ').filter((p) => p.length >= 3 && !PALAVRAS_DE_LIGACAO.has(p)))]
}

/** O item bate com a busca? Metade das palavras (e ao menos uma com 4+ letras) aparece no assunto ou no texto. */
function bateComABusca(alvo: string, palavras: string[]): boolean {
  if (!palavras.length) return false
  const texto = ` ${normalizarBusca(alvo)} `
  const achadas = palavras.filter((p) => texto.includes(` ${p}`))
  return achadas.length * 2 >= palavras.length && achadas.some((p) => p.length >= 4)
}

export interface AchadoNaAgenda {
  assunto: string
  texto: string
  /** "toda quinta", "em 15/12/2026", "de 01/12/2026 a 31/12/2026" (a regra que vale). */
  quando: string
  /** Próximas datas em que vale, já com as mudanças de um dia e o "não vale" (no máximo 4). */
  proximas: string[]
  notaInterna: string | null
}

/**
 * Procura um assunto nos próximos DIAS_BUSCA_ASSUNTO dias, dia a dia, com as
 * regras resolvidas como a IA recebe (data > período > semanal, "não vale",
 * dias fechados no Reserve Maya fora). Agrupa por regra.
 */
export async function buscarAssuntoNaAgenda(
  companyId: string,
  assunto: string,
  agora: Date = new Date(),
  restaurantId?: string | null
): Promise<{ achados: AchadoNaAgenda[]; inicio: string; fim: string; fechados: Map<string, string | null> }> {
  const inicio = hojeNaCasa(agora)
  const fim = somarDias(inicio, DIAS_BUSCA_ASSUNTO - 1)
  const palavras = palavrasDaBusca(assunto)
  const fechados = new Map<string, string | null>()
  if (!palavras.length) return { achados: [], inicio, fim, fechados }

  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId, { ativas: true }), categoriasDaCasa(companyId)])
  if (restaurantId) {
    try {
      for (const d of (await diasDoPeriodo(restaurantId, inicio, fim)).values()) if (!d.aberto) fechados.set(d.data, d.motivo)
    } catch (err) {
      console.warn('[agenda] busca por assunto sem o calendario do Reserve Maya:', (err as Error)?.message)
    }
  }
  const porRegra = new Map<string, AchadoNaAgenda & { regraId: string }>()
  for (let d = inicio; d <= fim; d = somarDias(d, 1)) {
    if (fechados.has(d)) continue
    for (const item of resolverDia(regras, d, categorias).itens) {
      if (!bateComABusca(`${item.nomeCategoria} ${item.texto}`, palavras)) continue
      const atual = porRegra.get(item.regraId)
      if (atual) {
        if (atual.proximas.length < 4) atual.proximas.push(rotuloDoDia(d))
        continue
      }
      const regra = regras.find((r) => r.id === item.regraId)
      porRegra.set(item.regraId, {
        regraId: item.regraId,
        assunto: item.nomeCategoria,
        texto: item.texto,
        quando: regra ? descreverQuando(regra) : '',
        proximas: [rotuloDoDia(d)],
        notaInterna: item.notaInterna,
      })
    }
  }
  return { achados: [...porRegra.values()].map(({ regraId: _r, ...a }) => (void _r, a)), inicio, fim, fechados }
}

/** Resposta da busca por assunto para a IA (Maestro). */
export function respostaDaBuscaPorAssunto(
  assunto: string,
  r: { achados: AchadoNaAgenda[]; inicio: string; fim: string; fechados: Map<string, string | null> }
): string {
  const periodo = `próximos ${DIAS_BUSCA_ASSUNTO} dias (${rotuloDoDia(r.inicio)} a ${rotuloDoDia(r.fim)})`
  if (!r.achados.length) {
    return JSON.stringify({
      assunto,
      periodo,
      encontrado: [],
      instruction:
        'Nada sobre isso nos próximos dias. Isso não quer dizer que a casa não tem: use o que buscar_conhecimento trouxer; se nada trouxer, diga que vai confirmar com a equipe. ' +
        SEM_BASTIDORES,
    })
  }
  return JSON.stringify({
    assunto,
    periodo,
    encontrado: r.achados.map((a) => ({
      assunto: a.assunto,
      texto: a.texto,
      quando: a.quando,
      proximas_datas: a.proximas,
      ...(a.notaInterna ? { nota_interna: a.notaInterna } : {}),
    })),
    ...(r.fechados.size ? { dias_fechados: [...r.fechados].map(([data, motivo]) => ({ data, motivo })) } : {}),
    instruction:
      'O cliente perguntou se a casa tem isso, sem dizer o dia. Responda que sim, com o texto completo e fiel e quando acontece (use "quando" e as próximas datas, sem inventar outras). ' +
      'Se ele quiser um dia específico, consulte de novo com a data. Nunca diga ao cliente o que vier em nota_interna. ' +
      SEM_BASTIDORES,
  })
}

/**
 * Assuntos com alguma regra ativa que ainda vale (de hoje em diante): só os
 * nomes, para o roteiro da IA saber o que a casa tem na Agenda (v1.113).
 */
export async function assuntosDaAgenda(companyId: string, agora: Date = new Date()): Promise<string[]> {
  const hoje = hojeNaCasa(agora)
  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId, { ativas: true }), categoriasDaCasa(companyId)])
  const usadas = new Set(regras.filter((r) => !regraVencida(r, hoje) && !naoVale(r)).map((r) => r.categoria))
  return categorias.filter((c) => usadas.has(c.chave)).map((c) => c.nome)
}

/**
 * O mes inteiro resolvido, para o calendario da tela (sem o limite de periodo da
 * IA). Dias passados voltam vazios: a tela mostra apagados, sem conteudo.
 */
export async function mesDaAgenda(companyId: string, mes: string): Promise<{ hoje: string; mes: string; dias: DiaDoCalendario[] }> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new ErroAgenda('Mês inválido (use AAAA-MM).')
  const hoje = hojeNaCasa()
  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId, { ativas: true }), categoriasDaCasa(companyId)])
  const dias: DiaDoCalendario[] = []
  for (let d = `${mes}-01`; d.startsWith(mes); d = somarDias(d, 1)) {
    const dia = resolverDia(regras, d, categorias)
    // Mudancas "so neste dia" (v1.98): o painel do dia e a marca no calendario.
    dias.push(d < hoje ? { ...dia, itens: [], excecoes: [] } : { ...dia, excecoes: excecoesDoDia(regras, d) })
  }
  return { hoje, mes, dias }
}

/** A regra vale em algum dia de [de, ate]? (filtro da listagem) */
function cruzaPeriodo(r: RegraAgenda, de: string, ate: string): boolean {
  if (r.tipo === 'data') return !!r.inicio && de <= r.inicio && r.inicio <= ate
  return (r.inicio ?? '0000-01-01') <= ate && de <= (r.fim ?? '9999-12-31')
}

export async function listarAgenda(
  companyId: string,
  filtros: { categoria?: string; de?: string; ate?: string; incluirVencidas?: boolean } = {}
) {
  const hoje = hojeNaCasa()
  const [regras, categorias] = await Promise.all([regrasDaCasa(companyId), categoriasDaCasa(companyId)])
  const nome = new Map(categorias.map((c) => [c.chave, c.nome]))
  const de = filtros.de && dataValida(filtros.de) ? filtros.de : null
  const ate = filtros.ate && dataValida(filtros.ate) ? filtros.ate : de
  return {
    hoje,
    categorias,
    regras: regras
      .filter((r) => !filtros.categoria || r.categoria === filtros.categoria)
      .filter((r) => filtros.incluirVencidas || !regraVencida(r, hoje))
      .filter((r) => !de || !ate || cruzaPeriodo(r, de, ate))
      .map((r) => ({
        id: r.id,
        // A versao e o updatedAt (o mesmo que atualizadaEm): e o que editar/remover exige.
        versao: r.atualizadaEm,
        categoria: r.categoria,
        nomeCategoria: nome.get(r.categoria) ?? r.categoria,
        tipo: r.tipo,
        quando: descreverQuando(r),
        inicio: r.inicio,
        fim: r.fim,
        diasSemana: r.diasSemana,
        textoCliente: r.textoCliente,
        notaInterna: r.notaInterna,
        ativa: r.ativa,
        vencida: regraVencida(r, hoje),
      })),
  }
}

// ─── Alteracao das regras (em lote) ─────────────────────────────────────

const dataOpcional = z.string().trim().max(10).nullable().optional()
const camposDaRegra = {
  categoria: z.string().trim().min(1).max(60),
  tipo: z.enum(['data', 'periodo', 'semanal']),
  /** tipo data: o dia (o mesmo que `inicio`). */
  data: dataOpcional,
  inicio: dataOpcional,
  fim: dataOpcional,
  dias_semana: z.array(z.union([z.string().max(20), z.number().int()])).max(7).optional(),
  // Vazio so com nao_vale (conferido ao gravar): uma regra sem texto por engano continua recusada.
  texto_cliente: z.string().trim().max(500).default(''),
  nota_interna: z.string().trim().max(500).nullable().optional(),
  ativa: z.boolean().optional(),
  /**
   * "Nao vale neste dia" (v1.98, so tipo data): a regra fica sem texto e cala a
   * categoria nesse dia (a regra de sempre nao vale ali).
   */
  nao_vale: z.boolean().optional(),
}

export const operacaoAgendaSchema = z.discriminatedUnion('acao', [
  z.object({ acao: z.literal('criar'), ...camposDaRegra }),
  z.object({
    acao: z.literal('editar'),
    id: z.string().uuid(),
    versao: z.string().min(10).max(40),
    categoria: camposDaRegra.categoria.optional(),
    tipo: camposDaRegra.tipo.optional(),
    data: dataOpcional,
    inicio: dataOpcional,
    fim: dataOpcional,
    dias_semana: camposDaRegra.dias_semana,
    texto_cliente: z.string().trim().max(500).optional(),
    nota_interna: camposDaRegra.nota_interna,
    ativa: camposDaRegra.ativa,
    nao_vale: camposDaRegra.nao_vale,
  }),
  z.object({ acao: z.literal('remover'), id: z.string().uuid(), versao: z.string().min(10).max(40) }),
])

export const alterarAgendaSchema = z.object({
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  /**
   * Gravar mesmo com avisos (texto que parece horario/fechado/vaga/reserva,
   * atracao com valor, toda semana nos 7 dias). A previa sempre mostra os
   * avisos; a tela mostra enquanto o dono digita e manda true.
   */
  confirmar_avisos: z.boolean().default(false),
  /** Ate 50 de uma vez (migracao de tabela): todas ou nenhuma. */
  operacoes: z.array(operacaoAgendaSchema).min(1).max(50),
})
export type EntradaAgenda = z.infer<typeof alterarAgendaSchema>
type Operacao = z.infer<typeof operacaoAgendaSchema>

export interface PassoAgenda {
  acao: 'criar' | 'editar' | 'remover'
  /** null na previa de criar (o id nasce ao gravar). */
  id: string | null
  antes: FotoRegra | null
  depois: FotoRegra | null
  quando?: string
  /** Avisos desta regra (nao bloqueiam a previa; gravar exige confirmar_avisos). */
  avisos?: string[]
  /** Id da ConfigChange (so aplicada): e o que desfazer_alteracao recebe. */
  alteracaoId?: string
  versao?: string
}

export interface ResultadoAgenda {
  simulado: boolean
  passos: PassoAgenda[]
}

/** Dias da semana do pedido -> 0..6 (problema se algum nao for reconhecido). */
function lerDias(lista: (string | number)[] | undefined, problemas: string[], rotulo: string): number[] | undefined {
  if (!lista) return undefined
  const dias: number[] = []
  for (const v of lista) {
    const d = lerDiaDaSemana(v)
    if (d === null) problemas.push(`${rotulo}: dia da semana "${v}" não reconhecido (use domingo, segunda... sábado)`)
    else dias.push(d)
  }
  return dias
}

/** Pedido de criar/editar -> regra completa (editar parte da atual). */
function montarRegra(op: Exclude<Operacao, { acao: 'remover' }>, atual: FotoRegra | null, problemas: string[], rotulo: string): FotoRegra {
  const tipo = (op.tipo ?? atual?.tipo ?? 'data') as TipoRegra
  const mudouTipo = !!atual && !!op.tipo && op.tipo !== atual.tipo
  const base = mudouTipo ? null : atual
  const dataDoPedido = op.data ?? op.inicio
  const inicio = dataDoPedido !== undefined ? dataDoPedido || null : (base?.inicio ?? null)
  const fim = tipo === 'data' ? null : op.fim !== undefined ? op.fim || null : (base?.fim ?? null)
  const dias = tipo === 'semanal' ? (lerDias(op.dias_semana, problemas, rotulo) ?? base?.diasSemana ?? []) : []
  return {
    categoria: op.categoria ?? atual?.categoria ?? '',
    tipo,
    inicio,
    fim,
    diasSemana: [...dias].sort((a, b) => a - b),
    textoCliente: op.nao_vale && tipo === 'data' ? '' : op.texto_cliente ?? atual?.textoCliente ?? '',
    notaInterna: op.nota_interna !== undefined ? op.nota_interna || null : (atual?.notaInterna ?? null),
    ativa: op.ativa ?? atual?.ativa ?? true,
  }
}

/**
 * v1.101: a alteração põe programação numa data específica? Devolve a data a
 * conferir no Reserve Maya (dia fechado lá não recebe programação aqui), ou
 * null. Só conta regra de data, ativa e com texto, e só quando algo que pesa
 * mudou (criar, outra data, outro texto, reativar): desativar ou mexer só na
 * nota interna de uma regra antiga continua livre.
 */
export function dataDeProgramacaoNova(acao: string, antes: FotoRegra | null, depois: FotoRegra | null): string | null {
  if (!depois || depois.tipo !== 'data' || !depois.inicio || !depois.ativa || !depois.textoCliente.trim()) return null
  if (acao === 'criar' || !antes || antes.tipo !== 'data') return depois.inicio
  const mudou = antes.inicio !== depois.inicio || antes.textoCliente.trim() !== depois.textoCliente.trim() || !antes.ativa
  return mudou ? depois.inicio : null
}

/**
 * v1.105: a mesma trava da tela para um lote (MCP): as operações que põem
 * programação numa data fechada no Reserve Maya. Devolve a frase da recusa, ou
 * null (nenhuma fechada; Reserve Maya desligado ou fora do ar também é null).
 */
export async function recusaPorDiaFechado(companyId: string, passos: PassoAgenda[]): Promise<string | null> {
  const conferir = passos
    .map((p, i) => ({ i, data: dataDeProgramacaoNova(p.acao, p.antes, p.depois) }))
    .filter((c): c is { i: number; data: string } => !!c.data)
  if (!conferir.length) return null
  const fechadas = await datasFechadasNoReserveMaya(companyId, conferir.map((c) => c.data))
  const recusadas = conferir
    .filter((c) => fechadas.has(c.data))
    .map((c) => {
      const motivo = fechadas.get(c.data)
      return `operação ${c.i + 1}: ${dataBR(c.data)} está fechado no Reserve Maya${motivo ? ` (${motivo})` : ''}`
    })
  if (!recusadas.length) return null
  return (
    `Nada foi gravado. ${recusadas.join(' | ')}. Dia fechado no Reserve Maya fica só para consulta na Agenda: ` +
    `para cadastrar programação, o dia precisa ser aberto lá primeiro (${LINK_RESERVE_MAYA}). As outras operações podem ir sem essas.`
  )
}

/** "Valor de Entrada, toda sexta: R$ 30" (para citar a regra que conflita). */
function citarRegra(r: RegraAgenda, categorias: Categoria[]): string {
  const nome = categorias.find((c) => c.chave === r.categoria)?.nome ?? r.categoria
  const id = r.id.startsWith('nova-') ? `nova regra do pedido (${r.id.slice(5)})` : `id ${r.id}`
  return `"${nome}, ${descreverQuando(r)}: ${r.textoCliente}" (${id})`
}

/**
 * v1.105: o choque de assunto já diz a saída (a mesma da tela na v1.104):
 * outro assunto -> um assunto próprio (nome sugerido pelo começo do texto);
 * o mesmo assunto -> editar a regra que já existe.
 */
function fraseDoChoque(existente: RegraAgenda, nova: FotoRegra, categorias: Categoria[], origem: OrigemAlteracao): string {
  const base = `já existe ${citarRegra(existente, categorias)} no mesmo assunto e no mesmo tipo de data (cada assunto tem uma resposta por dia).`
  if (origem === 'tela') return `${base} Se for outro assunto, salve num assunto próprio; se for o mesmo, edite a regra existente.`
  const sugestao = sugerirAssunto(nova.textoCliente)
  const livre = sugestao.length >= 2 && !categorias.some((c) => nomeComparavel(c.nome) === nomeComparavel(sugestao))
  return (
    `${base} Se for OUTRO assunto, crie um assunto próprio com alterar_categoria_agenda (acao criar` +
    `${livre ? `, sugestão de nome: "${sugestao}"` : ''}) e salve a regra nele; se for o MESMO assunto, edite ou desative a regra existente.`
  )
}

/**
 * Cria, edita ou remove regras. Todas as operacoes sao conferidas juntas
 * (inclusive conflito entre elas) e gravadas juntas: ou todas, ou nenhuma.
 * `simular` (padrao) so devolve a previa.
 */
export async function alterarAgenda(companyId: string, e: EntradaAgenda, origem: OrigemAlteracao = 'mcp'): Promise<ResultadoAgenda> {
  const [categorias, linhas] = await Promise.all([categoriasDaCasa(companyId), prisma.agendaRule.findMany({ where: { companyId } })])
  const porId = new Map(linhas.map((l) => [l.id, l]))
  let estado: RegraAgenda[] = linhas.map(daLinha)
  const tocadas = new Set<string>()
  const problemas: string[] = []
  const passos: (PassoAgenda & { linha?: AgendaRule })[] = []

  e.operacoes.forEach((op, i) => {
    const rotulo = `operação ${i + 1}`
    if (op.acao !== 'criar') {
      const linha = porId.get(op.id)
      if (!linha) return void problemas.push(`${rotulo}: regra ${op.id} não encontrada neste restaurante (use listar_agenda)`)
      if (versaoDe(linha.updatedAt) !== op.versao) {
        return void problemas.push(`${rotulo}: a regra ${op.id} mudou depois da sua leitura; leia de novo (listar_agenda)`)
      }
      if (tocadas.has(op.id)) return void problemas.push(`${rotulo}: a regra ${op.id} aparece mais de uma vez no pedido`)
      tocadas.add(op.id)
      if (op.acao === 'remover') {
        estado = estado.filter((r) => r.id !== op.id)
        passos.push({ acao: 'remover', id: op.id, antes: foto(daLinha(linha)), depois: null, quando: descreverQuando(daLinha(linha)), linha })
        return
      }
    }

    const linha = op.acao === 'editar' ? porId.get(op.id)! : null
    const antes = linha ? foto(daLinha(linha)) : null
    const depois = montarRegra(op, antes, problemas, rotulo)
    for (const p of problemasDaRegra(depois, categorias)) problemas.push(`${rotulo}: ${p}`)
    // Data sem texto so quando pedido (nao_vale) ou quando ja era "nao vale" e o texto nao veio.
    const pediuNaoVale = op.nao_vale === true || (op.nao_vale === undefined && op.texto_cliente === undefined && !!antes && naoVale(antes))
    if (depois.tipo === 'data' && !depois.textoCliente.trim() && !pediuNaoVale) problemas.push(`${rotulo}: informe o texto para o cliente`)
    if (op.nao_vale && depois.tipo !== 'data') problemas.push(`${rotulo}: "não vale neste dia" é só para data específica (tipo data)`)
    if (antes && mesmaFoto(antes, depois)) problemas.push(`${rotulo}: os valores são iguais aos atuais (nada a alterar)`)
    const id = linha?.id ?? `nova-${i + 1}`
    for (const c of regrasEmConflito({ ...depois, id }, estado)) problemas.push(`${rotulo}: ${fraseDoChoque(c, depois, categorias, origem)}`)
    estado = [...estado.filter((r) => r.id !== id), { ...depois, id, atualizadaEm: new Date().toISOString() }]
    // Na edicao, so quando o conteudo muda (ligar/desligar ou mexer na nota interna nao avisa de novo).
    const conteudo = (f: FotoRegra) => JSON.stringify([f.categoria, f.tipo, f.inicio, f.fim, f.diasSemana, f.textoCliente])
    const avisos = antes && conteudo(antes) === conteudo(depois) ? [] : avisosDaRegra(depois)
    passos.push({
      acao: op.acao,
      id: linha?.id ?? null,
      antes,
      depois,
      quando: descreverQuando(depois),
      ...(avisos.length ? { avisos } : {}),
      ...(linha ? { linha } : {}),
    })
  })

  if (problemas.length) throw new ErroAgenda(`Nada foi gravado. ${problemas.join(' | ')}`)
  const comAviso = passos.flatMap((p, i) => (p.avisos ?? []).map((a) => `operação ${i + 1}: ${a}`))
  if (!e.simular && comAviso.length && !e.confirmar_avisos) {
    throw new ErroAgenda(
      `Nada foi gravado. Avisos: ${comAviso.join(' | ')} Mostre os avisos ao responsável; se estiver certo assim, repita com confirmar_avisos=true.`
    )
  }
  const limpar = (p: PassoAgenda & { linha?: AgendaRule }): PassoAgenda => {
    const { linha: _linha, ...resto } = p
    void _linha
    return resto
  }
  if (e.simular) return { simulado: true, passos: passos.map(limpar) }

  const gravados = await prisma.$transaction(async (tx) => {
    const saida: PassoAgenda[] = []
    for (const p of passos) {
      if (p.acao === 'criar') {
        const nova = await tx.agendaRule.create({ data: { companyId, ...dadosDaFoto(p.depois!) } })
        const mudanca = await tx.configChange.create({
          data: { companyId, entity: 'agenda', entityId: nova.id, action: 'criar', after: json(p.depois), reason: e.motivo, origin: origem },
        })
        saida.push({ ...limpar(p), id: nova.id, alteracaoId: mudanca.id, versao: versaoDe(nova.updatedAt) })
        continue
      }
      const linha = p.linha!
      if (p.acao === 'remover') {
        const n = await tx.agendaRule.deleteMany({ where: { id: linha.id, companyId, updatedAt: linha.updatedAt } })
        if (n.count === 0) throw new ErroAgenda('Uma regra mudou enquanto a alteração era gravada. Nada foi gravado; leia de novo.', 409)
        const mudanca = await tx.configChange.create({
          data: { companyId, entity: 'agenda', entityId: linha.id, action: 'apagar', before: json(p.antes), reason: e.motivo, origin: origem },
        })
        saida.push({ ...limpar(p), alteracaoId: mudanca.id })
        continue
      }
      const n = await tx.agendaRule.updateMany({ where: { id: linha.id, companyId, updatedAt: linha.updatedAt }, data: dadosDaFoto(p.depois!) })
      if (n.count === 0) throw new ErroAgenda('Uma regra mudou enquanto a alteração era gravada. Nada foi gravado; leia de novo.', 409)
      const atual = await tx.agendaRule.findFirstOrThrow({ where: { id: linha.id, companyId } })
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'agenda', entityId: linha.id, action: 'editar', before: json(p.antes), after: json(p.depois), reason: e.motivo, origin: origem },
      })
      saida.push({ ...limpar(p), alteracaoId: mudanca.id, versao: versaoDe(atual.updatedAt) })
    }
    return saida
  })
  return { simulado: false, passos: gravados }
}

// ─── Categorias proprias ────────────────────────────────────────────────

export const alteracaoCategoriaSchema = z.discriminatedUnion('acao', [
  z.object({ acao: z.literal('criar'), nome: z.string().trim().min(2).max(40) }),
  z.object({ acao: z.literal('renomear'), chave: z.string().trim().min(1).max(60), nome: z.string().trim().min(2).max(40) }),
  z.object({ acao: z.literal('apagar'), chave: z.string().trim().min(1).max(60) }),
])

export const alterarCategoriaSchema = z.object({
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  alteracao: alteracaoCategoriaSchema,
})
export type EntradaCategoria = z.infer<typeof alterarCategoriaSchema>

export interface ResultadoCategoria {
  simulado: boolean
  acao: 'criar' | 'renomear' | 'apagar'
  chave: string
  antes: { nome: string } | null
  depois: { nome: string } | null
  alteracaoId?: string
}

/** "Couvert artístico" -> "couvert_artistico" */
function chaveDoNome(nome: string): string {
  return (
    nome
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 50) || 'categoria'
  )
}

export async function alterarCategoria(companyId: string, e: EntradaCategoria, origem: OrigemAlteracao = 'mcp'): Promise<ResultadoCategoria> {
  const a = e.alteracao
  // Pela chave ou pelo nome que aparece ("Valor de Entrada" e a padrao "entrada").
  const padraoDe = (chave: string) => CATEGORIAS_PADRAO.find((c) => c.chave === chave || chaveDoNome(c.nome) === chave)

  if (a.acao === 'criar') {
    const chave = chaveDoNome(a.nome)
    const padrao = padraoDe(chave)
    if (padrao) throw new ErroAgenda(`"${a.nome}" é o nome de um assunto de fábrica. Escolha outro nome (ou renomeie o de fábrica).`, 409)
    const repetido = await nomeRepetido(companyId, a.nome)
    if (repetido) throw new ErroAgenda(`Já existe o assunto "${repetido}".`, 409)
    const [existe, total] = await Promise.all([
      prisma.agendaCategory.findFirst({ where: { companyId, key: chave } }),
      // Nome trocado de assunto de fábrica não conta no limite.
      prisma.agendaCategory.count({ where: { companyId, key: { notIn: CHAVES_PADRAO } } }),
    ])
    if (existe) throw new ErroAgenda(`Já existe o assunto "${existe.name}".`, 409)
    if (total >= MAX_CATEGORIAS_PROPRIAS) throw new ErroAgenda(`No máximo ${MAX_CATEGORIAS_PROPRIAS} categorias próprias.`)
    if (e.simular) return { simulado: true, acao: 'criar', chave, antes: null, depois: { nome: a.nome } }
    const mudanca = await prisma.$transaction(async (tx) => {
      const c = await tx.agendaCategory.create({ data: { companyId, key: chave, name: a.nome } })
      return tx.configChange.create({
        data: { companyId, entity: 'agenda_categoria', entityId: c.id, action: 'criar', after: json({ chave, nome: a.nome }), reason: e.motivo, origin: origem },
      })
    })
    return { simulado: false, acao: 'criar', chave, antes: null, depois: { nome: a.nome }, alteracaoId: mudanca.id }
  }

  // v1.104: assunto de fábrica pode trocar de nome (a chave fica); apagar, não.
  const deFabrica = CATEGORIAS_PADRAO.find((c) => c.chave === a.chave)
  if (deFabrica) {
    if (a.acao === 'apagar') throw new ErroAgenda('Os assuntos de fábrica não podem ser apagados. Se quiser, troque o nome.', 409)
    const linha = await prisma.agendaCategory.findFirst({ where: { companyId, key: a.chave } })
    const nomeAtual = linha?.name ?? deFabrica.nome
    if (nomeAtual === a.nome) throw new ErroAgenda('O nome é igual ao atual. Nada foi alterado.')
    const repetido = await nomeRepetido(companyId, a.nome, a.chave)
    if (repetido) throw new ErroAgenda(`Já existe o assunto "${repetido}".`, 409)
    if (e.simular) return { simulado: true, acao: 'renomear', chave: a.chave, antes: { nome: nomeAtual }, depois: { nome: a.nome } }
    const mudanca = await prisma.$transaction(async (tx) => {
      const c = linha
        ? await tx.agendaCategory.update({ where: { id: linha.id }, data: { name: a.nome } })
        : await tx.agendaCategory.create({ data: { companyId, key: a.chave, name: a.nome } })
      return tx.configChange.create({
        data: {
          companyId,
          entity: 'agenda_categoria',
          entityId: c.id,
          action: 'editar',
          before: json({ chave: a.chave, nome: nomeAtual }),
          after: json({ chave: a.chave, nome: a.nome }),
          reason: e.motivo,
          origin: origem,
        },
      })
    })
    return { simulado: false, acao: 'renomear', chave: a.chave, antes: { nome: nomeAtual }, depois: { nome: a.nome }, alteracaoId: mudanca.id }
  }
  const atual = await prisma.agendaCategory.findFirst({ where: { companyId, key: a.chave } })
  if (!atual) throw new ErroAgenda(`Categoria "${a.chave}" não encontrada neste restaurante.`, 404)

  if (a.acao === 'renomear') {
    if (atual.name === a.nome) throw new ErroAgenda('O nome é igual ao atual. Nada foi alterado.')
    const repetido = await nomeRepetido(companyId, a.nome, a.chave)
    if (repetido) throw new ErroAgenda(`Já existe o assunto "${repetido}".`, 409)
    if (e.simular) return { simulado: true, acao: 'renomear', chave: a.chave, antes: { nome: atual.name }, depois: { nome: a.nome } }
    const mudanca = await prisma.$transaction(async (tx) => {
      const n = await tx.agendaCategory.updateMany({ where: { id: atual.id, companyId, name: atual.name }, data: { name: a.nome } })
      if (n.count === 0) throw new ErroAgenda('A categoria mudou enquanto a alteração era gravada. Leia de novo.', 409)
      return tx.configChange.create({
        data: {
          companyId,
          entity: 'agenda_categoria',
          entityId: atual.id,
          action: 'editar',
          before: json({ chave: a.chave, nome: atual.name }),
          after: json({ chave: a.chave, nome: a.nome }),
          reason: e.motivo,
          origin: origem,
        },
      })
    })
    return { simulado: false, acao: 'renomear', chave: a.chave, antes: { nome: atual.name }, depois: { nome: a.nome }, alteracaoId: mudanca.id }
  }

  const emUso = await prisma.agendaRule.count({ where: { companyId, category: a.chave } })
  if (emUso) throw new ErroAgenda(`A categoria "${atual.name}" tem ${emUso} regra(s). Remova ou mude a categoria delas antes.`, 409)
  if (e.simular) return { simulado: true, acao: 'apagar', chave: a.chave, antes: { nome: atual.name }, depois: null }
  const mudanca = await prisma.$transaction(async (tx) => {
    await tx.agendaCategory.deleteMany({ where: { id: atual.id, companyId } })
    return tx.configChange.create({
      data: { companyId, entity: 'agenda_categoria', entityId: atual.id, action: 'apagar', before: json({ chave: a.chave, nome: atual.name }), reason: e.motivo, origin: origem },
    })
  })
  return { simulado: false, acao: 'apagar', chave: a.chave, antes: { nome: atual.name }, depois: null, alteracaoId: mudanca.id }
}

// ─── Desfazer (chamado por desfazerAlteracao, em mcp-crm/configuracao) ──

const MUDOU_DEPOIS =
  'O registro mudou depois desta alteração. Desfazer agora apagaria essa mudança: confira o estado atual (listar_agenda) e altere direto.'

export interface ResultadoDesfazerAgenda {
  simulado: boolean
  entidade: 'agenda' | 'agenda_categoria'
  acao: 'desfazer'
  id: string | null
  antes: Record<string, unknown> | null
  depois: Record<string, unknown> | null
  alteracaoId?: string
  versao?: string
}

function comoFoto(v: Prisma.JsonValue | null): FotoRegra | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  return {
    categoria: String(o.categoria ?? ''),
    tipo: (o.tipo as TipoRegra) ?? 'data',
    inicio: typeof o.inicio === 'string' ? o.inicio : null,
    fim: typeof o.fim === 'string' ? o.fim : null,
    diasSemana: Array.isArray(o.diasSemana) ? (o.diasSemana as number[]) : [],
    textoCliente: String(o.textoCliente ?? ''),
    notaInterna: typeof o.notaInterna === 'string' ? o.notaInterna : null,
    ativa: o.ativa !== false,
  }
}

/** Volta uma alteracao da agenda (regra ou categoria), so se nada mudou depois dela. */
export async function desfazerDaAgenda(
  companyId: string,
  c: { id: string; entity: string; entityId: string | null; action: string; before: Prisma.JsonValue | null; after: Prisma.JsonValue | null },
  e: { motivo: string; simular: boolean }
): Promise<ResultadoDesfazerAgenda> {
  const marcar = async (tx: Prisma.TransactionClient, novaId: string) => {
    await tx.configChange.updateMany({ where: { id: c.id, companyId, undoneAt: null }, data: { undoneAt: new Date(), undoneById: novaId } })
  }

  if (c.entity === 'agenda_categoria') {
    const antes = c.before as { chave?: string; nome?: string } | null
    const depois = c.after as { chave?: string; nome?: string } | null
    if (c.action === 'apagar') {
      if (!antes?.chave || !antes.nome) throw new ErroAgenda('Sem o conteúdo anterior para recriar.', 409)
      if (await prisma.agendaCategory.findFirst({ where: { companyId, key: antes.chave } })) {
        throw new ErroAgenda('Já existe uma categoria com essa chave. Nada a desfazer.', 409)
      }
      if (e.simular) return { simulado: true, entidade: 'agenda_categoria', acao: 'desfazer', id: null, antes: null, depois: antes }
      const nova = await prisma.$transaction(async (tx) => {
        const cat = await tx.agendaCategory.create({ data: { companyId, key: antes.chave!, name: antes.nome! } })
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'agenda_categoria', entityId: cat.id, action: 'desfazer', after: json(antes), reason: e.motivo },
        })
        await marcar(tx, nova.id)
        return nova
      })
      return { simulado: false, entidade: 'agenda_categoria', acao: 'desfazer', id: null, antes: null, depois: antes, alteracaoId: nova.id }
    }
    const atual = c.entityId ? await prisma.agendaCategory.findFirst({ where: { id: c.entityId, companyId } }) : null
    if (!atual || atual.name !== depois?.nome) throw new ErroAgenda(MUDOU_DEPOIS, 409)
    if (c.action === 'criar') {
      if (await prisma.agendaRule.count({ where: { companyId, category: atual.key } })) {
        throw new ErroAgenda('A categoria já tem regras. Remova ou mude a categoria delas antes.', 409)
      }
      if (e.simular) return { simulado: true, entidade: 'agenda_categoria', acao: 'desfazer', id: atual.id, antes: { chave: atual.key, nome: atual.name }, depois: null }
      const nova = await prisma.$transaction(async (tx) => {
        await tx.agendaCategory.deleteMany({ where: { id: atual.id, companyId } })
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'agenda_categoria', entityId: atual.id, action: 'desfazer', before: json({ chave: atual.key, nome: atual.name }), reason: e.motivo },
        })
        await marcar(tx, nova.id)
        return nova
      })
      return { simulado: false, entidade: 'agenda_categoria', acao: 'desfazer', id: atual.id, antes: { chave: atual.key, nome: atual.name }, depois: null, alteracaoId: nova.id }
    }
    if (!antes?.nome) throw new ErroAgenda('Sem o nome anterior para voltar.', 409)
    if (e.simular) return { simulado: true, entidade: 'agenda_categoria', acao: 'desfazer', id: atual.id, antes: { nome: atual.name }, depois: { nome: antes.nome } }
    const nova = await prisma.$transaction(async (tx) => {
      await tx.agendaCategory.updateMany({ where: { id: atual.id, companyId }, data: { name: antes.nome! } })
      const nova = await tx.configChange.create({
        data: { companyId, entity: 'agenda_categoria', entityId: atual.id, action: 'desfazer', before: json({ chave: atual.key, nome: atual.name }), after: json(antes), reason: e.motivo },
      })
      await marcar(tx, nova.id)
      return nova
    })
    return { simulado: false, entidade: 'agenda_categoria', acao: 'desfazer', id: atual.id, antes: { nome: atual.name }, depois: { nome: antes.nome }, alteracaoId: nova.id }
  }

  // Regra.
  const antes = comoFoto(c.before)
  const depois = comoFoto(c.after)
  const [categorias, todas] = await Promise.all([categoriasDaCasa(companyId), regrasDaCasa(companyId)])
  const semConflito = (f: FotoRegra, id?: string) => {
    const conflito = regrasEmConflito({ ...f, id }, todas)[0]
    if (conflito) throw new ErroAgenda(`Desfazer criaria conflito com ${citarRegra(conflito, categorias)}. Edite ou desative essa antes.`, 409)
  }

  if (c.action === 'apagar') {
    if (!antes) throw new ErroAgenda('Sem o conteúdo anterior para recriar.', 409)
    semConflito(antes)
    if (e.simular) return { simulado: true, entidade: 'agenda', acao: 'desfazer', id: null, antes: null, depois: { ...antes } }
    const { regra, nova } = await prisma.$transaction(async (tx) => {
      const regra = await tx.agendaRule.create({ data: { companyId, ...dadosDaFoto(antes) } })
      const nova = await tx.configChange.create({
        data: { companyId, entity: 'agenda', entityId: regra.id, action: 'desfazer', after: json(antes), reason: e.motivo },
      })
      await marcar(tx, nova.id)
      return { regra, nova }
    })
    return { simulado: false, entidade: 'agenda', acao: 'desfazer', id: regra.id, antes: null, depois: { ...antes }, alteracaoId: nova.id, versao: versaoDe(regra.updatedAt) }
  }

  const linha = c.entityId ? await prisma.agendaRule.findFirst({ where: { id: c.entityId, companyId } }) : null
  if (!linha) throw new ErroAgenda('A regra já não existe (foi removida depois). Nada a desfazer.', 409)
  const agora = foto(daLinha(linha))
  if (!depois || !mesmaFoto(agora, depois)) throw new ErroAgenda(MUDOU_DEPOIS, 409)

  if (c.action === 'criar') {
    if (e.simular) return { simulado: true, entidade: 'agenda', acao: 'desfazer', id: linha.id, antes: { ...agora }, depois: null }
    const nova = await prisma.$transaction(async (tx) => {
      const n = await tx.agendaRule.deleteMany({ where: { id: linha.id, companyId, updatedAt: linha.updatedAt } })
      if (n.count === 0) throw new ErroAgenda(MUDOU_DEPOIS, 409)
      const nova = await tx.configChange.create({
        data: { companyId, entity: 'agenda', entityId: linha.id, action: 'desfazer', before: json(agora), reason: e.motivo },
      })
      await marcar(tx, nova.id)
      return nova
    })
    return { simulado: false, entidade: 'agenda', acao: 'desfazer', id: linha.id, antes: { ...agora }, depois: null, alteracaoId: nova.id }
  }

  if (!antes) throw new ErroAgenda('Sem o conteúdo anterior para voltar.', 409)
  semConflito(antes, linha.id)
  if (e.simular) return { simulado: true, entidade: 'agenda', acao: 'desfazer', id: linha.id, antes: { ...agora }, depois: { ...antes } }
  const { atual, nova } = await prisma.$transaction(async (tx) => {
    const n = await tx.agendaRule.updateMany({ where: { id: linha.id, companyId, updatedAt: linha.updatedAt }, data: dadosDaFoto(antes) })
    if (n.count === 0) throw new ErroAgenda(MUDOU_DEPOIS, 409)
    const atual = await tx.agendaRule.findFirstOrThrow({ where: { id: linha.id, companyId } })
    const nova = await tx.configChange.create({
      data: { companyId, entity: 'agenda', entityId: linha.id, action: 'desfazer', before: json(agora), after: json(antes), reason: e.motivo },
    })
    await marcar(tx, nova.id)
    return { atual, nova }
  })
  return { simulado: false, entidade: 'agenda', acao: 'desfazer', id: linha.id, antes: { ...agora }, depois: { ...antes }, alteracaoId: nova.id, versao: versaoDe(atual.updatedAt) }
}
