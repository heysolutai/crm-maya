import { z } from 'zod'

/**
 * Qualificacao do lead no modo Comercial (SDR). Arquivo puro: a tela, a API,
 * o roteiro da IA, as ferramentas e o MCP usam o mesmo.
 *
 * Fica em Company.settings.comercial.qualificacao. Define:
 *   - quando o lead vira oportunidade (abre o card em "Em qualificacao");
 *   - as perguntas de qualificacao (obrigatorias travam o encaminhamento);
 *   - quando o lead esta fora do perfil e como a IA se despede.
 *
 * As respostas ficam nos dados do card (HandoffRequest.data), com o ROTULO da
 * pergunta como campo: e assim que o sistema confere o que ja foi qualificado.
 */

export interface PerguntaQualificacao {
  /** Nome curto do dado, que vira o campo no card. Ex.: "Porte da empresa". */
  rotulo: string
  /** Como perguntar (referencia: a IA adapta ao tom do prompt). Pode ficar vazio. */
  pergunta: string
  /** Obrigatoria: sem ela respondida, a IA nao consegue encaminhar. */
  obrigatoria: boolean
}

export interface QualificacaoComercial {
  /** O que conta como interesse: abre o card em "Em qualificacao". */
  interesse: string
  /** O que NAO conta como interesse (cumprimento, suporte, fornecedor...). */
  naoInteresse: string
  perguntas: PerguntaQualificacao[]
  /** Quando o lead esta fora do perfil. Vazio = a IA nunca desqualifica sozinha. */
  foraDoPerfil: string
  /** Despedida do lead fora do perfil. Variaveis: {nome}, {empresa}. */
  mensagemForaDoPerfil: string
}

export const LIMITES_QUALIFICACAO = {
  texto: 1500,
  perguntas: 12,
  rotulo: 60,
  pergunta: 300,
  mensagem: 600,
} as const

export const QUALIFICACAO_PADRAO: QualificacaoComercial = {
  interesse:
    'O lead perguntou preço, condições ou como funciona para o caso dele, ou descreveu uma necessidade que a empresa resolve.',
  naoInteresse:
    'Só cumprimentou, curiosidade solta sem necessidade, cliente atual pedindo suporte, fornecedor, vaga de emprego ou parceria.',
  perguntas: [
    { rotulo: 'Necessidade', pergunta: 'O que você está buscando resolver?', obrigatoria: true },
    { rotulo: 'Prazo', pergunta: 'Para quando você precisa?', obrigatoria: false },
  ],
  foraDoPerfil: '',
  mensagemForaDoPerfil:
    'Obrigado pelo contato, {nome}! No momento não conseguimos atender esse perfil, mas fico à disposição se tiver outra dúvida.',
}

/** Campos fixos que as ferramentas gravam no card. */
export const CAMPO_DUVIDAS = 'Dúvidas pendentes'
export const CAMPO_QUALIFICACAO = 'Qualificação'
export const QUALIFICACAO_INCOMPLETA = 'incompleta (o lead pediu o especialista)'
export const CAMPO_MOTIVO_FORA = 'Motivo (fora do perfil)'

/** Comparacao de rotulos: sem acento, caixa, pontuacao nem espacos repetidos. */
export function normalizarCampo(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const perguntaSchema = z.object({
  rotulo: z.string().trim().min(1, 'Dê um nome curto ao dado').max(LIMITES_QUALIFICACAO.rotulo),
  pergunta: z.string().trim().max(LIMITES_QUALIFICACAO.pergunta),
  obrigatoria: z.boolean(),
})

export const qualificacaoSchema = z
  .object({
    interesse: z.string().trim().max(LIMITES_QUALIFICACAO.texto),
    naoInteresse: z.string().trim().max(LIMITES_QUALIFICACAO.texto),
    perguntas: z.array(perguntaSchema).max(LIMITES_QUALIFICACAO.perguntas),
    foraDoPerfil: z.string().trim().max(LIMITES_QUALIFICACAO.texto),
    mensagemForaDoPerfil: z.string().trim().max(LIMITES_QUALIFICACAO.mensagem),
  })
  .superRefine((q, ctx) => {
    const vistos = new Set<string>()
    q.perguntas.forEach((p, i) => {
      const n = normalizarCampo(p.rotulo)
      if (!n) {
        ctx.addIssue({ code: 'custom', path: ['perguntas', i, 'rotulo'], message: 'Use letras ou números no nome' })
        return
      }
      if ([CAMPO_DUVIDAS, CAMPO_QUALIFICACAO, CAMPO_MOTIVO_FORA].some((c) => normalizarCampo(c) === n)) {
        ctx.addIssue({ code: 'custom', path: ['perguntas', i, 'rotulo'], message: 'Este nome é reservado pelo sistema' })
      }
      if (vistos.has(n)) {
        ctx.addIssue({ code: 'custom', path: ['perguntas', i, 'rotulo'], message: 'Já existe uma pergunta com este nome' })
      }
      vistos.add(n)
    })
  })

function comoObjeto(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function textoOu(v: unknown, padrao: string, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : padrao
}

/**
 * Qualificacao salva (Company.settings.comercial.qualificacao), sempre num
 * formato valido. Nunca configurada: o padrao. Campo estragado: o padrao dele.
 */
export function lerQualificacao(settings: unknown): QualificacaoComercial {
  const salvo = comoObjeto(comoObjeto(comoObjeto(settings).comercial).qualificacao)
  if (!Object.keys(salvo).length) return QUALIFICACAO_PADRAO
  const perguntas = Array.isArray(salvo.perguntas)
    ? salvo.perguntas
        .map((p) => comoObjeto(p))
        .filter((p) => typeof p.rotulo === 'string' && p.rotulo.trim())
        .slice(0, LIMITES_QUALIFICACAO.perguntas)
        .map((p) => ({
          rotulo: String(p.rotulo).trim().slice(0, LIMITES_QUALIFICACAO.rotulo),
          pergunta: typeof p.pergunta === 'string' ? p.pergunta.trim().slice(0, LIMITES_QUALIFICACAO.pergunta) : '',
          obrigatoria: p.obrigatoria === true,
        }))
    : QUALIFICACAO_PADRAO.perguntas
  const L = LIMITES_QUALIFICACAO
  return {
    interesse: textoOu(salvo.interesse, QUALIFICACAO_PADRAO.interesse, L.texto),
    naoInteresse: textoOu(salvo.naoInteresse, QUALIFICACAO_PADRAO.naoInteresse, L.texto),
    perguntas,
    foraDoPerfil: textoOu(salvo.foraDoPerfil, QUALIFICACAO_PADRAO.foraDoPerfil, L.texto),
    mensagemForaDoPerfil: textoOu(salvo.mensagemForaDoPerfil, QUALIFICACAO_PADRAO.mensagemForaDoPerfil, L.mensagem),
  }
}

/** Valor preenchido de verdade (nao vazio, nao "nao informado"). */
function preenchido(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v)
  if (typeof v !== 'string') return false
  const n = normalizarCampo(v)
  return !!n && !['nao informado', 'nao sei', 'nao disse', 'n a', 'na', '-'].includes(n)
}

/** Rotulos das perguntas OBRIGATORIAS que ainda nao tem resposta nos dados do card. */
export function faltaQualificar(q: QualificacaoComercial, dados: Record<string, unknown>): string[] {
  const respondidos = new Set(
    Object.entries(dados)
      .filter(([, v]) => preenchido(v))
      .map(([k]) => normalizarCampo(k))
  )
  return q.perguntas.filter((p) => p.obrigatoria && !respondidos.has(normalizarCampo(p.rotulo))).map((p) => p.rotulo)
}

/**
 * Respostas no nome CERTO: se a IA escreveu "porte da empresa" e a pergunta e
 * "Porte da empresa", grava com o rotulo da pergunta (o card fica uniforme e
 * a conferencia acha). Campo que nao e pergunta fica como veio.
 */
export function comRotulosDasPerguntas(
  q: QualificacaoComercial,
  dados: Record<string, string | number>
): Record<string, string | number> {
  const porNome = new Map(q.perguntas.map((p) => [normalizarCampo(p.rotulo), p.rotulo]))
  const saida: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(dados)) saida[porNome.get(normalizarCampo(k)) ?? k] = v
  return saida
}

/** Junta duvidas novas as que ja estavam no card, sem repetir. Ate 8, separadas por " | ". */
export function juntarDuvidas(atual: unknown, novas: string): string {
  const lista = [
    ...(typeof atual === 'string' ? atual.split(' | ') : []),
    ...novas.split(/\s*\|\s*|\n+/),
  ]
    .map((d) => d.trim().slice(0, 300))
    .filter(Boolean)
  const vistos = new Set<string>()
  const unicas = lista.filter((d) => {
    const n = normalizarCampo(d)
    if (!n || vistos.has(n)) return false
    vistos.add(n)
    return true
  })
  return unicas.slice(-8).join(' | ')
}
