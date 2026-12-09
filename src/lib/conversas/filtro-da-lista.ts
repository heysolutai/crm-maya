import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { MOTIVOS } from '@/lib/ai/motivos'
import { motivoIaNaoAtende } from '@/lib/ai/so-um-numero'
import { ESTADOS_ATENDIMENTO, quemAtende, type DadosDoAtendimento, type EstadoAtendimento, type IaDaConexao } from './atendimento'

/**
 * Filtros da lista de conversas (GET /api/conversations) e da contagem por
 * "quem atende" (GET /api/conversations/atendimento): as duas rotas montam o
 * filtro aqui, então a contagem bate com a lista.
 */

const conversationStatusEnum = z.enum(['active', 'pending', 'closed'])

/** Data aceita na query: ISO completo ou YYYY-MM-DD. */
const queryDate = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: 'Data invalida' })

// Query string vazia ("?status=") vale como ausente. O .optional() de fora e
// necessario no zod v4: sem ele o preprocess rejeita a chave ausente.
const optionalParam = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional()).optional()

export const listQuerySchema = z.object({
  /** 'open' = em aberto (ativas + pendentes): tudo que nao foi encerrado. */
  status: optionalParam(z.union([conversationStatusEnum, z.literal('open')])),
  /** v1.112: quem atende agora (ia, aguardando, equipe, avaliacao, encerrada). */
  atendimento: optionalParam(z.enum(ESTADOS_ATENDIMENTO as [EstadoAtendimento, ...EstadoAtendimento[]])),
  aiHandled: optionalParam(z.enum(['true', 'false'])),
  /** true = so conversas cujo cliente esta com a IA pausada AGORA. */
  aiPaused: optionalParam(z.enum(['true', 'false'])),
  startDate: optionalParam(queryDate),
  endDate: optionalParam(queryDate),
  assignedTo: optionalParam(z.string().uuid()),
  departmentId: optionalParam(z.string().uuid()),
  inboxId: optionalParam(z.string().uuid()),
  /** Nome (first/last/full) ou telefone (so digitos). */
  search: optionalParam(z.string().trim().max(100)),
  /** Repetivel (?tag=a&tag=b): conversa com QUALQUER uma delas. */
  tag: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  limit: z.coerce.number().int().min(1).max(1000).catch(100),
  offset: z.coerce.number().int().min(0).catch(0),
})
export type ListQuery = z.infer<typeof listQuerySchema>

export function lerQueryDaLista(sp: URLSearchParams) {
  return listQuerySchema.safeParse({
    status: sp.get('status'),
    atendimento: sp.get('atendimento'),
    aiHandled: sp.get('aiHandled'),
    aiPaused: sp.get('aiPaused'),
    startDate: sp.get('startDate'),
    endDate: sp.get('endDate'),
    assignedTo: sp.get('assignedTo'),
    departmentId: sp.get('departmentId'),
    inboxId: sp.get('inboxId') || sp.get('whatsappInstanceId'),
    search: sp.get('search'),
    tag: sp.getAll('tag').filter((t) => t.trim() !== ''),
    limit: sp.get('limit') ?? undefined,
    offset: sp.get('offset') ?? undefined,
  })
}

/** Busca server-side: nome (cada palavra) OU telefone pelos digitos. */
function buildSearchFilter(term: string): Prisma.ClientWhereInput | null {
  const texto = term.trim()
  if (!texto) return null

  const palavras = texto.split(/\s+/).filter(Boolean).slice(0, 5)
  const porNome: Prisma.ClientWhereInput = {
    AND: palavras.map((p) => ({
      OR: [
        { firstName: { contains: p, mode: 'insensitive' as const } },
        { lastName: { contains: p, mode: 'insensitive' as const } },
        { fullName: { contains: p, mode: 'insensitive' as const } },
      ],
    })),
  }

  const or: Prisma.ClientWhereInput[] = [porNome]
  // Telefone e gravado so com digitos: "(11) 99999-1234" vira "11999991234".
  // Abaixo de 4 digitos casaria metade da base.
  const digitos = texto.replace(/\D/g, '')
  if (digitos.length >= 4) or.push({ phone: { contains: digitos } })

  return { OR: or }
}

/** Cliente com a IA pausada agora (mesma regra do isAiPausedNow). */
const clientePausadoAgora = (agora: Date): Prisma.ConversationWhereInput => ({
  client: { aiPaused: true, OR: [{ aiPausedUntil: null }, { aiPausedUntil: { gt: agora } }] },
})
const semAvaliacaoAtiva: Prisma.ConversationWhereInput = { OR: [{ evaluationStatus: null }, { evaluationStatus: { not: 'ativa' } }] }

/**
 * Pré-filtro no banco para cada "quem atende": pega um conjunto um pouco maior
 * (as regras finas, como números de teste e quem pausou, ficam para
 * filtrarPeloAtendimento), sem deixar de fora nenhuma que pertence ao estado.
 */
export function prefiltroDoAtendimento(estado: EstadoAtendimento, agora: Date = new Date()): Prisma.ConversationWhereInput {
  const aberta: Prisma.ConversationWhereInput = { status: { not: 'closed' } }
  switch (estado) {
    case 'encerrada':
      return { status: 'closed' }
    case 'avaliacao':
      return { AND: [aberta, { evaluationStatus: 'ativa' }] }
    case 'equipe':
      return { AND: [aberta, semAvaliacaoAtiva, { OR: [{ transferredTo: { not: null } }, clientePausadoAgora(agora)] }] }
    case 'aguardando':
      return {
        AND: [
          aberta,
          semAvaliacaoAtiva,
          { transferredTo: null },
          {
            OR: [
              clientePausadoAgora(agora),
              { inboxId: null },
              { inbox: { aiAgentId: null } },
              { inbox: { aiAgent: { isActive: false } } },
              { inbox: { aiAgent: { onlyPhone: { not: null } } } },
            ],
          },
        ],
      }
    case 'ia':
      return {
        AND: [aberta, semAvaliacaoAtiva, { transferredTo: null }, { NOT: clientePausadoAgora(agora) }, { inbox: { aiAgent: { isActive: true } } }],
      }
  }
}

/**
 * O filtro da lista (tudo menos a paginação). `semStatus` tira o status e o
 * "quem atende" (a contagem conta todos os estados com os outros filtros).
 */
export async function montarFiltroDaLista(
  q: ListQuery,
  auth: { companyId: string; agentId?: string | null; isSuperAdmin?: boolean },
  opcoes: { semStatus?: boolean } = {}
): Promise<Prisma.ConversationWhereInput> {
  const where: Prisma.ConversationWhereInput = { companyId: auth.companyId }
  // Filtros de cliente (busca, IA pausada) entram em AND: cada um e um
  // filtro de relacao proprio e nao podem sobrescrever um ao outro.
  const and: Prisma.ConversationWhereInput[] = []

  if (!opcoes.semStatus) {
    if (q.status === 'open') where.status = { not: 'closed' }
    else if (q.status) where.status = q.status
    if (q.atendimento) and.push(prefiltroDoAtendimento(q.atendimento))
  }
  if (q.aiHandled) where.aiHandled = q.aiHandled === 'true'
  if (q.startDate || q.endDate) {
    const periodo = {
      ...(q.startDate ? { gte: new Date(q.startDate) } : {}),
      ...(q.endDate ? { lte: new Date(q.endDate) } : {}),
    }
    // Inicio da conversa: startedAt quando gravado. As abertas pelo webhook
    // do WhatsApp ficavam sem startedAt (so createdAt) e sumiam do filtro.
    and.push({ OR: [{ startedAt: periodo }, { startedAt: null, createdAt: periodo }] })
  }
  if (q.assignedTo) where.transferredTo = q.assignedTo
  if (q.departmentId) where.departmentId = q.departmentId
  if (q.inboxId) where.inboxId = q.inboxId
  if (q.tag && q.tag.length > 0) where.tags = { hasSome: q.tag }

  if (q.search) {
    const filtro = buildSearchFilter(q.search)
    if (filtro) and.push({ client: filtro })
  }

  // Mesma regra do isAiPausedNow: pausada e com prazo no futuro (ou sem prazo).
  if (q.aiPaused === 'true') and.push(clientePausadoAgora(new Date()))

  if (and.length > 0) where.AND = and

  // Visibilidade por membership de inbox (regra B: estrita):
  //   - super_admin / company_admin / manager veem TUDO do restaurante
  //   - demais usuarios so veem conversas das inboxes que sao MEMBROS
  //   - 0 inboxes selecionadas = nao ve NADA (mesmo sendo do time/department)
  //   - conversas legadas SEM inbox tambem ficam invisiveis (so admin/manager veem)
  //
  // O super admin entra pelo flag da sessao, NAO pelo user_roles. O papel
  // dele e global (user_roles.company_id nulo), entao a busca abaixo por
  // (userId, companyId) nao acha nada durante uma personificacao: caia como
  // papel vazio, ia pro filtro de membership, nao tinha nenhuma, e a lista
  // vinha VAZIA. Quem administra o sistema inteiro via zero conversa.
  if (auth.agentId && !auth.isSuperAdmin) {
    const roleRow = await prisma.userRole.findFirst({
      where: { userId: auth.agentId, companyId: auth.companyId },
      select: { role: true },
    })
    const role = roleRow?.role || ''
    // 'super_admin' segue na lista por seguranca: cobre o caso de a flag da
    // sessao nao ter vindo mas existir a linha em user_roles.
    const isPrivileged = ['super_admin', 'company_admin', 'manager'].includes(role)

    if (!isPrivileged) {
      const memberships = await prisma.inboxMember.findMany({
        where: {
          userId: auth.agentId,
          // Amarra ao tenant: membership remanescente de outro restaurante nao
          // deve entrar no calculo do escopo.
          inbox: { companyId: auth.companyId },
        },
        select: { inboxId: true },
      })
      const memberInboxIds = memberships.map((m) => m.inboxId)

      if (memberInboxIds.length === 0) {
        // Sem inbox → vazio. Usamos um UUID impossivel pra garantir 0 resultados
        // sem precisar branchar o caller (mantem o shape do where).
        where.inboxId = '00000000-0000-0000-0000-000000000000'
      } else if (q.inboxId) {
        // Filtro de canal escolhido na tela: so vale se for uma inbox dele.
        where.inboxId = memberInboxIds.includes(q.inboxId) ? q.inboxId : '00000000-0000-0000-0000-000000000000'
      } else {
        where.inboxId = { in: memberInboxIds }
      }
    }
  }

  return where
}

/** O que o select precisa trazer para calcular "quem atende" de cada conversa. */
export const SELECT_DO_ATENDIMENTO = {
  status: true,
  transferredTo: true,
  evaluationStatus: true,
  client: { select: { phone: true, aiPaused: true, aiPausedUntil: true, aiPausedBy: true } },
  inbox: { select: { aiAgent: { select: { isActive: true, onlyPhone: true } } } },
} as const

interface LinhaDoAtendimento {
  status: string
  transferredTo: string | null
  evaluationStatus: string | null
  client: { phone: string | null; aiPaused: boolean; aiPausedUntil: Date | null; aiPausedBy: string | null } | null
  inbox: { aiAgent: { isActive: boolean; onlyPhone: string | null } | null } | null
}

/** A IA desta conexão responde este cliente? (a lista de números de teste não sai do servidor) */
export function iaDaConexao(linha: Pick<LinhaDoAtendimento, 'client' | 'inbox'>): IaDaConexao {
  const agente = linha.inbox?.aiAgent
  if (!agente) return 'desligada'
  const motivo = motivoIaNaoAtende(agente, linha.client?.phone)
  if (motivo === MOTIVOS.IA_SO_OUTRO_NUMERO) return 'fora_do_teste'
  return motivo ? 'desligada' : 'ligada'
}

export function dadosDoAtendimento(linha: LinhaDoAtendimento): DadosDoAtendimento {
  return {
    status: linha.status,
    transferida: !!linha.transferredTo,
    avaliacaoAtiva: linha.evaluationStatus === 'ativa',
    iaDaConexao: iaDaConexao(linha),
    pausa: linha.client
      ? { pausada: linha.client.aiPaused, ate: linha.client.aiPausedUntil, por: linha.client.aiPausedBy }
      : null,
  }
}

/** Contagem por "quem atende" (com os outros filtros da tela). Teto alto, mas com teto. */
export const MAX_CONTAGEM = 3000

export function contarPorAtendimento(linhas: LinhaDoAtendimento[], agora: number = Date.now()): Record<EstadoAtendimento, number> {
  const contagem: Record<EstadoAtendimento, number> = { ia: 0, aguardando: 0, equipe: 0, avaliacao: 0, encerrada: 0 }
  for (const l of linhas) contagem[quemAtende(dadosDoAtendimento(l), agora).estado]++
  return contagem
}
