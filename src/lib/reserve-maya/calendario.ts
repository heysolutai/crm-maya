import { createHmac, timingSafeEqual } from 'node:crypto'
import { getSystemSetting } from '@/lib/system-settings'
import { getRedisConnection } from '@/lib/queue/connection'
import { pegarTravaEsperando } from '@/lib/queue/distributed-lock'

/**
 * Calendário oficial do Reserve Maya, lido pelo Chat (v1.99).
 *
 * O Reserve Maya é a única fonte de funcionamento: dias abertos e fechados,
 * horário de portas e faixas de horário com as regras de reserva. O Chat só
 * LÊ (Edge Function calendar-query) e guarda a resposta por restaurante e mês
 * no Redis, por até 6 horas ou até chegar o aviso de mudança (webhook
 * calendar-sync, que apaga o mês). Nada é gravado no banco do Chat.
 *
 * Desligado enquanto o endereço e a chave não estão em Super-admin > Sistema:
 * aí nada muda para ninguém.
 *
 * Proteções (performance): uma consulta por vez por restaurante e mês (os
 * outros esperam a mesma resposta), 3 s de limite, a última resposta boa
 * quando a consulta falha, e 1 min sem consultar depois de 5 falhas seguidas.
 */

export interface FaixaReserveMaya {
  inicio: string
  fim: string
  aceitaReservas: boolean
  exigePagamento: boolean
  valorPorPessoa: number | null
  maxGrupo: number | null
  observacoes: string | null
}

/** Evento especial do dia no Reserve Maya (v1.102). */
export interface EventoReserveMaya {
  nome: string
  inicio: string | null
  fim: string | null
  exigePagamento: boolean
  valorPorPessoa: number | null
  maxGrupo: number | null
  esgotado: boolean
  /** false = nesse evento o restaurante não aceita as reservas normais. */
  aceitaReservasNormais: boolean
  mensagem: string | null
}

export interface DiaReserveMaya {
  data: string
  aberto: boolean
  /** Motivo do fechamento, em texto que pode ser dito ao cliente. */
  motivo: string | null
  /** "12:00 às 16:00 e 19:00 às 23:30" */
  horarioPortas: string | null
  faixas: FaixaReserveMaya[]
  eventos: EventoReserveMaya[]
}

export type DiasReserveMaya = Map<string, DiaReserveMaya>

export const CHAVE_URL_CALENDARIO = 'reserve_maya_calendar_url'
export const CHAVE_TOKEN_CALENDARIO = 'reserve_maya_calendar_token'
export const CHAVE_SEGREDO_AVISO = 'reserve_maya_webhook_secret'

const GUARDA_SEGUNDOS = 6 * 60 * 60
const ULTIMA_BOA_SEGUNDOS = 7 * 24 * 60 * 60
const LIMITE_MS = 3000
const FALHAS_PARA_PAUSAR = 5
const PAUSA_MS = 60_000

// v1.102: "rm-cal2" (os eventos passaram a vir completos; o formato antigo guardado é ignorado e vence sozinho).
const chaveMes = (restaurante: string, mes: string) => `rm-cal2:${restaurante}:${mes}`
const chaveUltimaBoa = (restaurante: string, mes: string) => `rm-cal2-ultima:${restaurante}:${mes}`

// ─── Leitura da resposta (formato do Lovable, em português) ─────────────

const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const numero = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null)

function lerFaixa(raw: unknown): FaixaReserveMaya | null {
  if (!raw || typeof raw !== 'object') return null
  const f = raw as Record<string, unknown>
  const inicio = texto(f.horario_inicio)
  const fim = texto(f.horario_fim)
  if (!inicio || !fim) return null
  return {
    inicio,
    fim,
    aceitaReservas: f.aceita_reservas !== false,
    exigePagamento: f.exige_pagamento_antecipado === true,
    valorPorPessoa: numero(f.valor_por_pessoa),
    maxGrupo: numero(f.tamanho_maximo_grupo),
    observacoes: texto(f.observacoes_regra),
  }
}

function lerEvento(raw: unknown): EventoReserveMaya | null {
  if (typeof raw === 'string') {
    const nome = texto(raw)
    return nome
      ? { nome, inicio: null, fim: null, exigePagamento: false, valorPorPessoa: null, maxGrupo: null, esgotado: false, aceitaReservasNormais: true, mensagem: null }
      : null
  }
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const nome = texto(e.nome) ?? texto(e.titulo) ?? texto(e.name)
  if (!nome) return null
  return {
    nome,
    inicio: texto(e.horario_inicio),
    fim: texto(e.horario_fim),
    exigePagamento: e.exige_pagamento_antecipado === true,
    valorPorPessoa: numero(e.valor_por_pessoa),
    maxGrupo: numero(e.tamanho_maximo_grupo),
    esgotado: e.esgotado === true,
    aceitaReservasNormais: e.aceita_reservas_normais !== false,
    mensagem: texto(e.mensagem),
  }
}

/** Um dia da resposta; null se não der para entender (o dia fica sem informação, nunca vira fechado). */
export function lerDiaReserveMaya(raw: unknown): DiaReserveMaya | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const data = texto(d.data)
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(data) || typeof d.aberto !== 'boolean') return null
  return {
    data,
    aberto: d.aberto,
    motivo: d.aberto ? null : texto(d.motivo_fechamento),
    horarioPortas: texto(d.horario_portas),
    faixas: Array.isArray(d.faixas) ? d.faixas.map(lerFaixa).filter((f): f is FaixaReserveMaya => !!f) : [],
    eventos: Array.isArray(d.eventos_especiais) ? d.eventos_especiais.map(lerEvento).filter((e): e is EventoReserveMaya => !!e) : [],
  }
}

/** Os dias da resposta da Edge Function (campo "dias"). */
export function lerRespostaDoCalendario(json: unknown): DiaReserveMaya[] {
  const dias = json && typeof json === 'object' ? (json as { dias?: unknown }).dias : null
  return Array.isArray(dias) ? dias.map(lerDiaReserveMaya).filter((d): d is DiaReserveMaya => !!d) : []
}

// ─── Datas ──────────────────────────────────────────────────────────────

/** "2026-12" -> "2026-12-31" */
export function ultimoDiaDoMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number)
  const d = new Date(Date.UTC(a, m, 0))
  return d.toISOString().slice(0, 10)
}

/** Meses (AAAA-MM) que o período toca, em ordem. */
export function mesesDoPeriodo(de: string, ate: string): string[] {
  const meses: string[] = []
  let [a, m] = de.slice(0, 7).split('-').map(Number)
  const fim = ate.slice(0, 7)
  for (let i = 0; i < 24; i++) {
    const mes = `${a}-${String(m).padStart(2, '0')}`
    meses.push(mes)
    if (mes >= fim) break
    m += 1
    if (m > 12) {
      m = 1
      a += 1
    }
  }
  return meses
}

// ─── Configuração ───────────────────────────────────────────────────────

export async function configuracaoDoCalendario(): Promise<{ url: string; token: string } | null> {
  const [url, token] = await Promise.all([getSystemSetting(CHAVE_URL_CALENDARIO), getSystemSetting(CHAVE_TOKEN_CALENDARIO)])
  if (!url?.trim() || !token?.trim()) return null
  return { url: url.trim().replace(/\/+$/, ''), token: token.trim() }
}

// ─── Consulta com memória ───────────────────────────────────────────────

let falhasSeguidas = 0
let pausadoAte = 0

async function lerGuardado(chave: string): Promise<DiaReserveMaya[] | null> {
  try {
    const bruto = await getRedisConnection().get(chave)
    if (!bruto) return null
    const dias = JSON.parse(bruto) as unknown
    return Array.isArray(dias) ? (dias as DiaReserveMaya[]) : null
  } catch {
    return null
  }
}

async function consultar(cfg: { url: string; token: string }, restaurante: string, mes: string): Promise<DiaReserveMaya[]> {
  const params = new URLSearchParams({ restaurant_id: restaurante, data_inicio: `${mes}-01`, data_fim: ultimoDiaDoMes(mes) })
  const controle = new AbortController()
  const limite = setTimeout(() => controle.abort(), LIMITE_MS)
  try {
    const res = await fetch(`${cfg.url}?${params}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${cfg.token}` },
      signal: controle.signal,
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`calendar-query respondeu HTTP ${res.status}`)
    return lerRespostaDoCalendario(await res.json()).filter((d) => d.data.startsWith(mes))
  } finally {
    clearTimeout(limite)
  }
}

export type OrigemDoCalendario = 'guardado' | 'consulta' | 'ultima_boa'

/**
 * Os dias de um mês de um restaurante. `fresco` = ignora o guardado (conferência
 * ao salvar na Agenda). null = desligado, ou sem resposta e sem nenhuma anterior.
 */
export async function diasDoMes(
  restaurante: string,
  mes: string,
  opcoes: { fresco?: boolean } = {}
): Promise<{ dias: DiaReserveMaya[]; origem: OrigemDoCalendario } | null> {
  const cfg = await configuracaoDoCalendario()
  if (!cfg || !restaurante) return null

  if (!opcoes.fresco) {
    const guardado = await lerGuardado(chaveMes(restaurante, mes))
    if (guardado) return { dias: guardado, origem: 'guardado' }
  }

  const ultimaBoa = async () => {
    const dias = await lerGuardado(chaveUltimaBoa(restaurante, mes))
    return dias ? { dias, origem: 'ultima_boa' as const } : null
  }
  if (Date.now() < pausadoAte) return ultimaBoa()

  // Uma consulta por vez por restaurante e mês: quem chega depois usa a mesma resposta.
  const soltar = await pegarTravaEsperando(chaveMes(restaurante, mes), 10, LIMITE_MS + 500)
  try {
    if (!opcoes.fresco) {
      const enquantoEsperava = await lerGuardado(chaveMes(restaurante, mes))
      if (enquantoEsperava) return { dias: enquantoEsperava, origem: 'guardado' }
    }
    const dias = await consultar(cfg, restaurante, mes)
    falhasSeguidas = 0
    try {
      const redis = getRedisConnection()
      const json = JSON.stringify(dias)
      await redis.set(chaveMes(restaurante, mes), json, 'EX', GUARDA_SEGUNDOS)
      await redis.set(chaveUltimaBoa(restaurante, mes), json, 'EX', ULTIMA_BOA_SEGUNDOS)
    } catch (err) {
      console.warn('[reserve-maya/calendario] não guardou no Redis:', (err as Error)?.message)
    }
    return { dias, origem: 'consulta' }
  } catch (err) {
    falhasSeguidas += 1
    if (falhasSeguidas >= FALHAS_PARA_PAUSAR) {
      pausadoAte = Date.now() + PAUSA_MS
      falhasSeguidas = 0
    }
    console.warn('[reserve-maya/calendario] consulta falhou:', (err as Error)?.message)
    return ultimaBoa()
  } finally {
    await soltar()
  }
}

/** Os dias de um período (pode cruzar meses), por data. Datas sem informação ficam de fora. */
export async function diasDoPeriodo(restaurante: string, de: string, ate: string, opcoes: { fresco?: boolean } = {}): Promise<DiasReserveMaya> {
  const porData: DiasReserveMaya = new Map()
  for (const mes of mesesDoPeriodo(de, ate)) {
    const r = await diasDoMes(restaurante, mes, opcoes)
    for (const d of r?.dias ?? []) if (d.data >= de && d.data <= ate) porData.set(d.data, d)
  }
  return porData
}

/**
 * Aviso de mudança: apaga os meses guardados das datas recebidas (sem datas =
 * todos os meses do restaurante). A última resposta boa fica, só para falha.
 */
export async function esquecerCalendario(restaurante: string, datas: string[]): Promise<number> {
  const redis = getRedisConnection()
  if (datas.length) {
    const meses = [...new Set(datas.map((d) => d.slice(0, 7)))]
    return redis.del(...meses.map((m) => chaveMes(restaurante, m)))
  }
  let apagadas = 0
  let cursor = '0'
  do {
    const [prox, chaves] = await redis.scan(cursor, 'MATCH', `${chaveMes(restaurante, '')}*`, 'COUNT', 100)
    cursor = prox
    if (chaves.length) apagadas += await redis.del(...chaves)
  } while (cursor !== '0')
  return apagadas
}

/** Assinatura do aviso: HMAC-SHA256 do corpo bruto, em hex, com ou sem o prefixo "sha256=". */
export function assinaturaValida(segredo: string, corpoBruto: string, cabecalho: string | null): boolean {
  if (!segredo || !cabecalho) return false
  const recebida = cabecalho.trim().replace(/^sha256=/i, '').toLowerCase()
  const esperada = createHmac('sha256', segredo).update(corpoBruto, 'utf8').digest('hex')
  const a = Buffer.from(recebida, 'utf8')
  const b = Buffer.from(esperada, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

// ─── Para a tela da Agenda ──────────────────────────────────────────────

/** O ID do Reserve Maya da empresa (o da primeira conexão ativa que tiver). */
export async function restauranteDaEmpresa(companyId: string): Promise<string | null> {
  const { prisma } = await import('@/lib/db')
  const { restaurantIdDaInbox } = await import('@/lib/api/utils')
  const conexoes = await prisma.inbox.findMany({
    where: { companyId, isActive: true },
    select: { channelConfig: true },
    orderBy: { createdAt: 'asc' },
  })
  for (const c of conexoes) {
    const id = restaurantIdDaInbox(c.channelConfig)
    if (id) return id
  }
  return null
}

/** Um dia do Reserve Maya como a tela mostra (v1.102: faixas com as regras e os eventos). */
export interface DiaReserveMayaNaTela {
  aberto: boolean
  motivo: string | null
  horarioPortas: string | null
  faixas: FaixaReserveMaya[]
  eventos: EventoReserveMaya[]
}

export interface CalendarioNaTela {
  /** desligado = sem endereço/chave no Sistema; sem_id = a conexão não tem o ID do Reserve Maya. */
  situacao: 'desligado' | 'sem_id' | 'indisponivel' | 'ok'
  /** ultima_boa = o Reserve Maya não respondeu; mostra a última resposta. */
  origem?: OrigemDoCalendario
  dias: Record<string, DiaReserveMayaNaTela>
}

export async function calendarioNaTela(companyId: string, mes: string): Promise<CalendarioNaTela> {
  try {
    if (!(await configuracaoDoCalendario())) return { situacao: 'desligado', dias: {} }
    const restaurante = await restauranteDaEmpresa(companyId)
    if (!restaurante) return { situacao: 'sem_id', dias: {} }
    const r = await diasDoMes(restaurante, mes)
    if (!r) return { situacao: 'indisponivel', dias: {} }
    return {
      situacao: 'ok',
      origem: r.origem,
      dias: Object.fromEntries(
        r.dias.map((d) => [
          d.data,
          { aberto: d.aberto, motivo: d.motivo, horarioPortas: d.horarioPortas, faixas: d.faixas, eventos: d.eventos ?? [] },
        ])
      ),
    }
  } catch (err) {
    console.warn('[reserve-maya/calendario] tela sem o calendário:', (err as Error)?.message)
    return { situacao: 'indisponivel', dias: {} }
  }
}

/**
 * Conferência ao salvar na Agenda: o dia está fechado no Reserve Maya? Consulta
 * direta (sem o guardado). null = aberto, sem informação ou desligado.
 */
export async function diaFechadoNoReserveMaya(
  companyId: string,
  data: string,
  opcoes: { fresco?: boolean } = { fresco: true }
): Promise<{ motivo: string | null } | null> {
  try {
    if (!(await configuracaoDoCalendario())) return null
    const restaurante = await restauranteDaEmpresa(companyId)
    if (!restaurante) return null
    const dia = (await diasDoPeriodo(restaurante, data, data, opcoes)).get(data)
    return dia && !dia.aberto ? { motivo: dia.motivo } : null
  } catch {
    return null
  }
}

// ─── Para o MCP (Hermes) ────────────────────────────────────────────────

/**
 * v1.105: a mesma conferência para várias datas de uma vez (o MCP altera até
 * 50 regras numa chamada): uma consulta por mês, não por data. Devolve as
 * fechadas, com o motivo. Vazio = nenhuma fechada, sem informação ou desligado.
 */
export async function datasFechadasNoReserveMaya(
  companyId: string,
  datas: string[],
  opcoes: { fresco?: boolean } = { fresco: true }
): Promise<Map<string, string | null>> {
  const fechadas = new Map<string, string | null>()
  const quero = new Set(datas)
  if (!quero.size) return fechadas
  try {
    if (!(await configuracaoDoCalendario())) return fechadas
    const restaurante = await restauranteDaEmpresa(companyId)
    if (!restaurante) return fechadas
    const meses = [...new Set([...quero].map((d) => d.slice(0, 7)))].sort()
    const respostas = await Promise.all(meses.map((m) => diasDoMes(restaurante, m, opcoes)))
    for (const r of respostas) for (const d of r?.dias ?? []) if (quero.has(d.data) && !d.aberto) fechadas.set(d.data, d.motivo)
  } catch (err) {
    console.warn('[reserve-maya/calendario] conferência de datas sem o calendário:', (err as Error)?.message)
  }
  return fechadas
}

// ─── Diagnóstico (Super-admin > Sistema > Testar Reserve Maya) ──────────

const CHAVE_ULTIMO_AVISO = 'rm-aviso:ultimo'
const CHAVE_ULTIMA_RECUSA = 'rm-aviso:ultima-recusa'
const AVISO_GUARDA_SEGUNDOS = 30 * 24 * 60 * 60

export interface RegistroDeAviso {
  em: string
  restaurante?: string | null
  nome?: string | null
  evento?: string | null
}

/** Promessa com prazo: o aviso nunca fica preso esperando o Redis. */
export async function comPrazo<T>(promessa: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promessa, new Promise<undefined>((ok) => (timer = setTimeout(() => ok(undefined), ms)))])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Anota o último aviso aceito ou recusado (o teste do Sistema mostra). Nunca lança. */
export async function registrarAviso(resultado: 'aceito' | 'recusado', dados: Omit<RegistroDeAviso, 'em'> = {}): Promise<void> {
  try {
    await getRedisConnection().set(
      resultado === 'aceito' ? CHAVE_ULTIMO_AVISO : CHAVE_ULTIMA_RECUSA,
      JSON.stringify({ em: new Date().toISOString(), ...dados }),
      'EX',
      AVISO_GUARDA_SEGUNDOS
    )
  } catch {
    // Só diagnóstico: sem Redis, o aviso segue.
  }
}

export async function ultimosAvisos(): Promise<{ aceito: RegistroDeAviso | null; recusado: RegistroDeAviso | null }> {
  const ler = async (chave: string) => {
    try {
      const bruto = await getRedisConnection().get(chave)
      return bruto ? (JSON.parse(bruto) as RegistroDeAviso) : null
    } catch {
      return null
    }
  }
  const [aceito, recusado] = await Promise.all([ler(CHAVE_ULTIMO_AVISO), ler(CHAVE_ULTIMA_RECUSA)])
  return { aceito, recusado }
}

/** Consulta direta, sem guardar nada, devolvendo o código HTTP (teste do Sistema). */
export async function testarConsultaDoCalendario(restaurante: string, mes: string): Promise<{ status: number; dias: DiaReserveMaya[] }> {
  const cfg = await configuracaoDoCalendario()
  if (!cfg) return { status: 0, dias: [] }
  const params = new URLSearchParams({ restaurant_id: restaurante, data_inicio: `${mes}-01`, data_fim: ultimoDiaDoMes(mes) })
  const controle = new AbortController()
  const limite = setTimeout(() => controle.abort(), LIMITE_MS)
  try {
    const res = await fetch(`${cfg.url}?${params}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${cfg.token}` },
      signal: controle.signal,
      cache: 'no-store',
    })
    const dias = res.ok ? lerRespostaDoCalendario(await res.json().catch(() => null)) : []
    return { status: res.status, dias }
  } finally {
    clearTimeout(limite)
  }
}
