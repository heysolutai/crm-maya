import { createHash } from 'node:crypto'
import { Prisma, type CompanyFaq, type HandoffRule } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { indexFaq, unindexFaq } from '@/lib/ai/faq-indexer'
import { camposDaRegra, chaveDaRegra, telefonesSchema } from '@/lib/solicitacoes/api'
import { listarRegras } from '@/lib/solicitacoes/servico'
import { limparCacheEquipe } from '@/lib/solicitacoes/avisos'
import { CHAVE_FUNIL_COMERCIAL, enabledNativeNames, getNativeTool, nativasEscolhidasComercial, NATIVAS_COMERCIAIS_TELA, NATIVE_TOOLS, NATIVE_TOOL_NAMES, ROTULO_FUNIL_COMERCIAL } from '@/lib/ai-tools/native'
import { listCompanyTools, modoDe } from '@/lib/ai-tools/registry'
import { desfazerDaAgenda } from '@/lib/agenda/servico'
import { funisDoTipo } from '@/lib/solicitacoes/funis'
import { rotuloDoTipo, tipoNegocio, type TipoNegocio } from '@/lib/tipoNegocio'
import { lerQualificacao, qualificacaoSchema, type QualificacaoComercial } from '@/lib/comercial/qualificacao'
import {
  EMOJIS,
  ENERGIA,
  FECHAR_COM_PERGUNTA,
  FORMALIDADE,
  INSISTENCIA,
  LIMITES,
  MENSAGENS,
  NOME_DO_CLIENTE,
  POSTURA,
  TAMANHO,
  TRATAMENTO,
  jeitoDeHoje,
  lerPersonalidade,
  limparPersonalidade,
  personalidadeSchema,
  type Opcao,
  type Personalidade,
} from '@/lib/personalidade'

/**
 * Configuracao do restaurante que o MCP do Hermes altera: base de
 * conhecimento, regras de encaminhamento (eventos e atendimento humano) e
 * ferramentas nativas. Rotas em /api/mcp-config.
 *
 * Toda alteracao segue o mesmo caminho:
 *   1. `simular` (padrao): devolve o antes e o depois sem gravar;
 *   2. aplicada, exige a `versao` lida (se o registro mudou no meio, recusa);
 *   3. grava o registro e a ConfigChange (antes/depois/motivo) na mesma
 *      transacao; `desfazerAlteracao` volta usando o `antes`.
 *
 * Validacao igual a da tela (camposDaRegra, telefonesSchema): o MCP nao
 * consegue gravar o que a tela recusaria. Tudo filtrado por companyId.
 */

/** Erro com frase pronta pro Hermes (validacao, conflito): a rota devolve como esta. */
export class ErroConfig extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 = 400
  ) {
    super(message)
  }
}

export interface ResultadoAlteracao {
  simulado: boolean
  entidade: 'faq' | 'regra' | 'ferramentas' | 'agenda' | 'agenda_categoria' | 'qualificacao' | 'personalidade' | 'avaliacao'
  acao: string
  id: string | null
  antes: Record<string, unknown> | null
  depois: Record<string, unknown> | null
  /** Id da ConfigChange (so quando aplicada): e o que desfazer_alteracao recebe. */
  alteracaoId?: string
  /** Versao nova do registro (para a proxima alteracao). */
  versao?: string
}

const versaoDe = (d: Date) => d.toISOString()

/** JSON com chaves ordenadas: o jsonb do Postgres reordena as chaves ao gravar. */
function estavel(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(estavel).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${estavel(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

const iguais = (a: unknown, b: unknown) => estavel(a) === estavel(b)

function comoRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

const json = (v: unknown) => v as Prisma.InputJsonValue

/** Filtro "settings continua como foi lido" (settings pode ser null no banco). */
const settingsIguais = (lidos: Prisma.JsonValue) =>
  lidos === null ? { equals: Prisma.DbNull } : { equals: lidos as Prisma.InputJsonValue }

// ─── Base de conhecimento ────────────────────────────────────────────────

export interface FotoFaq {
  pergunta: string
  resposta: string
  categoria: string | null
  palavrasChave: string[]
  ativa: boolean
}

function fotoFaq(f: Pick<CompanyFaq, 'question' | 'answer' | 'category' | 'keywords' | 'isActive'>): FotoFaq {
  return {
    pergunta: f.question,
    resposta: f.answer,
    categoria: f.category ?? null,
    palavrasChave: f.keywords,
    ativa: f.isActive,
  }
}

export async function listarFaq(companyId: string) {
  const faqs = await prisma.companyFaq.findMany({ where: { companyId }, orderBy: { orderPosition: 'asc' } })
  return faqs.map((f) => ({ id: f.id, versao: versaoDe(f.updatedAt), ...fotoFaq(f) }))
}

const pergunta = z.string().trim().min(3, 'Pergunta curta demais').max(500)
const resposta = z.string().trim().min(1, 'Informe a resposta').max(4000)
const categoria = z.string().trim().max(100).nullable()
const palavrasChave = z.array(z.string().trim().min(1).max(50)).max(20)

export const alterarFaqSchema = z.object({
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  alteracao: z.discriminatedUnion('acao', [
    z.object({
      acao: z.literal('criar'),
      pergunta,
      resposta,
      categoria: categoria.optional(),
      palavras_chave: palavrasChave.optional(),
      ativa: z.boolean().optional(),
    }),
    z.object({
      acao: z.literal('editar'),
      id: z.string().uuid(),
      versao: z.string().min(10).max(40),
      pergunta: pergunta.optional(),
      resposta: resposta.optional(),
      categoria: categoria.optional(),
      palavras_chave: palavrasChave.optional(),
      ativa: z.boolean().optional(),
    }),
    z.object({ acao: z.literal('apagar'), id: z.string().uuid(), versao: z.string().min(10).max(40) }),
  ]),
})
export type EntradaFaq = z.infer<typeof alterarFaqSchema>

/** FAQ do restaurante na versao lida; senao, erro com o motivo. */
async function faqNaVersao(companyId: string, id: string, versao: string): Promise<CompanyFaq> {
  const faq = await prisma.companyFaq.findFirst({ where: { id, companyId } })
  if (!faq) throw new ErroConfig('Pergunta não encontrada neste restaurante. Use listar_base_conhecimento.', 404)
  if (versaoDe(faq.updatedAt) !== versao) {
    throw new ErroConfig('Esta pergunta mudou depois da sua leitura. Leia de novo e refaça em cima do texto atual.', 409)
  }
  return faq
}

export async function alterarFaq(companyId: string, e: EntradaFaq): Promise<ResultadoAlteracao> {
  const a = e.alteracao

  if (a.acao === 'criar') {
    const depois: FotoFaq = {
      pergunta: a.pergunta,
      resposta: a.resposta,
      categoria: a.categoria ?? null,
      palavrasChave: a.palavras_chave ?? [],
      ativa: a.ativa ?? true,
    }
    if (e.simular) return { simulado: true, entidade: 'faq', acao: 'criar', id: null, antes: null, depois: { ...depois } }

    const ultima = await prisma.companyFaq.findFirst({
      where: { companyId },
      orderBy: { orderPosition: 'desc' },
      select: { orderPosition: true },
    })
    const { faq, mudanca } = await prisma.$transaction(async (tx) => {
      const faq = await tx.companyFaq.create({
        data: {
          companyId,
          question: depois.pergunta,
          answer: depois.resposta,
          category: depois.categoria,
          keywords: depois.palavrasChave,
          isActive: depois.ativa,
          orderPosition: (ultima?.orderPosition ?? -1) + 1,
        },
      })
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'faq', entityId: faq.id, action: 'criar', after: json(depois), reason: e.motivo },
      })
      return { faq, mudanca }
    })
    await indexFaq(companyId, faq)
    return { simulado: false, entidade: 'faq', acao: 'criar', id: faq.id, antes: null, depois: { ...depois }, alteracaoId: mudanca.id, versao: versaoDe(faq.updatedAt) }
  }

  const atual = await faqNaVersao(companyId, a.id, a.versao)
  const antes = fotoFaq(atual)

  if (a.acao === 'apagar') {
    if (e.simular) return { simulado: true, entidade: 'faq', acao: 'apagar', id: atual.id, antes: { ...antes }, depois: null }
    const mudanca = await prisma.$transaction(async (tx) => {
      const apagados = await tx.companyFaq.deleteMany({ where: { id: atual.id, companyId, updatedAt: atual.updatedAt } })
      if (apagados.count === 0) throw new ErroConfig('A pergunta mudou enquanto a alteração era gravada. Leia de novo.', 409)
      return tx.configChange.create({
        data: { companyId, entity: 'faq', entityId: atual.id, action: 'apagar', before: json(antes), reason: e.motivo },
      })
    })
    await unindexFaq(companyId, atual.id)
    return { simulado: false, entidade: 'faq', acao: 'apagar', id: atual.id, antes: { ...antes }, depois: null, alteracaoId: mudanca.id }
  }

  const depois: FotoFaq = {
    pergunta: a.pergunta ?? antes.pergunta,
    resposta: a.resposta ?? antes.resposta,
    categoria: a.categoria !== undefined ? a.categoria : antes.categoria,
    palavrasChave: a.palavras_chave ?? antes.palavrasChave,
    ativa: a.ativa ?? antes.ativa,
  }
  if (iguais(antes, depois)) throw new ErroConfig('Os valores enviados são iguais aos atuais. Nada foi alterado.')
  if (e.simular) return { simulado: true, entidade: 'faq', acao: 'editar', id: atual.id, antes: { ...antes }, depois: { ...depois } }

  const { faq, mudanca } = await gravarFaq(companyId, atual, depois, 'editar', e.motivo)
  await indexFaq(companyId, faq)
  return { simulado: false, entidade: 'faq', acao: 'editar', id: faq.id, antes: { ...antes }, depois: { ...depois }, alteracaoId: mudanca.id, versao: versaoDe(faq.updatedAt) }
}

/** Grava a foto `depois` num FAQ que ainda esta como foi lido, com a ConfigChange. */
async function gravarFaq(companyId: string, atual: CompanyFaq, depois: FotoFaq, acao: string, motivo: string) {
  return prisma.$transaction(async (tx) => {
    const n = await tx.companyFaq.updateMany({
      where: { id: atual.id, companyId, updatedAt: atual.updatedAt },
      data: {
        question: depois.pergunta,
        answer: depois.resposta,
        category: depois.categoria,
        keywords: depois.palavrasChave,
        isActive: depois.ativa,
      },
    })
    if (n.count === 0) throw new ErroConfig('A pergunta mudou enquanto a alteração era gravada. Leia de novo.', 409)
    const faq = await tx.companyFaq.findFirstOrThrow({ where: { id: atual.id, companyId } })
    const mudanca = await tx.configChange.create({
      data: { companyId, entity: 'faq', entityId: atual.id, action: acao, before: json(fotoFaq(atual)), after: json(depois), reason: motivo },
    })
    return { faq, mudanca }
  })
}

// ─── Regras de encaminhamento ────────────────────────────────────────────

/**
 * Campos de uma regra, com o nome do MCP e para que serve. A tela de Regras
 * (CRM > Regras) usa os mesmos campos; os limites vem de camposDaRegra.
 */
export const GUIA_REGRA: { nome: string; campo: keyof HandoffRule; explicacao: string }[] = [
  { nome: 'nome', campo: 'name', explicacao: 'Nome da categoria (aparece no CRM e no aviso). 2 a 60 caracteres. Ex.: "Casamento".' },
  { nome: 'etiqueta', campo: 'tag', explicacao: 'Etiqueta aplicada na conversa (filtro em Atendimentos). 2 a 60 caracteres.' },
  { nome: 'quando_usar', campo: 'trigger', explicacao: 'GATILHO: quando a IA usa esta regra, em linguagem natural. Seja específico. 10 a 1000 caracteres.' },
  { nome: 'quando_nao_usar', campo: 'notWhen', explicacao: 'NÃO-GATILHO: o que parece, mas não é (evita encaminhar errado). Ex.: "Reserva de mesa para aniversário sem estrutura é reserva normal". Até 1000.' },
  { nome: 'exemplos', campo: 'examples', explicacao: 'Frases de cliente que disparam a regra (até 10, 200 caracteres cada).' },
  { nome: 'dados_a_coletar', campo: 'collectFields', explicacao: 'O que a IA pede antes de encaminhar (até 8, 60 caracteres cada). Vai numa mensagem só, em lista numerada; depois ela pede só o que faltar.' },
  { nome: 'frase_pedido_dados', campo: 'askMessage', explicacao: 'Frase que abre o pedido de dados, antes da lista, no tom da casa (vazio = a padrão). Até 500.' },
  { nome: 'caminho', campo: 'flowMode', explicacao: '"coletar" = pede os dados direto. "apresentar" = manda primeiro a apresentação (texto e, se houver, fotos) e depois pede os dados.' },
  { nome: 'apresentacao', campo: 'introMessage', explicacao: 'Texto enviado antes das perguntas no caminho "apresentar". Vai exatamente como escrito. Até 1000.' },
  { nome: 'fotos', campo: 'introImages', explicacao: 'Fotos da apresentação (até 5, endereços https). Só no caminho "apresentar"; sem fotos, vai só o texto.' },
  { nome: 'resposta_final', campo: 'responseMessage', explicacao: 'O que a IA diz ao cliente depois de encaminhar, com a identidade da casa. Variáveis: {nome}, {resumo}, {restaurante}. Até 1000.' },
  { nome: 'jeito_resposta_final', campo: 'responseMode', explicacao: '"exato" = envia a resposta final como está. "adaptar" = a IA adapta ao contexto da conversa.' },
  { nome: 'pausar_ia', campo: 'pauseAi', explicacao: 'true = depois de encaminhar, a conversa fica com a equipe e a IA para de responder esse cliente.' },
  { nome: 'numeros_aviso', campo: 'notifyPhones', explicacao: 'Números avisados no WhatsApp só nesta categoria, além dos números do funil. DDD + número (até 20).' },
  { nome: 'ativa', campo: 'isActive', explicacao: 'Liga ou desliga a regra (desligada, a IA não usa).' },
]

/**
 * Comercial (SDR): o funil 'eventos' e o de Oportunidades (cada regra e um
 * especialista que recebe o lead qualificado). Mesmos campos; so mudam os
 * exemplos e as variaveis da explicacao.
 */
const GUIA_REGRA_COMERCIAL: Partial<Record<string, string>> = {
  nome: 'Nome da categoria (no funil de Oportunidades, o especialista ou a equipe que recebe o lead). 2 a 60 caracteres. Ex.: "Especialista em planos empresariais".',
  quando_nao_usar:
    'NÃO-GATILHO: o que parece, mas não é (evita encaminhar errado). Ex.: "Cliente atual pedindo suporte vai para atendimento humano". Até 1000.',
  exemplos: 'Frases de lead que disparam a regra (até 10, 200 caracteres cada).',
  dados_a_coletar:
    'Dados para o especialista (até 8, 60 caracteres cada). No funil de Oportunidades são pedidos só depois da qualificação, numa mensagem só, em lista numerada. As perguntas de qualificação ficam em alterar_qualificacao, não aqui.',
  frase_pedido_dados: 'Frase que abre o pedido de dados, antes da lista, no tom da empresa (vazio = a padrão). Até 500.',
  caminho:
    '"coletar" = sem apresentação. "apresentar" = logo depois do interesse, a IA manda a apresentação da oferta (texto e, se houver, fotos) e segue com a qualificação.',
  resposta_final: 'O que a IA diz ao lead depois de encaminhar, com a identidade da empresa. Variáveis: {nome}, {resumo}, {empresa}. Até 1000.',
  pausar_ia: 'true = depois de encaminhar, a conversa fica com o especialista/equipe e a IA para de responder esse lead.',
}

function guiaDoTipo(tipo: TipoNegocio) {
  return GUIA_REGRA.map(({ nome, explicacao }) => ({
    nome,
    explicacao: (tipo === 'comercial' && GUIA_REGRA_COMERCIAL[nome]) || explicacao,
  }))
}

/** Campos de regra pelo nome do MCP, com a validacao da tela. */
const camposRegraMcp = {
  nome: camposDaRegra.name,
  etiqueta: camposDaRegra.tag,
  quando_usar: camposDaRegra.trigger,
  quando_nao_usar: camposDaRegra.notWhen,
  exemplos: camposDaRegra.examples,
  dados_a_coletar: camposDaRegra.collectFields,
  frase_pedido_dados: camposDaRegra.askMessage,
  caminho: camposDaRegra.flowMode,
  apresentacao: camposDaRegra.introMessage,
  fotos: camposDaRegra.introImages,
  resposta_final: camposDaRegra.responseMessage,
  jeito_resposta_final: camposDaRegra.responseMode,
  pausar_ia: camposDaRegra.pauseAi,
  numeros_aviso: telefonesSchema,
  ativa: camposDaRegra.isActive,
}
type CamposRegraMcp = { [K in keyof typeof camposRegraMcp]?: z.output<(typeof camposRegraMcp)[K]> }

const opcionais = Object.fromEntries(Object.entries(camposRegraMcp).map(([k, s]) => [k, s.optional()])) as {
  [K in keyof typeof camposRegraMcp]: z.ZodOptional<(typeof camposRegraMcp)[K]>
}

export const alterarRegraSchema = z.object({
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  alteracao: z.discriminatedUnion('acao', [
    z.object({
      acao: z.literal('criar'),
      funil: z.enum(['eventos', 'atendimento']),
      ...opcionais,
      nome: camposRegraMcp.nome,
      etiqueta: camposRegraMcp.etiqueta,
      quando_usar: camposRegraMcp.quando_usar,
    }),
    z.object({ acao: z.literal('editar'), id: z.string().uuid(), versao: z.string().min(10).max(40), ...opcionais }),
    z.object({ acao: z.literal('apagar'), id: z.string().uuid(), versao: z.string().min(10).max(40) }),
  ]),
})
export type EntradaRegra = z.infer<typeof alterarRegraSchema>

/** Regra no formato do MCP (nomes em portugues), sem id e versao. */
export function fotoRegra(r: HandoffRule): Record<string, unknown> {
  const foto: Record<string, unknown> = { funil: r.funnel, chave: r.key, automatica: r.isSystem }
  for (const g of GUIA_REGRA) foto[g.nome] = r[g.campo]
  return foto
}

/** Dados do Prisma a partir dos campos do MCP (so os enviados; so colunas simples). */
function dadosDaRegra(c: CamposRegraMcp): Prisma.HandoffRuleUpdateManyMutationInput {
  const d: Record<string, unknown> = {}
  for (const g of GUIA_REGRA) {
    const v = (c as Record<string, unknown>)[g.nome]
    if (v !== undefined) d[g.campo] = v
  }
  return d as Prisma.HandoffRuleUpdateManyMutationInput
}

/** Regra automatica (falha da IA): o texto e do sistema. */
const EDITAVEIS_NA_AUTOMATICA = new Set(['ativa', 'etiqueta', 'numeros_aviso'])

function conferirCaminho(foto: Record<string, unknown>) {
  if (foto.caminho === 'apresentar' && !String(foto.apresentacao ?? '').trim()) {
    throw new ErroConfig('No caminho "apresentar" a apresentação é obrigatória (é o que vai antes das perguntas). Preencha "apresentacao" ou use o caminho "coletar".')
  }
}

export async function listarRegrasMcp(companyId: string) {
  const [regras, avisos, empresa] = await Promise.all([
    listarRegras(companyId),
    prisma.handoffNotify.findMany({
      where: { companyId },
      select: { funnel: true, enabled: true, phones: true, inbox: { select: { displayName: true, instanceName: true } } },
    }),
    prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } }),
  ])
  const negocio = tipoNegocio(empresa?.settings)
  const funis = funisDoTipo(negocio)
  return {
    /** Tipo de negocio (os rotulos dos funis mudam; as chaves 'eventos'/'atendimento' nao). */
    negocio,
    negocioRotulo: rotuloDoTipo(negocio),
    funis: { eventos: funis.eventos.label, atendimento: funis.atendimento.label },
    regras: regras.map((r) => ({ id: r.id, versao: versaoDe(r.updatedAt), ...fotoRegra(r) })),
    avisosDoFunil: avisos.map((a) => ({
      funil: a.funnel,
      ligado: a.enabled,
      numeros: a.phones,
      enviadoPor: a.inbox ? a.inbox.displayName || a.inbox.instanceName : null,
    })),
    guia: guiaDoTipo(negocio),
  }
}

async function regraNaVersao(companyId: string, id: string, versao: string): Promise<HandoffRule> {
  const regra = await prisma.handoffRule.findFirst({ where: { id, companyId } })
  if (!regra) throw new ErroConfig('Regra não encontrada neste restaurante. Use listar_regras.', 404)
  if (versaoDe(regra.updatedAt) !== versao) {
    throw new ErroConfig('Esta regra mudou depois da sua leitura. Leia de novo e refaça em cima da versão atual.', 409)
  }
  return regra
}

/** Chave unica no restaurante (a IA escolhe a regra por ela): nome + sufixo se repetir. */
async function chaveLivre(companyId: string, nome: string, preferida?: string): Promise<string> {
  const base = preferida || chaveDaRegra(nome)
  const usadas = new Set(
    (await prisma.handoffRule.findMany({ where: { companyId, key: { startsWith: base } }, select: { key: true } })).map((r) => r.key)
  )
  let key = base
  for (let i = 2; usadas.has(key); i++) key = `${base}_${i}`
  return key
}

export async function alterarRegra(companyId: string, e: EntradaRegra): Promise<ResultadoAlteracao> {
  const a = e.alteracao

  if (a.acao === 'criar') {
    // Mesmos padroes da tela (POST /api/solicitacoes/regras).
    const campos: CamposRegraMcp = {
      quando_nao_usar: '',
      exemplos: [],
      dados_a_coletar: [],
      frase_pedido_dados: '',
      caminho: 'coletar',
      apresentacao: '',
      fotos: [],
      resposta_final: '',
      jeito_resposta_final: 'adaptar',
      pausar_ia: true,
      numeros_aviso: [],
      ativa: true,
      ...Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)),
    }
    const previa: Record<string, unknown> = { funil: a.funil, automatica: false }
    for (const g of GUIA_REGRA) previa[g.nome] = (campos as Record<string, unknown>)[g.nome]
    conferirCaminho(previa)
    if (e.simular) return { simulado: true, entidade: 'regra', acao: 'criar', id: null, antes: null, depois: previa }

    const key = await chaveLivre(companyId, a.nome)
    const ultima = await prisma.handoffRule.findFirst({
      where: { companyId, funnel: a.funil },
      select: { sortOrder: true },
      orderBy: { sortOrder: 'desc' },
    })
    const { regra, mudanca } = await prisma.$transaction(async (tx) => {
      const regra = await tx.handoffRule.create({
        data: {
          companyId,
          funnel: a.funil,
          key,
          sortOrder: (ultima?.sortOrder ?? 0) + 1,
          ...(dadosDaRegra(campos) as Record<string, unknown>),
        } as Prisma.HandoffRuleUncheckedCreateInput,
      })
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'regra', entityId: regra.id, action: 'criar', after: json(fotoRegra(regra)), reason: e.motivo },
      })
      return { regra, mudanca }
    })
    limparCacheEquipe(companyId)
    return { simulado: false, entidade: 'regra', acao: 'criar', id: regra.id, antes: null, depois: fotoRegra(regra), alteracaoId: mudanca.id, versao: versaoDe(regra.updatedAt) }
  }

  const atual = await regraNaVersao(companyId, a.id, a.versao)
  const antes = fotoRegra(atual)

  if (a.acao === 'apagar') {
    if (atual.isSystem) {
      throw new ErroConfig('A regra automática (falha da IA) não pode ser apagada; desligue com ativa=false se não quiser usar.', 409)
    }
    if (e.simular) return { simulado: true, entidade: 'regra', acao: 'apagar', id: atual.id, antes, depois: null }
    const mudanca = await prisma.$transaction(async (tx) => {
      const n = await tx.handoffRule.deleteMany({ where: { id: atual.id, companyId, updatedAt: atual.updatedAt } })
      if (n.count === 0) throw new ErroConfig('A regra mudou enquanto a alteração era gravada. Leia de novo.', 409)
      return tx.configChange.create({
        data: { companyId, entity: 'regra', entityId: atual.id, action: 'apagar', before: json(antes), reason: e.motivo },
      })
    })
    limparCacheEquipe(companyId)
    return { simulado: false, entidade: 'regra', acao: 'apagar', id: atual.id, antes, depois: null, alteracaoId: mudanca.id }
  }

  const { acao: _acao, id: _id, versao: _versao, ...pedidos } = a
  const enviados = Object.fromEntries(Object.entries(pedidos).filter(([, v]) => v !== undefined)) as CamposRegraMcp
  if (atual.isSystem) {
    const fora = Object.keys(enviados).filter((k) => !EDITAVEIS_NA_AUTOMATICA.has(k))
    if (fora.length) {
      throw new ErroConfig(`Regra automática (falha da IA): o texto é do sistema. Dá para mudar só ativa, etiqueta e numeros_aviso (recusado: ${fora.join(', ')}).`)
    }
  }
  const depois = { ...antes, ...enviados }
  conferirCaminho(depois)
  if (iguais(antes, depois)) throw new ErroConfig('Os valores enviados são iguais aos atuais. Nada foi alterado.')
  if (e.simular) return { simulado: true, entidade: 'regra', acao: 'editar', id: atual.id, antes, depois }

  const { regra, mudanca } = await gravarRegra(companyId, atual, dadosDaRegra(enviados), 'editar', e.motivo)
  if (enviados.numeros_aviso !== undefined) limparCacheEquipe(companyId)
  return { simulado: false, entidade: 'regra', acao: 'editar', id: regra.id, antes, depois: fotoRegra(regra), alteracaoId: mudanca.id, versao: versaoDe(regra.updatedAt) }
}

async function gravarRegra(companyId: string, atual: HandoffRule, dados: Prisma.HandoffRuleUpdateManyMutationInput, acao: string, motivo: string) {
  return prisma.$transaction(async (tx) => {
    const n = await tx.handoffRule.updateMany({
      where: { id: atual.id, companyId, updatedAt: atual.updatedAt },
      data: dados,
    })
    if (n.count === 0) throw new ErroConfig('A regra mudou enquanto a alteração era gravada. Leia de novo.', 409)
    const regra = await tx.handoffRule.findFirstOrThrow({ where: { id: atual.id, companyId } })
    const mudanca = await tx.configChange.create({
      data: { companyId, entity: 'regra', entityId: atual.id, action: acao, before: json(fotoRegra(atual)), after: json(fotoRegra(regra)), reason: motivo },
    })
    return { regra, mudanca }
  })
}

// ─── Ferramentas ──────────────────────────────────────────────────────────

const MODO_EXPLICADO: Record<string, string> = {
  function_calls: 'ferramentas do CRM (integrações ligadas para o restaurante)',
  mcp: 'servidor MCP (ex.: Reserve Maya): as ferramentas de reserva vêm do servidor',
  none: 'sem ferramentas externas: só as nativas',
}

/** Comercial: a chave da tela que liga as 4 ferramentas do funil de uma vez. */
const FUNIL_COMERCIAL_NA_LISTA = {
  rotulo: ROTULO_FUNIL_COMERCIAL,
  oQueFaz:
    'Liga o funil de Oportunidades: a IA registra o interesse, grava a qualificação, encaminha o lead qualificado ao especialista e marca quem está fora do perfil.',
}

/** Chaves nativas ligadas como aparecem na tela (Comercial: o funil e uma chave so). */
function nativasLigadas(settings: unknown, negocio: TipoNegocio): string[] {
  return negocio === 'comercial' ? nativasEscolhidasComercial(settings) : enabledNativeNames(settings)
}

/** Chaves que existem no tipo de negocio. */
function nativasDoTipo(negocio: TipoNegocio): string[] {
  return negocio === 'comercial' ? NATIVAS_COMERCIAIS_TELA : NATIVE_TOOL_NAMES
}

function nativasNaLista(negocio: TipoNegocio, ligadas: string[]) {
  if (negocio !== 'comercial') {
    return NATIVE_TOOLS.map((t) => ({ nome: t.name, rotulo: t.label, oQueFaz: t.help, ligada: ligadas.includes(t.name) }))
  }
  return NATIVAS_COMERCIAIS_TELA.map((nome) => {
    if (nome === CHAVE_FUNIL_COMERCIAL) return { nome, ...FUNIL_COMERCIAL_NA_LISTA, ligada: ligadas.includes(nome) }
    const t = getNativeTool(nome, 'comercial')
    return { nome, rotulo: t?.label ?? nome, oQueFaz: t?.help ?? '', ligada: ligadas.includes(nome) }
  })
}

export async function listarFerramentas(companyId: string, agentId: string | null) {
  const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
  const negocio = tipoNegocio(empresa?.settings)
  const ligadas = nativasLigadas(empresa?.settings, negocio)
  const agente = agentId
    ? await prisma.aiAgent.findFirst({ where: { id: agentId, companyId }, select: { id: true, name: true, toolMode: true } })
    : null
  if (agentId && !agente) throw new ErroConfig('Agente não encontrado neste restaurante. Use listar_agentes.', 404)

  const recebe = await listCompanyTools(companyId, { agentId: agente?.id ?? null })
  return {
    versao: [...ligadas].sort().join(','),
    negocio,
    negocioRotulo: rotuloDoTipo(negocio),
    nativas: nativasNaLista(negocio, ligadas),
    ...(agente
      ? { agente: { id: agente.id, nome: agente.name, modo: modoDe(agente.toolMode), modoExplicado: MODO_EXPLICADO[modoDe(agente.toolMode)] } }
      : {}),
    /** O que a IA desse WhatsApp recebe de fato (nativas ligadas + integrações do modo). */
    iaRecebe: recebe.map((t) => ({ nome: t.name, rotulo: t.label, origem: t.source, alteraDados: t.isWrite })),
  }
}

export const alterarFerramentasSchema = z.object({
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  versao: z.string().max(500),
  // A lista valida depende do tipo de negocio: conferida em alterarFerramentas.
  ligar: z.array(z.string().refine((n) => NATIVE_TOOL_NAMES.includes(n) || NATIVAS_COMERCIAIS_TELA.includes(n), 'Ferramenta nativa desconhecida')).max(20).default([]),
  desligar: z.array(z.string().refine((n) => NATIVE_TOOL_NAMES.includes(n) || NATIVAS_COMERCIAIS_TELA.includes(n), 'Ferramenta nativa desconhecida')).max(20).default([]),
})
export type EntradaFerramentas = z.infer<typeof alterarFerramentasSchema>

export async function alterarFerramentas(companyId: string, e: EntradaFerramentas): Promise<ResultadoAlteracao> {
  const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
  if (!empresa) throw new ErroConfig('Restaurante não encontrado.', 404)
  const negocio = tipoNegocio(empresa.settings)
  const validas = nativasDoTipo(negocio)
  const fora = [...e.ligar, ...e.desligar].filter((n) => !validas.includes(n))
  if (fora.length) {
    throw new ErroConfig(
      `Ferramenta nativa que não existe para ${rotuloDoTipo(negocio)}: ${fora.join(', ')}. Use: ${validas.join(', ')}.`
    )
  }
  const antesLista = nativasLigadas(empresa.settings, negocio)
  if ([...antesLista].sort().join(',') !== e.versao) {
    throw new ErroConfig('As ferramentas mudaram depois da sua leitura. Leia de novo (listar_ferramentas) e refaça.', 409)
  }
  const ambos = e.ligar.filter((n) => e.desligar.includes(n))
  if (ambos.length) throw new ErroConfig(`Ligar e desligar a mesma ferramenta não dá: ${ambos.join(', ')}.`)
  const depoisLista = validas.filter((n) => (antesLista.includes(n) || e.ligar.includes(n)) && !e.desligar.includes(n))
  if (iguais([...antesLista].sort(), [...depoisLista].sort())) {
    throw new ErroConfig('As ferramentas já estão assim. Nada foi alterado.')
  }
  const antes = { nativas: antesLista }
  const depois = { nativas: depoisLista }
  if (e.simular) return { simulado: true, entidade: 'ferramentas', acao: 'editar', id: null, antes, depois }

  const mudanca = await gravarFerramentas(companyId, empresa.settings, depoisLista, antes, 'editar', e.motivo)
  return { simulado: false, entidade: 'ferramentas', acao: 'editar', id: null, antes, depois, alteracaoId: mudanca.id, versao: [...depoisLista].sort().join(',') }
}

async function gravarFerramentas(
  companyId: string,
  settingsLidos: Prisma.JsonValue,
  lista: string[],
  antes: { nativas: string[] },
  acao: string,
  motivo: string
) {
  return prisma.$transaction(async (tx) => {
    // Mescla no JSON de settings mantendo as outras chaves (igual a tela de Integracoes).
    const n = await tx.company.updateMany({
      where: { id: companyId, settings: settingsIguais(settingsLidos) },
      data: { settings: json({ ...comoRecord(settingsLidos), ai_native_tools: [...new Set(lista)] }) },
    })
    if (n.count === 0) throw new ErroConfig('As configurações do restaurante mudaram enquanto a alteração era gravada. Leia de novo.', 409)
    return tx.configChange.create({
      data: { companyId, entity: 'ferramentas', action: acao, before: json(antes), after: json({ nativas: lista }), reason: motivo },
    })
  })
}

// ─── Historico e desfazer ────────────────────────────────────────────────

export async function listarAlteracoes(companyId: string, limite = 30, entidade?: string) {
  const linhas = await prisma.configChange.findMany({
    where: { companyId, ...(entidade ? { entity: entidade } : {}) },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limite, 1), 100),
  })
  return linhas.map((c) => ({
    id: c.id,
    quando: c.createdAt.toISOString(),
    entidade: c.entity,
    acao: c.action,
    registro: c.entityId,
    motivo: c.reason,
    antes: c.before,
    depois: c.after,
    desfeitaEm: c.undoneAt?.toISOString() ?? null,
  }))
}

export const desfazerSchema = z.object({
  id: z.string().uuid(),
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
})
export type EntradaDesfazer = z.infer<typeof desfazerSchema>

const MUDOU_DEPOIS =
  'O registro mudou depois desta alteração (pela tela ou por outra alteração). Desfazer agora apagaria essa mudança: confira o estado atual e altere direto.'

/**
 * Volta uma alteracao usando o `antes` dela. So se o registro continua como a
 * alteracao deixou (senao apagaria uma mudanca feita depois). A volta tambem
 * vira uma ConfigChange ('desfazer'), e a original fica marcada como desfeita.
 */
export async function desfazerAlteracao(companyId: string, e: EntradaDesfazer): Promise<ResultadoAlteracao> {
  const c = await prisma.configChange.findFirst({ where: { id: e.id, companyId } })
  if (!c) throw new ErroConfig('Alteração não encontrada neste restaurante. Use listar_alteracoes.', 404)
  if (c.undoneAt) throw new ErroConfig('Esta alteração já foi desfeita.', 409)
  if (c.action === 'desfazer') throw new ErroConfig('Esta já é uma volta. Para refazer, faça a alteração de novo.', 409)
  // Agenda da casa (regras e categorias): a volta mora com ela (src/lib/agenda/servico.ts).
  if (c.entity === 'agenda' || c.entity === 'agenda_categoria') return desfazerDaAgenda(companyId, c, { motivo: e.motivo, simular: e.simular })

  const antes = c.before ? comoRecord(c.before) : null
  const depois = c.after ? comoRecord(c.after) : null
  const marcar = async (tx: Prisma.TransactionClient, nova: { id: string }) => {
    await tx.configChange.updateMany({ where: { id: c.id, companyId, undoneAt: null }, data: { undoneAt: new Date(), undoneById: nova.id } })
  }

  if (c.entity === 'faq') {
    if (c.action === 'apagar') {
      // Recria a pergunta apagada (com id novo).
      if (!antes) throw new ErroConfig('Sem o conteúdo anterior para recriar.', 409)
      const foto = antes as unknown as FotoFaq
      if (e.simular) return { simulado: true, entidade: 'faq', acao: 'desfazer', id: null, antes: null, depois: { ...foto } }
      const { faq, nova } = await prisma.$transaction(async (tx) => {
        const faq = await tx.companyFaq.create({
          data: { companyId, question: foto.pergunta, answer: foto.resposta, category: foto.categoria, keywords: foto.palavrasChave, isActive: foto.ativa },
        })
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'faq', entityId: faq.id, action: 'desfazer', after: json(foto), reason: e.motivo },
        })
        await marcar(tx, nova)
        return { faq, nova }
      })
      await indexFaq(companyId, faq)
      return { simulado: false, entidade: 'faq', acao: 'desfazer', id: faq.id, antes: null, depois: { ...foto }, alteracaoId: nova.id, versao: versaoDe(faq.updatedAt) }
    }

    const atual = c.entityId ? await prisma.companyFaq.findFirst({ where: { id: c.entityId, companyId } }) : null
    if (!atual) throw new ErroConfig('A pergunta já não existe (foi apagada depois). Nada a desfazer.', 409)
    if (!iguais(fotoFaq(atual), depois)) throw new ErroConfig(MUDOU_DEPOIS, 409)

    if (c.action === 'criar') {
      if (e.simular) return { simulado: true, entidade: 'faq', acao: 'desfazer', id: atual.id, antes: { ...fotoFaq(atual) }, depois: null }
      const nova = await prisma.$transaction(async (tx) => {
        const n = await tx.companyFaq.deleteMany({ where: { id: atual.id, companyId, updatedAt: atual.updatedAt } })
        if (n.count === 0) throw new ErroConfig(MUDOU_DEPOIS, 409)
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'faq', entityId: atual.id, action: 'desfazer', before: json(fotoFaq(atual)), reason: e.motivo },
        })
        await marcar(tx, nova)
        return nova
      })
      await unindexFaq(companyId, atual.id)
      return { simulado: false, entidade: 'faq', acao: 'desfazer', id: atual.id, antes: { ...fotoFaq(atual) }, depois: null, alteracaoId: nova.id }
    }

    // editar: volta o texto anterior.
    const volta = antes as unknown as FotoFaq
    if (e.simular) return { simulado: true, entidade: 'faq', acao: 'desfazer', id: atual.id, antes: { ...fotoFaq(atual) }, depois: { ...volta } }
    const { faq, mudanca } = await prisma.$transaction(async (tx) => {
      const n = await tx.companyFaq.updateMany({
        where: { id: atual.id, companyId, updatedAt: atual.updatedAt },
        data: { question: volta.pergunta, answer: volta.resposta, category: volta.categoria, keywords: volta.palavrasChave, isActive: volta.ativa },
      })
      if (n.count === 0) throw new ErroConfig(MUDOU_DEPOIS, 409)
      const faq = await tx.companyFaq.findFirstOrThrow({ where: { id: atual.id, companyId } })
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'faq', entityId: atual.id, action: 'desfazer', before: json(fotoFaq(atual)), after: json(volta), reason: e.motivo },
      })
      await marcar(tx, mudanca)
      return { faq, mudanca }
    })
    await indexFaq(companyId, faq)
    return { simulado: false, entidade: 'faq', acao: 'desfazer', id: faq.id, antes: { ...fotoFaq(atual) }, depois: { ...volta }, alteracaoId: mudanca.id, versao: versaoDe(faq.updatedAt) }
  }

  if (c.entity === 'regra') {
    if (c.action === 'apagar') {
      if (!antes) throw new ErroConfig('Sem o conteúdo anterior para recriar.', 409)
      const funil = String(antes.funil)
      if (funil !== 'eventos' && funil !== 'atendimento') throw new ErroConfig('Funil da regra apagada inválido.', 409)
      if (e.simular) return { simulado: true, entidade: 'regra', acao: 'desfazer', id: null, antes: null, depois: antes }
      const key = await chaveLivre(companyId, String(antes.nome ?? 'regra'), String(antes.chave ?? ''))
      const { regra, nova } = await prisma.$transaction(async (tx) => {
        const regra = await tx.handoffRule.create({
          data: { companyId, funnel: funil, key, ...(dadosDaRegra(antes as CamposRegraMcp) as Record<string, unknown>) } as Prisma.HandoffRuleUncheckedCreateInput,
        })
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'regra', entityId: regra.id, action: 'desfazer', after: json(fotoRegra(regra)), reason: e.motivo },
        })
        await marcar(tx, nova)
        return { regra, nova }
      })
      limparCacheEquipe(companyId)
      return { simulado: false, entidade: 'regra', acao: 'desfazer', id: regra.id, antes: null, depois: fotoRegra(regra), alteracaoId: nova.id, versao: versaoDe(regra.updatedAt) }
    }

    const atual = c.entityId ? await prisma.handoffRule.findFirst({ where: { id: c.entityId, companyId } }) : null
    if (!atual) throw new ErroConfig('A regra já não existe (foi apagada depois). Nada a desfazer.', 409)
    if (!iguais(fotoRegra(atual), depois)) throw new ErroConfig(MUDOU_DEPOIS, 409)

    if (c.action === 'criar') {
      if (e.simular) return { simulado: true, entidade: 'regra', acao: 'desfazer', id: atual.id, antes: fotoRegra(atual), depois: null }
      const nova = await prisma.$transaction(async (tx) => {
        const n = await tx.handoffRule.deleteMany({ where: { id: atual.id, companyId, updatedAt: atual.updatedAt } })
        if (n.count === 0) throw new ErroConfig(MUDOU_DEPOIS, 409)
        const nova = await tx.configChange.create({
          data: { companyId, entity: 'regra', entityId: atual.id, action: 'desfazer', before: json(fotoRegra(atual)), reason: e.motivo },
        })
        await marcar(tx, nova)
        return nova
      })
      limparCacheEquipe(companyId)
      return { simulado: false, entidade: 'regra', acao: 'desfazer', id: atual.id, antes: fotoRegra(atual), depois: null, alteracaoId: nova.id }
    }

    if (!antes) throw new ErroConfig('Sem o conteúdo anterior para voltar.', 409)
    if (e.simular) return { simulado: true, entidade: 'regra', acao: 'desfazer', id: atual.id, antes: fotoRegra(atual), depois: antes }
    const { regra, mudanca } = await prisma.$transaction(async (tx) => {
      const n = await tx.handoffRule.updateMany({
        where: { id: atual.id, companyId, updatedAt: atual.updatedAt },
        data: dadosDaRegra(antes as CamposRegraMcp),
      })
      if (n.count === 0) throw new ErroConfig(MUDOU_DEPOIS, 409)
      const regra = await tx.handoffRule.findFirstOrThrow({ where: { id: atual.id, companyId } })
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'regra', entityId: atual.id, action: 'desfazer', before: json(fotoRegra(atual)), after: json(fotoRegra(regra)), reason: e.motivo },
      })
      await marcar(tx, mudanca)
      return { regra, mudanca }
    })
    limparCacheEquipe(companyId)
    return { simulado: false, entidade: 'regra', acao: 'desfazer', id: regra.id, antes: fotoRegra(atual), depois: fotoRegra(regra), alteracaoId: mudanca.id, versao: versaoDe(regra.updatedAt) }
  }

  if (c.entity === 'ferramentas') {
    const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
    if (!empresa) throw new ErroConfig('Restaurante não encontrado.', 404)
    const negocio = tipoNegocio(empresa.settings)
    const atualLista = nativasLigadas(empresa.settings, negocio)
    const depoisLista = Array.isArray(depois?.nativas) ? (depois!.nativas as string[]) : []
    const antesLista = Array.isArray(antes?.nativas) ? (antes!.nativas as string[]) : []
    if (!iguais([...atualLista].sort(), [...depoisLista].sort())) throw new ErroConfig(MUDOU_DEPOIS, 409)
    const voltaLista = antesLista.filter((n) => nativasDoTipo(negocio).includes(n))
    if (e.simular) return { simulado: true, entidade: 'ferramentas', acao: 'desfazer', id: null, antes: { nativas: atualLista }, depois: { nativas: voltaLista } }
    const mudanca = await prisma.$transaction(async (tx) => {
      const n = await tx.company.updateMany({
        where: { id: companyId, settings: settingsIguais(empresa.settings) },
        data: { settings: json({ ...comoRecord(empresa.settings), ai_native_tools: [...new Set(voltaLista)] }) },
      })
      if (n.count === 0) throw new ErroConfig(MUDOU_DEPOIS, 409)
      const mudanca = await tx.configChange.create({
        data: { companyId, entity: 'ferramentas', action: 'desfazer', before: json({ nativas: atualLista }), after: json({ nativas: voltaLista }), reason: e.motivo },
      })
      await marcar(tx, mudanca)
      return mudanca
    })
    return { simulado: false, entidade: 'ferramentas', acao: 'desfazer', id: null, antes: { nativas: atualLista }, depois: { nativas: voltaLista }, alteracaoId: mudanca.id }
  }

  if (c.entity === 'qualificacao') {
    const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
    if (!empresa) throw new ErroConfig('Empresa não encontrada.', 404)
    if (tipoNegocio(empresa.settings) !== 'comercial') {
      throw new ErroConfig('A qualificação vale só para empresas do tipo Comercial.', 409)
    }
    const atual = lerQualificacao(empresa.settings)
    if (!depois || !iguais(atual, depois)) throw new ErroConfig(MUDOU_DEPOIS, 409)
    const volta = qualificacaoSchema.safeParse(antes)
    if (!volta.success) throw new ErroConfig('Sem o conteúdo anterior para voltar.', 409)
    if (e.simular) return { simulado: true, entidade: 'qualificacao', acao: 'desfazer', id: null, antes: { ...atual }, depois: { ...volta.data } }
    const mudanca = await gravarQualificacao(companyId, empresa.settings, atual, volta.data, 'desfazer', e.motivo, 'mcp', async (tx, nova) => {
      await marcar(tx, nova)
    })
    return {
      simulado: false,
      entidade: 'qualificacao',
      acao: 'desfazer',
      id: null,
      antes: { ...atual },
      depois: { ...volta.data },
      alteracaoId: mudanca.id,
      versao: versaoDaQualificacao(volta.data),
    }
  }

  if (c.entity === 'avaliacao') {
    const lido = await prisma.reviewSettings.findUnique({ where: { companyId } })
    const atual = fotoAvaliacao(lido)
    if (!depois || !iguais(atual, depois)) throw new ErroConfig(MUDOU_DEPOIS, 409)
    const volta = lerFotoAvaliacao(antes)
    if (!volta) throw new ErroConfig('Sem o conteúdo anterior para voltar.', 409)
    if (e.simular) return { simulado: true, entidade: 'avaliacao', acao: 'desfazer', id: null, antes: { ...atual }, depois: { ...volta } }
    const mudanca = await gravarAvaliacao(companyId, lido, atual, volta, 'desfazer', e.motivo, async (tx, nova) => {
      await marcar(tx, nova)
    })
    return { simulado: false, entidade: 'avaliacao', acao: 'desfazer', id: null, antes: { ...atual }, depois: { ...volta }, alteracaoId: mudanca.id, versao: versaoDaAvaliacao(volta) }
  }

  if (c.entity === 'personalidade') {
    const agente = c.entityId ? await agenteDaEmpresa(companyId, c.entityId) : null
    if (!agente) throw new ErroConfig('O agente desta alteração já não existe. Nada a desfazer.', 409)
    const atual = fotoPersonalidade(agente.behaviorSettings)
    if (!depois || !iguais(atual, depois)) throw new ErroConfig(MUDOU_DEPOIS, 409)
    const volta = lerFotoPersonalidade(antes)
    if (!volta) throw new ErroConfig('Sem o conteúdo anterior para voltar.', 409)
    if (e.simular) return { simulado: true, entidade: 'personalidade', acao: 'desfazer', id: agente.id, antes: { ...atual }, depois: { ...volta } }
    const mudanca = await gravarPersonalidade(companyId, agente, atual, volta, 'desfazer', e.motivo, async (tx, nova) => {
      await marcar(tx, nova)
    })
    return {
      simulado: false,
      entidade: 'personalidade',
      acao: 'desfazer',
      id: agente.id,
      antes: { ...atual },
      depois: { ...volta },
      alteracaoId: mudanca.id,
      versao: versaoDaPersonalidade(volta),
    }
  }

  throw new ErroConfig('Tipo de alteração desconhecido.', 409)
}

// ─── Personalidade do agente (v1.105) ───────────────────────────────────

/**
 * O que a alteração da Personalidade guarda (antes/depois): as escolhas do
 * painel e o "Usar emojis" antigo, que anda junto quando o emoji é escolhido
 * (o n8n e as telas antigas leem dele). null = nunca foi definido.
 */
export interface FotoPersonalidade {
  personalidade: Personalidade
  usarEmojis: boolean | null
}

export function fotoPersonalidade(behaviorSettings: unknown): FotoPersonalidade {
  const b = comoRecord(behaviorSettings)
  return {
    personalidade: limparPersonalidade(lerPersonalidade(b.personalidade) ?? {}),
    usarEmojis: typeof b.use_emojis === 'boolean' ? b.use_emojis : null,
  }
}

function lerFotoPersonalidade(v: Record<string, unknown> | null): FotoPersonalidade | null {
  if (!v) return null
  const p = personalidadeSchema.safeParse(comoRecord(v.personalidade))
  if (!p.success) return null
  return { personalidade: limparPersonalidade(p.data), usarEmojis: typeof v.usarEmojis === 'boolean' ? v.usarEmojis : null }
}

/** Marca de versão da Personalidade (o JSON não tem updatedAt próprio). */
export function versaoDaPersonalidade(f: FotoPersonalidade): string {
  return createHash('sha256').update(estavel(f)).digest('hex').slice(0, 16)
}

const selectAgentePersonalidade = { id: true, name: true, engine: true, behaviorSettings: true } satisfies Prisma.AiAgentSelect
type AgentePersonalidade = Prisma.AiAgentGetPayload<{ select: typeof selectAgentePersonalidade }>

async function agenteDaEmpresa(companyId: string, id: string): Promise<AgentePersonalidade | null> {
  return prisma.aiAgent.findFirst({ where: { id, companyId }, select: selectAgentePersonalidade })
}

/** Grava a foto nova se o behaviorSettings ainda está como foi lido, com a ConfigChange. */
async function gravarPersonalidade(
  companyId: string,
  agente: AgentePersonalidade,
  antes: FotoPersonalidade,
  depois: FotoPersonalidade,
  acao: string,
  motivo: string,
  depoisDeGravar?: (tx: Prisma.TransactionClient, nova: { id: string }) => Promise<void>
) {
  return prisma.$transaction(async (tx) => {
    const { personalidade: _antiga, use_emojis: _emojis, ...resto } = comoRecord(agente.behaviorSettings)
    void _antiga
    void _emojis
    const behaviorSettings = {
      ...resto,
      // Sem escolha nenhuma a chave sai, como na tela: o prompt volta a ser exatamente o de antes.
      ...(Object.keys(depois.personalidade).length ? { personalidade: depois.personalidade } : {}),
      ...(depois.usarEmojis !== null ? { use_emojis: depois.usarEmojis } : {}),
    }
    const n = await tx.aiAgent.updateMany({
      where: { id: agente.id, companyId, behaviorSettings: settingsIguais(agente.behaviorSettings) },
      data: { behaviorSettings: json(behaviorSettings) },
    })
    if (n.count === 0) throw new ErroConfig('A configuração do agente mudou enquanto a alteração era gravada. Leia de novo (ver_personalidade).', 409)
    const nova = await tx.configChange.create({
      data: { companyId, entity: 'personalidade', entityId: agente.id, action: acao, before: json(antes), after: json(depois), reason: motivo, origin: 'mcp' },
    })
    if (depoisDeGravar) await depoisDeGravar(tx, nova)
    return nova
  })
}

/** Campos que o MCP muda (nome do MCP -> chave da Personalidade). null = volta a "Não definir". */
const opcaoOuNada = <T extends string | number>(o: Opcao<T>[]) =>
  z.custom<T>((v) => o.some((x) => x.value === v), { message: `use um destes: ${o.map((x) => JSON.stringify(x.value)).join(', ')}` }).nullable().optional()

export const mudancasPersonalidadeSchema = z
  .object({
    formalidade: opcaoOuNada(FORMALIDADE),
    energia: opcaoOuNada(ENERGIA),
    tratamento: opcaoOuNada(TRATAMENTO),
    nome_do_cliente: opcaoOuNada(NOME_DO_CLIENTE),
    tamanho: opcaoOuNada(TAMANHO),
    mensagens: opcaoOuNada(MENSAGENS),
    fechar_com_pergunta: opcaoOuNada(FECHAR_COM_PERGUNTA),
    emojis: opcaoOuNada(EMOJIS),
    emojis_da_marca: z.string().trim().max(LIMITES.emojisDaMarca).nullable().optional(),
    proibidas: z.array(z.string().trim().min(1).max(LIMITES.proibidas.caracteres)).max(LIMITES.proibidas.itens).nullable().optional(),
    expressoes: z.array(z.string().trim().min(1).max(LIMITES.expressoes.caracteres)).max(LIMITES.expressoes.itens).nullable().optional(),
    exemplos: z
      .array(
        z.object({
          cliente: z.string().trim().min(1).max(LIMITES.exemplos.cliente),
          resposta: z.string().trim().min(1).max(LIMITES.exemplos.resposta),
        })
      )
      .max(LIMITES.exemplos.itens)
      .nullable()
      .optional(),
    postura: opcaoOuNada(POSTURA),
    insistencia: opcaoOuNada(INSISTENCIA),
    observacoes: z.string().trim().max(LIMITES.observacoes).nullable().optional(),
  })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'Informe ao menos um campo' })

export const alterarPersonalidadeSchema = z.object({
  agente_id: z.string().uuid(),
  versao: z.string().trim().min(6).max(64),
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  mudancas: mudancasPersonalidadeSchema,
})
export type EntradaPersonalidade = z.infer<typeof alterarPersonalidadeSchema>

const CHAVE_DO_MCP: Record<string, keyof Personalidade> = {
  formalidade: 'formalidade',
  energia: 'energia',
  tratamento: 'tratamento',
  nome_do_cliente: 'nomeDoCliente',
  tamanho: 'tamanho',
  mensagens: 'mensagens',
  fechar_com_pergunta: 'fecharComPergunta',
  emojis: 'emojis',
  emojis_da_marca: 'emojisDaMarca',
  proibidas: 'proibidas',
  expressoes: 'expressoes',
  exemplos: 'exemplos',
  postura: 'postura',
  insistencia: 'insistencia',
  observacoes: 'observacoes',
}

/** A Personalidade do agente para o MCP: as escolhas, o "como hoje" do modo simples e as opções. */
export async function verPersonalidade(companyId: string, agenteId: string) {
  const agente = await prisma.aiAgent.findFirst({
    where: { id: agenteId, companyId },
    select: { ...selectAgentePersonalidade, prompts: true },
  })
  if (!agente) throw new ErroConfig('Agente não encontrado neste restaurante (listar_agentes).', 404)
  const foto = fotoPersonalidade(agente.behaviorSettings)
  const opcoes = (o: Opcao<string | number>[]) => o.map((x) => ({ valor: x.value, rotulo: x.label, ...(x.dica ? { dica: x.dica } : {}) }))
  return {
    agente: { id: agente.id, nome: agente.name || 'Agente sem nome', motor: agente.engine },
    versao: versaoDaPersonalidade(foto),
    personalidade: foto.personalidade,
    usarEmojis: foto.usarEmojis,
    comoHoje: jeitoDeHoje(agente.prompts),
    opcoes: {
      formalidade: opcoes(FORMALIDADE),
      energia: opcoes(ENERGIA),
      tratamento: opcoes(TRATAMENTO),
      nome_do_cliente: opcoes(NOME_DO_CLIENTE),
      tamanho: opcoes(TAMANHO),
      mensagens: opcoes(MENSAGENS),
      fechar_com_pergunta: opcoes(FECHAR_COM_PERGUNTA),
      emojis: opcoes(EMOJIS),
      postura: opcoes(POSTURA),
      insistencia: opcoes(INSISTENCIA),
    },
    limites: LIMITES,
  }
}

/**
 * Muda só o que veio (null = volta a "Não definir"); o resto fica. Validação
 * igual à da tela (personalidadeSchema). Postura e insistência só no Comercial.
 */
export async function alterarPersonalidade(companyId: string, e: EntradaPersonalidade, negocio: TipoNegocio): Promise<ResultadoAlteracao> {
  const agente = await agenteDaEmpresa(companyId, e.agente_id)
  if (!agente) throw new ErroConfig('Agente não encontrado neste restaurante (listar_agentes).', 404)
  const antes = fotoPersonalidade(agente.behaviorSettings)
  if (e.versao !== versaoDaPersonalidade(antes)) {
    throw new ErroConfig('A Personalidade mudou depois da sua leitura. Leia de novo (ver_personalidade) e refaça.', 409)
  }
  if (negocio !== 'comercial' && (e.mudancas.postura != null || e.mudancas.insistencia != null)) {
    throw new ErroConfig('Postura e insistência são só para empresa Comercial (SDR).')
  }

  const nova: Record<string, unknown> = { ...antes.personalidade }
  for (const [nome, valor] of Object.entries(e.mudancas)) {
    if (valor === undefined) continue
    const chave = CHAVE_DO_MCP[nome]
    if (valor === null) delete nova[chave]
    else nova[chave] = valor
  }
  const validada = personalidadeSchema.safeParse(limparPersonalidade(nova as Personalidade))
  if (!validada.success) throw new ErroConfig(`Personalidade inválida: ${validada.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' | ')}`)
  const personalidade = limparPersonalidade(validada.data)
  // Como na tela: o emoji escolhido aqui leva junto o "Usar emojis" antigo (n8n e telas antigas).
  const depois: FotoPersonalidade = {
    personalidade,
    usarEmojis: personalidade.emojis ? personalidade.emojis !== 'nunca' : antes.usarEmojis,
  }
  if (iguais(antes, depois)) throw new ErroConfig('Os valores enviados são iguais aos atuais. Nada foi alterado.')
  if (e.simular) return { simulado: true, entidade: 'personalidade', acao: 'editar', id: agente.id, antes: { ...antes }, depois: { ...depois } }

  const mudanca = await gravarPersonalidade(companyId, agente, antes, depois, 'editar', e.motivo)
  return {
    simulado: false,
    entidade: 'personalidade',
    acao: 'editar',
    id: agente.id,
    antes: { ...antes },
    depois: { ...depois },
    alteracaoId: mudanca.id,
    versao: versaoDaPersonalidade(depois),
  }
}

// ─── Qualificacao do lead (Comercial) ───────────────────────────────────

/** Marca de versao da qualificacao (o JSON nao tem updatedAt proprio). */
export function versaoDaQualificacao(q: QualificacaoComercial): string {
  return createHash('sha256').update(estavel(q)).digest('hex').slice(0, 16)
}

export interface OpcoesQualificacao {
  /** Versao lida (GET). Ausente = sem conferencia (tela). */
  versao?: string
  /** true = so a previa (antes/depois), nada e gravado. */
  simular?: boolean
  motivo?: string
  /** Quem alterou: 'mcp' (Hermes) ou 'tela'. */
  origem: 'mcp' | 'tela'
}

/**
 * Grava a qualificacao (settings.comercial.qualificacao) se o settings ainda
 * esta como foi lido, junto com a ConfigChange (historico e desfazer).
 */
async function gravarQualificacao(
  companyId: string,
  settingsLidos: Prisma.JsonValue,
  antes: QualificacaoComercial,
  depois: QualificacaoComercial,
  acao: string,
  motivo: string,
  origem: 'mcp' | 'tela',
  depoisDeGravar?: (tx: Prisma.TransactionClient, nova: { id: string }) => Promise<void>
) {
  return prisma.$transaction(async (tx) => {
    const settings = comoRecord(settingsLidos)
    const comercial = { ...comoRecord(settings.comercial), qualificacao: depois }
    const n = await tx.company.updateMany({
      where: { id: companyId, settings: settingsIguais(settingsLidos) },
      data: { settings: json({ ...settings, comercial }) },
    })
    if (n.count === 0) throw new ErroConfig('As configurações da empresa mudaram enquanto a alteração era gravada. Leia de novo.', 409)
    const nova = await tx.configChange.create({
      data: { companyId, entity: 'qualificacao', action: acao, before: json(antes), after: json(depois), reason: motivo, origin: origem },
    })
    if (depoisDeGravar) await depoisDeGravar(tx, nova)
    return nova
  })
}

/**
 * Troca a qualificacao inteira (ja validada pelo qualificacaoSchema). So para
 * empresa Comercial. Com `versao`, recusa se alguem mexeu depois da leitura.
 */
export async function alterarQualificacao(
  companyId: string,
  nova: QualificacaoComercial,
  o: OpcoesQualificacao
): Promise<ResultadoAlteracao> {
  const empresa = await prisma.company.findFirst({ where: { id: companyId }, select: { settings: true } })
  if (!empresa) throw new ErroConfig('Empresa não encontrada.', 404)
  if (tipoNegocio(empresa.settings) !== 'comercial') {
    throw new ErroConfig('A qualificação vale só para empresas do tipo Comercial.', 409)
  }
  const antes = lerQualificacao(empresa.settings)
  if (o.versao && o.versao !== versaoDaQualificacao(antes)) {
    throw new ErroConfig('A qualificação mudou depois da sua leitura. Leia de novo (ver_qualificacao) e refaça.', 409)
  }
  if (o.origem === 'mcp' && iguais(antes, nova)) {
    throw new ErroConfig('Os valores enviados são iguais aos atuais. Nada foi alterado.')
  }
  if (o.simular) return { simulado: true, entidade: 'qualificacao', acao: 'editar', id: null, antes: { ...antes }, depois: { ...nova } }

  const motivo = o.motivo?.trim() || (o.origem === 'tela' ? 'Alterado pela tela (CRM › Qualificação e especialistas)' : 'Alterado pelo MCP')
  const mudanca = await gravarQualificacao(companyId, empresa.settings, antes, nova, 'editar', motivo, o.origem)
  return {
    simulado: false,
    entidade: 'qualificacao',
    acao: 'editar',
    id: null,
    antes: { ...antes },
    depois: { ...nova },
    alteracaoId: mudanca.id,
    versao: versaoDaQualificacao(nova),
  }
}

// ─── Módulo de avaliação (v1.106) ───────────────────────────────────────

/**
 * Os textos e os links do fluxo de avaliação (ReviewSettings), os mesmos da
 * tela Avaliações › Configurações e que o n8n lê em /api/evaluation-config.
 * O MCP muda só isso: ligar o módulo é do super-admin; hora do disparo,
 * conexão, espera e e-mails do resumo ficam na tela (operação).
 */
export interface FotoAvaliacao {
  saudacao: string | null
  promptFeedback: string | null
  promptCriterio: string | null
  respostaFinal: string | null
  linkGoogle: string | null
  linkTripadvisor: string | null
}

type ConfigDaAvaliacao = Prisma.ReviewSettingsGetPayload<Record<string, never>>

export function fotoAvaliacao(s: ConfigDaAvaliacao | null): FotoAvaliacao {
  return {
    saudacao: s?.greeting ?? null,
    promptFeedback: s?.prompt1 ?? null,
    promptCriterio: s?.prompt2 ?? null,
    respostaFinal: s?.promptFinal ?? null,
    linkGoogle: s?.googleUrl ?? null,
    linkTripadvisor: s?.tripadvisorUrl ?? null,
  }
}

const CAMPOS_FOTO_AVALIACAO: (keyof FotoAvaliacao)[] = ['saudacao', 'promptFeedback', 'promptCriterio', 'respostaFinal', 'linkGoogle', 'linkTripadvisor']

function lerFotoAvaliacao(v: Record<string, unknown> | null): FotoAvaliacao | null {
  if (!v) return null
  const foto = {} as FotoAvaliacao
  for (const k of CAMPOS_FOTO_AVALIACAO) foto[k] = typeof v[k] === 'string' ? (v[k] as string) : null
  return foto
}

export function versaoDaAvaliacao(f: FotoAvaliacao): string {
  return createHash('sha256').update(estavel(f)).digest('hex').slice(0, 16)
}

/** Nome do MCP -> campo da foto, com rótulo da tela e limite (os mesmos de /api/reviews/settings). */
export const CAMPOS_AVALIACAO_MCP = {
  saudacao_inicial: { foto: 'saudacao', rotulo: 'Saudação inicial', max: 2000 },
  prompt_feedback: { foto: 'promptFeedback', rotulo: 'Prompt de feedback', max: 4000 },
  prompt_criterio: { foto: 'promptCriterio', rotulo: 'Prompt de critério de resposta', max: 4000 },
  resposta_final: { foto: 'respostaFinal', rotulo: 'Resposta final ao cliente', max: 4000 },
  link_google: { foto: 'linkGoogle', rotulo: 'Link do Google', max: 2000 },
  link_tripadvisor: { foto: 'linkTripadvisor', rotulo: 'Link do TripAdvisor', max: 2000 },
} as const satisfies Record<string, { foto: keyof FotoAvaliacao; rotulo: string; max: number }>

const textoOuNada = (max: number) => z.string().max(max, `no máximo ${max} caracteres`).nullable().optional()
const linkOuNada = z
  .string()
  .max(2000)
  .refine((v) => v.trim() === '' || /^https?:\/\/\S+$/i.test(v.trim()), 'use um link completo (https://...)')
  .nullable()
  .optional()

export const alterarAvaliacaoSchema = z.object({
  versao: z.string().trim().min(6).max(64),
  motivo: z.string().trim().min(3).max(300),
  simular: z.boolean().default(true),
  confirmar_avisos: z.boolean().default(false),
  mudancas: z
    .object({
      saudacao_inicial: textoOuNada(2000),
      prompt_feedback: textoOuNada(4000),
      prompt_criterio: textoOuNada(4000),
      resposta_final: textoOuNada(4000),
      link_google: linkOuNada,
      link_tripadvisor: linkOuNada,
    })
    .strict()
    .refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'Informe ao menos um campo' }),
})
export type EntradaAvaliacao = z.infer<typeof alterarAvaliacaoSchema>

const semAcento = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

/**
 * O critério diz que o link de avaliação pública não vai para quem deu nota
 * baixa? (o texto sugerido diz: "Nunca envie o link de avaliação externa para
 * detratores"). Sem isso, a IA pode pedir avaliação no Google a um cliente
 * insatisfeito.
 */
export function criterioProtegeNotaBaixa(texto: string | null): boolean {
  if (!texto) return false
  return semAcento(texto)
    .split(/[.\n;]+/)
    .some(
      (frase) =>
        /\b(nunca|nao|jamais|so)\b/.test(frase) &&
        /(link|google|tripadvisor|avaliacao (externa|publica))/.test(frase) &&
        /(detrator|insatisfeit|nota baixa|notas baixas|negativ|0 a 6|1 a 6|abaixo de|ate 6|promotor)/.test(frase)
    )
}

/** Avisos da alteração (não bloqueiam a prévia; gravar com aviso exige confirmar_avisos). */
export function avisosDaAvaliacao(antes: FotoAvaliacao, depois: FotoAvaliacao): string[] {
  const avisos: string[] = []
  for (const { foto, rotulo } of Object.values(CAMPOS_AVALIACAO_MCP)) {
    if (antes[foto] && !depois[foto]) avisos.push(`${rotulo} fica vazio: o fluxo da avaliação vai receber esse campo em branco.`)
  }
  if (depois.promptCriterio !== antes.promptCriterio && depois.promptCriterio && !criterioProtegeNotaBaixa(depois.promptCriterio)) {
    avisos.push(
      'O critério não diz que o link do Google/TripAdvisor NÃO vai para quem deu nota baixa (ex.: "Nunca envie o link de avaliação externa para detratores"). Sem isso, a IA pode pedir avaliação pública a um cliente insatisfeito.'
    )
  }
  const host = (url: string | null) => {
    try {
      return url ? new URL(url).hostname.toLowerCase() : ''
    } catch {
      return ''
    }
  }
  if (depois.linkGoogle && depois.linkGoogle !== antes.linkGoogle && !/(google\.|g\.page|goo\.gl)/.test(host(depois.linkGoogle))) {
    avisos.push('O link do Google não parece ser do Google (confira se é o link de avaliação do perfil da casa).')
  }
  if (depois.linkTripadvisor && depois.linkTripadvisor !== antes.linkTripadvisor && !host(depois.linkTripadvisor).includes('tripadvisor')) {
    avisos.push('O link do TripAdvisor não parece ser do TripAdvisor.')
  }
  return avisos
}

/** Configuração da avaliação para o MCP: os textos e links (com versão) e o resto só para leitura. */
export async function verAvaliacao(companyId: string) {
  const s = await prisma.reviewSettings.findUnique({ where: { companyId } })
  const foto = fotoAvaliacao(s)
  const conexao = s?.inboxId
    ? await prisma.inbox.findFirst({ where: { id: s.inboxId, companyId }, select: { displayName: true, instanceName: true } })
    : null
  return {
    versao: versaoDaAvaliacao(foto),
    salva: !!s,
    ...foto,
    criterioProtegeNotaBaixa: criterioProtegeNotaBaixa(foto.promptCriterio),
    /** Só leitura (mudam na plataforma). */
    moduloLigado: s?.enabled ?? false,
    horaDoEnvio: s?.dispatchHour ?? 9,
    conexao: conexao ? conexao.displayName?.trim() || conexao.instanceName : null,
    esperaSegundos: s?.agruparSegundos ?? 10,
    resumoSemanal: s?.relatorioSemanal ?? false,
    limites: Object.fromEntries(Object.entries(CAMPOS_AVALIACAO_MCP).map(([nome, c]) => [nome, c.max])),
  }
}

/** Grava os textos e links se a configuração ainda está como foi lida, com a ConfigChange. */
async function gravarAvaliacao(
  companyId: string,
  lido: ConfigDaAvaliacao | null,
  antes: FotoAvaliacao,
  depois: FotoAvaliacao,
  acao: string,
  motivo: string,
  depoisDeGravar?: (tx: Prisma.TransactionClient, nova: { id: string }) => Promise<void>
) {
  const dados = {
    greeting: depois.saudacao,
    prompt1: depois.promptFeedback,
    prompt2: depois.promptCriterio,
    promptFinal: depois.respostaFinal,
    googleUrl: depois.linkGoogle,
    tripadvisorUrl: depois.linkTripadvisor,
  }
  return prisma.$transaction(async (tx) => {
    if (lido) {
      const n = await tx.reviewSettings.updateMany({ where: { id: lido.id, companyId, updatedAt: lido.updatedAt }, data: dados })
      if (n.count === 0) throw new ErroConfig('A configuração da avaliação mudou enquanto a alteração era gravada. Leia de novo (ver_avaliacao).', 409)
    } else {
      // Primeira vez: nasce com o módulo desligado (ligar é do super-admin).
      await tx.reviewSettings.create({ data: { companyId, ...dados } })
    }
    const nova = await tx.configChange.create({
      data: { companyId, entity: 'avaliacao', action: acao, before: json(antes), after: json(depois), reason: motivo, origin: 'mcp' },
    })
    if (depoisDeGravar) await depoisDeGravar(tx, nova)
    return nova
  })
}

/** Muda só o que veio ("" ou null limpa). Mesmos limites da tela. */
export async function alterarAvaliacao(
  companyId: string,
  e: EntradaAvaliacao
): Promise<ResultadoAlteracao & { avisos: string[] }> {
  const lido = await prisma.reviewSettings.findUnique({ where: { companyId } })
  const antes = fotoAvaliacao(lido)
  if (e.versao !== versaoDaAvaliacao(antes)) {
    throw new ErroConfig('A configuração da avaliação mudou depois da sua leitura. Leia de novo (ver_avaliacao) e refaça.', 409)
  }
  const depois: FotoAvaliacao = { ...antes }
  for (const [nome, valor] of Object.entries(e.mudancas)) {
    if (valor === undefined) continue
    const campo = CAMPOS_AVALIACAO_MCP[nome as keyof typeof CAMPOS_AVALIACAO_MCP].foto
    // Como na tela: texto em branco vira vazio (null); link sem espaço nas pontas.
    depois[campo] = valor === null || valor.trim() === '' ? null : campo.startsWith('link') ? valor.trim() : valor
  }
  if (iguais(antes, depois)) throw new ErroConfig('Os valores enviados são iguais aos atuais. Nada foi alterado.')
  const avisos = avisosDaAvaliacao(antes, depois)
  if (e.simular) return { simulado: true, entidade: 'avaliacao', acao: 'editar', id: null, antes: { ...antes }, depois: { ...depois }, avisos }
  if (avisos.length && !e.confirmar_avisos) {
    throw new ErroConfig(
      `Nada foi gravado. Avisos: ${avisos.join(' | ')} Mostre os avisos ao André; se estiver certo assim, repita com confirmar_avisos=true.`
    )
  }
  const mudanca = await gravarAvaliacao(companyId, lido, antes, depois, 'editar', e.motivo)
  return {
    simulado: false,
    entidade: 'avaliacao',
    acao: 'editar',
    id: null,
    antes: { ...antes },
    depois: { ...depois },
    alteracaoId: mudanca.id,
    versao: versaoDaAvaliacao(depois),
    avisos,
  }
}
