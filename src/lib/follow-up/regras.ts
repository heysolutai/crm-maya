/**
 * Regra do follow-up (v1.86), em funções puras (sem banco).
 *
 * O follow-up só existe numa conversa quando um ATENDENTE coloca nela a
 * etiqueta "Follow-up" e a conexão tem o follow-up ligado (com etapas ligadas).
 * Antes, toda mensagem de cliente agendava as etapas em TODAS as conversas, e
 * o robô mandava texto fixo dias depois, fora de contexto.
 *
 *   - colocar a etiqueta  -> agenda as etapas ligadas, contadas a partir dali;
 *   - tirar a etiqueta    -> cancela o que estava agendado;
 *   - cliente respondeu   -> para tudo e a etiqueta sai sozinha;
 *   - conversa encerrada  -> para tudo e a etiqueta sai;
 *   - última etapa enviada -> a etiqueta sai (sequência terminou);
 *   - envio só das 9h às 20h (Brasília); fora disso, espera o próximo 9h.
 */

export const ETIQUETA_FOLLOW_UP = 'Follow-up'

/** Fuso da regra de horário (o mesmo do resto do CRM). */
export const FUSO_FOLLOW_UP = 'America/Sao_Paulo'
/** Janela de envio: das 9h (inclusive) às 20h (exclusive), no fuso acima. */
export const HORA_INICIO_ENVIO = 9
export const HORA_FIM_ENVIO = 20

/**
 * Canais em que o robô sabe enviar: WhatsApp por QR Code (UAZapi) e a API
 * oficial (esta, só dentro da janela de 24h do cliente). Os outros não agendam.
 */
export const CANAIS_COM_FOLLOW_UP: readonly string[] = ['uazapi', 'whatsapp_cloud']

/** Por que o follow-up não foi agendado ou foi cancelado (texto da tela e do registro). */
export const MOTIVOS_FOLLOW_UP = {
  conversaEncerrada: 'A conversa está encerrada.',
  semCliente: 'A conversa não tem cliente.',
  semConexao: 'A conversa não está ligada a uma conexão.',
  canalSemFollowUp: 'Esta conexão não envia follow-up (só WhatsApp por QR Code e API oficial).',
  semAgente: 'A IA ainda não foi preparada para esta conexão.',
  iaDesligada: 'A IA está desligada nesta conexão.',
  soNumeroTeste: 'A IA desta conexão está ligada só para números de teste.',
  desligado: 'O follow-up está desligado nesta conexão.',
  semEtapas: 'Nenhuma etapa de follow-up está ligada nesta conexão.',
  porIntegracao:
    'A etiqueta foi colocada por uma integração: o follow-up só começa quando um atendente coloca a etiqueta.',
  etiquetaRetirada: 'A etiqueta Follow-up foi retirada.',
  clienteRespondeu: 'O cliente respondeu.',
  reiniciado: 'A etiqueta foi colocada de novo: a sequência recomeçou.',
} as const

function normalizar(tag: string): string {
  return tag
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/** "Follow-up", "follow up", "FollowUp"... valem como a mesma etiqueta. */
export function ehEtiquetaFollowUp(tag: unknown): boolean {
  return typeof tag === 'string' && normalizar(tag) === 'followup'
}

export function temEtiquetaFollowUp(tags: readonly unknown[] | null | undefined): boolean {
  return Array.isArray(tags) && tags.some(ehEtiquetaFollowUp)
}

/** As etiquetas sem a de follow-up (todas as variações). */
export function semEtiquetaFollowUp(tags: readonly string[] | null | undefined): string[] {
  return (tags ?? []).filter((t) => !ehEtiquetaFollowUp(t))
}

export interface EtapaFollowUp {
  order: number
  /** Horas depois de colocar a etiqueta (pode ser fração: minutos). */
  delay_hours: number
  message: string
}

/**
 * Etapas que valem: ligadas, com ordem, tempo maior que zero e texto. Em ordem.
 * Aceita o JSON cru do agente (followUpStages).
 */
export function etapasLigadas(stages: unknown): EtapaFollowUp[] {
  if (!Array.isArray(stages)) return []
  const etapas: EtapaFollowUp[] = []
  for (const bruto of stages) {
    if (!bruto || typeof bruto !== 'object') continue
    const s = bruto as Record<string, unknown>
    if (s.enabled === false) continue
    const order = Number(s.order)
    const delay = Number(s.delay_hours)
    const message = typeof s.message === 'string' ? s.message.trim() : ''
    if (!Number.isFinite(order) || !Number.isFinite(delay) || delay <= 0 || !message) continue
    etapas.push({ order, delay_hours: delay, message })
  }
  return etapas.sort((a, b) => a.order - b.order)
}

interface Partes {
  ano: number
  mes: number
  dia: number
  hora: number
  minuto: number
}

function partesNoFuso(d: Date): Partes {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_FOLLOW_UP,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const p: Record<string, string> = {}
  for (const parte of f.formatToParts(d)) p[parte.type] = parte.value
  return { ano: Number(p.year), mes: Number(p.month), dia: Number(p.day), hora: Number(p.hour), minuto: Number(p.minute) }
}

/** O instante (UTC) de uma hora de relógio no fuso da regra. Dia além do fim do mês vira o mês seguinte. */
function horaNoFuso(ano: number, mes: number, dia: number, hora: number): Date {
  const palpite = Date.UTC(ano, mes - 1, dia, hora, 0)
  const p = partesNoFuso(new Date(palpite))
  const deslocamento = Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto) - palpite
  return new Date(palpite - deslocamento)
}

/** Está dentro da janela de envio (9h às 20h, Brasília)? */
export function dentroDoHorario(d: Date): boolean {
  const { hora } = partesNoFuso(d)
  return hora >= HORA_INICIO_ENVIO && hora < HORA_FIM_ENVIO
}

/** O próprio horário, se cabe na janela; senão, o próximo 9h (Brasília). */
export function proximoHorarioPermitido(d: Date): Date {
  const p = partesNoFuso(d)
  if (p.hora < HORA_INICIO_ENVIO) return horaNoFuso(p.ano, p.mes, p.dia, HORA_INICIO_ENVIO)
  if (p.hora >= HORA_FIM_ENVIO) return horaNoFuso(p.ano, p.mes, p.dia + 1, HORA_INICIO_ENVIO)
  return d
}

/** Quando sai cada etapa, contando a partir de `inicio` (o momento da etiqueta). */
export function horariosDasEtapas(inicio: Date, etapas: EtapaFollowUp[]): { etapa: EtapaFollowUp; quando: Date }[] {
  return etapas.map((etapa) => ({
    etapa,
    quando: proximoHorarioPermitido(new Date(inicio.getTime() + etapa.delay_hours * 3_600_000)),
  }))
}

/** Hora no formato da tela (14:05), no fuso da regra. */
export function horaCurta(d: Date): string {
  return d.toLocaleTimeString('pt-BR', { timeZone: FUSO_FOLLOW_UP, hour: '2-digit', minute: '2-digit' })
}

/** Dia e hora no formato da tela (05/12 às 14:05), no fuso da regra. */
export function diaEHora(d: Date): string {
  const dia = d.toLocaleDateString('pt-BR', { timeZone: FUSO_FOLLOW_UP, day: '2-digit', month: '2-digit' })
  return `${dia} às ${horaCurta(d)}`
}

/** Troca as variáveis que a tela oferece: [client_name], [client_phone], [company_name] e [time]. */
export function aplicarVariaveis(
  texto: string,
  v: { clienteNome?: string | null; clienteTelefone?: string | null; empresaNome?: string | null; agora: Date }
): string {
  return texto
    .replace(/\[client_name\]/g, v.clienteNome?.trim() || 'Cliente')
    .replace(/\[client_phone\]/g, v.clienteTelefone || '')
    .replace(/\[company_name\]/g, v.empresaNome?.trim() || '')
    .replace(/\[time\]/g, horaCurta(v.agora))
}
