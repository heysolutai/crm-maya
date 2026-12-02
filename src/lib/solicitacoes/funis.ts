/**
 * Funis das Solicitacoes e suas etapas. Arquivo puro (sem banco): a tela e o
 * servidor usam o mesmo. As chaves ficam gravadas em handoff_requests.stage,
 * entao nao mude uma existente (so o rotulo).
 *
 * Comercial (v1.83): as mesmas chaves, com outros rotulos (FUNIS_COMERCIAL).
 * O funil 'eventos' guarda as oportunidades do SDR. Restaurante usa FUNIS.
 */

import type { TipoNegocio } from '@/lib/tipoNegocio'

export type Funil = 'eventos' | 'atendimento'

export const FUNIS_VALIDOS: Funil[] = ['eventos', 'atendimento']

export interface Etapa {
  key: string
  label: string
  /** O que entra nesta etapa (coluna vazia e dica do titulo). */
  dica?: string
  /** Etapa de entrada: a equipe ainda nao atendeu. */
  entrada?: boolean
  /** Etapa final: a solicitacao saiu do funil (fechada, perdida ou resolvida). */
  final?: boolean
  /** Final positiva (evento fechado / atendimento resolvido). */
  ganho?: boolean
}

export interface DefinicaoFunil {
  label: string
  /** Frase curta embaixo do titulo. */
  descricao: string
  etapas: Etapa[]
  /** Onde nasce o pedido encaminhado (pela IA com os dados, ou pela equipe). */
  inicial: string
  /** Para onde vai quando a equipe responde a conversa pela primeira vez. */
  aoAtender: string
}

/**
 * Eventos: a IA mandou a apresentacao e ainda espera os dados do cliente. O
 * card ja existe, mas nao e um pedido: nao avisa a equipe nem conta nos numeros.
 */
export const ETAPA_INTERESSE = 'interesse'

export const FUNIS: Record<Funil, DefinicaoFunil> = {
  eventos: {
    label: 'Eventos personalizados',
    descricao: 'Pedidos que fogem da reserva normal: aniversário com cardápio fechado, corporativo, palestra, casamento, grupos maiores.',
    etapas: [
      { key: ETAPA_INTERESSE, label: 'Interesse', entrada: true, dica: 'Recebeu a apresentação e ainda não mandou os dados.' },
      // A chave continua 'novo' (gravada nos cards); so o rotulo mudou na v1.80.
      { key: 'novo', label: 'Encaminhado', entrada: true, dica: 'Mandou os dados: é a vez da equipe.' },
      { key: 'em_contato', label: 'Em contato' },
      { key: 'proposta', label: 'Proposta enviada' },
      { key: 'fechado', label: 'Fechado', final: true, ganho: true },
      { key: 'perdido', label: 'Perdido', final: true },
    ],
    inicial: 'novo',
    aoAtender: 'em_contato',
  },
  atendimento: {
    label: 'Atendimento humano',
    descricao: 'O que a IA passou para a equipe: dúvidas sem resposta, reclamações e outros assuntos.',
    etapas: [
      { key: 'aguardando', label: 'Aguardando', entrada: true },
      { key: 'em_atendimento', label: 'Em atendimento' },
      { key: 'resolvido', label: 'Resolvido', final: true, ganho: true },
    ],
    inicial: 'aguardando',
    aoAtender: 'em_atendimento',
  },
}

/** Comercial: etapa final de quem nao era o perfil atendido (a IA ou a equipe desqualificou). */
export const ETAPA_FORA_DO_PERFIL = 'fora_do_perfil'

/**
 * Funis do modo Comercial (SDR). Mesmas chaves do restaurante, outros
 * rotulos, e a etapa final "Fora do perfil". Quem atua:
 *   Em qualificacao (IA) -> Encaminhado (a IA entrega, o especialista assume)
 *   -> Em contato (automatico na 1a resposta) -> Proposta -> Ganho/Perdido
 *   (especialista). Fora do perfil: a IA (ou a equipe).
 */
export const FUNIS_COMERCIAL: Record<Funil, DefinicaoFunil> = {
  eventos: {
    label: 'Oportunidades',
    descricao: 'Leads que demonstraram interesse: a IA qualifica e passa para o especialista, até o fechamento.',
    etapas: [
      { key: ETAPA_INTERESSE, label: 'Em qualificação', entrada: true, dica: 'A IA está conversando e qualificando o lead.' },
      { key: 'novo', label: 'Encaminhado', entrada: true, dica: 'Qualificado: é a vez do especialista.' },
      { key: 'em_contato', label: 'Em contato' },
      { key: 'proposta', label: 'Proposta enviada' },
      { key: 'fechado', label: 'Ganho', final: true, ganho: true },
      { key: 'perdido', label: 'Perdido', final: true },
      { key: ETAPA_FORA_DO_PERFIL, label: 'Fora do perfil', final: true, dica: 'Não era o perfil atendido.' },
    ],
    inicial: 'novo',
    aoAtender: 'em_contato',
  },
  atendimento: {
    ...FUNIS.atendimento,
    descricao: 'O que a IA passou para a equipe fora da venda: pedido de atendente, suporte de cliente e outros assuntos.',
  },
}

/** Funis com os rotulos do tipo de negocio. Restaurante: exatamente FUNIS. */
export function funisDoTipo(tipo: TipoNegocio = 'restaurante'): Record<Funil, DefinicaoFunil> {
  return tipo === 'comercial' ? FUNIS_COMERCIAL : FUNIS
}

export function ehFunil(v: unknown): v is Funil {
  return v === 'eventos' || v === 'atendimento'
}

export function etapaDe(funil: Funil, key: string, tipo: TipoNegocio = 'restaurante'): Etapa | undefined {
  return funisDoTipo(tipo)[funil].etapas.find((e) => e.key === key)
}

export function etapasAbertas(funil: Funil): string[] {
  return FUNIS[funil].etapas.filter((e) => !e.final).map((e) => e.key)
}

/** Etapas em que a equipe ainda nao atendeu. */
export function etapasDeEntrada(funil: Funil): string[] {
  return FUNIS[funil].etapas.filter((e) => e.entrada).map((e) => e.key)
}

type DataOuIso = Date | string

/** O que as contas abaixo precisam do card (datas do banco ou ISO da API). */
export interface DatasDoCard {
  stage: string
  createdAt: DataOuIso
  /** Entrou pela etapa Interesse (recebeu a apresentacao). */
  interestAt: DataOuIso | null
  /** O interesse virou pedido: o cliente mandou os dados. */
  forwardedAt: DataOuIso | null
  firstResponseAt: DataOuIso | null
}

/**
 * E um pedido de verdade? Quem so recebeu a apresentacao (em Interesse, ou
 * perdido sem nunca ter mandado os dados) nao entra nos numeros.
 */
export function ehPedido(c: Pick<DatasDoCard, 'stage' | 'interestAt' | 'forwardedAt'>): boolean {
  if (c.stage === ETAPA_INTERESSE) return false
  // Fora do perfil (so existe no Comercial) conta como o "perdido sem dados".
  return !((c.stage === 'perdido' || c.stage === ETAPA_FORA_DO_PERFIL) && c.interestAt && !c.forwardedAt)
}

/** Data que vale para o card (ordem, "ha X", periodo): pedido > interesse > criacao. */
export function dataDoCard<D extends DataOuIso>(c: { createdAt: D; interestAt: D | null; forwardedAt: D | null }): D {
  return c.forwardedAt ?? c.interestAt ?? c.createdAt
}

/**
 * Minutos que o cliente esperou pela equipe. null = ainda sem resposta, ou a
 * equipe falou antes de o pedido chegar (a espera era pelos dados do cliente).
 */
export function esperaPelaEquipeMin(c: Pick<DatasDoCard, 'createdAt' | 'interestAt' | 'forwardedAt' | 'firstResponseAt'>): number | null {
  if (!c.firstResponseAt) return null
  if (c.interestAt && !c.forwardedAt) return null
  const inicio = new Date(c.forwardedAt ?? c.createdAt).getTime()
  const resposta = new Date(c.firstResponseAt).getTime()
  if (c.forwardedAt && resposta < inicio) return null
  return Math.max(0, (resposta - inicio) / 60000)
}

/** Origem da solicitacao, para mostrar no card. */
export const ORIGENS: Record<string, string> = {
  ia: 'IA',
  sistema_reservas: 'Sistema de reservas',
  sistema: 'Automático',
  atendente: 'Equipe',
}

function dataBR(v: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : v
}

/** "Data: 12/12/2026 · Número de pessoas: 30" */
export function dadosEmTexto(dados: Record<string, string | number>): string {
  return Object.entries(dados)
    .filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? dataBR(v) : v}`)
    .join(' · ')
}

/** Variaveis que a resposta ao cliente aceita. */
export const VARIAVEIS_RESPOSTA = [
  { chave: '{nome}', descricao: 'Primeiro nome do cliente' },
  { chave: '{resumo}', descricao: 'Resumo do pedido' },
  { chave: '{restaurante}', descricao: 'Nome do restaurante' },
] as const

/** Comercial: {empresa} no lugar de {restaurante} (que continua funcionando). */
export const VARIAVEIS_RESPOSTA_COMERCIAL = [
  { chave: '{nome}', descricao: 'Primeiro nome do lead' },
  { chave: '{resumo}', descricao: 'Resumo do pedido' },
  { chave: '{empresa}', descricao: 'Nome da empresa' },
] as const

export function variaveisDoTipo(tipo: TipoNegocio = 'restaurante') {
  return tipo === 'comercial' ? VARIAVEIS_RESPOSTA_COMERCIAL : VARIAVEIS_RESPOSTA
}

/**
 * Troca as variaveis da resposta. Variavel sem valor some sem deixar buraco.
 * {empresa} so e trocada quando quem chama manda `empresa` (Comercial): no
 * restaurante o texto sai como sempre saiu.
 */
export function preencherResposta(
  modelo: string,
  vars: { nome?: string | null; resumo?: string | null; restaurante?: string | null; empresa?: string | null }
): string {
  const comEmpresa = vars.empresa === undefined ? modelo : modelo.replace(/\{empresa\}/g, vars.empresa?.trim() || '')
  return comEmpresa
    .replace(/\{nome\}/g, vars.nome?.trim() || '')
    .replace(/\{resumo\}/g, vars.resumo?.trim() || '')
    .replace(/\{restaurante\}/g, vars.restaurante?.trim() || '')
    .replace(/,\s*!/g, '!')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Valor em reais escrito pelo cliente -> numero. "R$ 3.500,00" -> 3500,
 * "3 mil" -> 3000, "3,5 mil" -> 3500, "entre 2 e 3 mil" -> 3000 (o maior).
 * null se nao der para entender.
 */
export function valorEmReais(texto: string | null | undefined): number | null {
  if (!texto) return null
  const t = texto.toLowerCase().replace(/r\$\s*/g, '')
  const mil = /\bmil\b|\bk\b/.test(t)
  const numeros = t.match(/\d+(?:[.\s]\d{3})*(?:,\d+)?|\d+(?:\.\d+)?/g)
  if (!numeros) return null
  const valores = numeros
    .map((n) => {
      // 3.500,00 -> 3500.00 | 3,5 -> 3.5 | 3.5 (decimal com ponto, sem milhar) fica
      const limpo = /,\d+$/.test(n) ? n.replace(/[.\s]/g, '').replace(',', '.') : /^\d{1,3}([.\s]\d{3})+$/.test(n) ? n.replace(/[.\s]/g, '') : n
      const v = Number(limpo)
      return Number.isFinite(v) ? (mil ? v * 1000 : v) : NaN
    })
    .filter((v) => Number.isFinite(v) && v > 0)
  if (!valores.length) return null
  const maior = Math.max(...valores)
  return maior <= 100_000_000 ? Math.round(maior * 100) / 100 : null
}
