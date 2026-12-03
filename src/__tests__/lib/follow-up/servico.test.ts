/**
 * v1.86 - Follow-up por etiqueta: o que mexe no banco.
 *
 * O que importa garantir:
 *  - só a etiqueta posta por uma PESSOA agenda (integração não);
 *  - sem follow-up ligado, sem etapa, canal sem envio ou IA desligada: nada agenda;
 *  - tirar a etiqueta, encerrar a conversa ou o cliente responder cancelam;
 *  - no envio: etiqueta, resposta do cliente, horário e avaliação são conferidos de novo;
 *  - mensagem de cliente NUNCA agenda nada (antes agendava em toda conversa).
 */

const mockPrisma = {
  conversation: { findFirst: jest.fn(), update: jest.fn() },
  aiAgent: { findFirst: jest.fn() },
  inbox: { findFirst: jest.fn() },
  message: { findFirst: jest.fn() },
  review: { findFirst: jest.fn() },
  followUpJob: { updateMany: jest.fn(), createMany: jest.fn(), count: jest.fn() },
}
const mockPublish = jest.fn()

jest.mock('@/lib/db', () => ({ get prisma() { return mockPrisma } }))
jest.mock('@/lib/realtime', () => ({ publishEvent: (...a: unknown[]) => mockPublish(...a) }))

import {
  aoAtualizarConversa,
  clienteRespondeu,
  conferirEnvio,
  encerrarSeTerminou,
  iniciarFollowUp,
} from '@/lib/follow-up/servico'
import { MOTIVOS_FOLLOW_UP as M } from '@/lib/follow-up/regras'

const EMPRESA = 'company-1'
const CONVERSA = 'conv-1'

const conversaBase = () => ({
  status: 'active',
  clientId: 'cli-1',
  inboxId: 'inb-1',
  client: { phone: '5511999990000' },
  inbox: { channelType: 'uazapi', aiAgentId: 'ag-1' },
})
const agenteBase = () => ({
  isActive: true,
  onlyPhone: null as string | null,
  followUpEnabled: true,
  followUpStages: [
    { order: 1, delay_hours: 24, message: 'Oi [client_name]!', enabled: true },
    { order: 2, delay_hours: 72, message: 'Segunda', enabled: false },
  ],
})

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.followUpJob.updateMany.mockResolvedValue({ count: 0 })
  mockPrisma.followUpJob.createMany.mockResolvedValue({ count: 1 })
  mockPrisma.conversation.update.mockResolvedValue({})
})

describe('iniciar (etiqueta colocada)', () => {
  it('agenda as etapas ligadas a partir de agora, recomeçando a sequência', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(conversaBase())
    mockPrisma.aiAgent.findFirst.mockResolvedValue(agenteBase())

    const r = await iniciarFollowUp({ companyId: EMPRESA, conversationId: CONVERSA, agora: new Date('2026-12-03T15:00:00Z') })

    expect(r).toEqual({ agendadas: 1, primeira: '2026-12-04T15:00:00.000Z', motivo: null })
    expect(mockPrisma.followUpJob.updateMany).toHaveBeenCalledWith({
      where: { companyId: EMPRESA, conversationId: CONVERSA, status: 'pending' },
      data: { status: 'cancelled', errorMessage: M.reiniciado },
    })
    expect(mockPrisma.followUpJob.createMany).toHaveBeenCalledWith({
      data: [
        {
          companyId: EMPRESA,
          conversationId: CONVERSA,
          clientId: 'cli-1',
          inboxId: 'inb-1',
          stageOrder: 1,
          scheduledFor: new Date('2026-12-04T15:00:00Z'),
          messageText: 'Oi [client_name]!',
          status: 'pending',
        },
      ],
    })
    // O agente é o da conexão da conversa, da mesma empresa.
    expect(mockPrisma.aiAgent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ag-1', companyId: EMPRESA } })
    )
  })

  it.each([
    ['follow-up desligado', () => ({ agente: { ...agenteBase(), followUpEnabled: false } }), M.desligado],
    ['nenhuma etapa ligada', () => ({ agente: { ...agenteBase(), followUpStages: [{ order: 1, delay_hours: 24, message: 'x', enabled: false }] } }), M.semEtapas],
    ['IA desligada na conexão', () => ({ agente: { ...agenteBase(), isActive: false } }), M.iaDesligada],
    ['IA só para outro número de teste', () => ({ agente: { ...agenteBase(), onlyPhone: '5511888887777' } }), M.soNumeroTeste],
    ['canal que não envia follow-up', () => ({ conversa: { ...conversaBase(), inbox: { channelType: 'evolution_go', aiAgentId: 'ag-1' } } }), M.canalSemFollowUp],
    ['conversa encerrada', () => ({ conversa: { ...conversaBase(), status: 'closed' } }), M.conversaEncerrada],
    ['conversa sem conexão', () => ({ conversa: { ...conversaBase(), inboxId: null, inbox: null } }), M.semConexao],
  ])('não agenda: %s', async (_nome, cenario, motivo) => {
    const c = cenario() as { agente?: unknown; conversa?: unknown }
    mockPrisma.conversation.findFirst.mockResolvedValue(c.conversa ?? conversaBase())
    mockPrisma.aiAgent.findFirst.mockResolvedValue(c.agente ?? agenteBase())

    const r = await iniciarFollowUp({ companyId: EMPRESA, conversationId: CONVERSA })

    expect(r).toEqual({ agendadas: 0, primeira: null, motivo })
    expect(mockPrisma.followUpJob.createMany).not.toHaveBeenCalled()
    expect(mockPrisma.followUpJob.updateMany).not.toHaveBeenCalled()
  })
})

describe('gravação da conversa (PUT): etiqueta e encerramento', () => {
  const base = { companyId: EMPRESA, conversationId: CONVERSA, encerrou: false }

  it('pessoa colocou a etiqueta: agenda', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(conversaBase())
    mockPrisma.aiAgent.findFirst.mockResolvedValue(agenteBase())

    const r = await aoAtualizarConversa({ ...base, tagsAntes: ['Interessado'], tagsDepois: ['Interessado', 'Follow-up'], porPessoa: true })

    expect(r?.acao).toBe('iniciado')
    expect(r?.agendadas).toBe(1)
    expect(mockPrisma.followUpJob.createMany).toHaveBeenCalledTimes(1)
  })

  it('integração (chave de API / MCP) colocou a etiqueta: não agenda e explica', async () => {
    const r = await aoAtualizarConversa({ ...base, tagsAntes: [], tagsDepois: ['Follow-up'], porPessoa: false })

    expect(r).toEqual({ acao: 'nao_iniciado', agendadas: 0, primeira: null, motivo: M.porIntegracao })
    expect(mockPrisma.followUpJob.createMany).not.toHaveBeenCalled()
  })

  it('tirou a etiqueta: cancela o que estava agendado', async () => {
    mockPrisma.followUpJob.updateMany.mockResolvedValue({ count: 2 })

    const r = await aoAtualizarConversa({ ...base, tagsAntes: ['Follow-up'], tagsDepois: [], porPessoa: true })

    expect(r).toEqual({ acao: 'parado', canceladas: 2 })
    expect(mockPrisma.followUpJob.updateMany).toHaveBeenCalledWith({
      where: { companyId: EMPRESA, conversationId: CONVERSA, status: 'pending' },
      data: { status: 'cancelled', errorMessage: M.etiquetaRetirada },
    })
    expect(mockPrisma.conversation.update).not.toHaveBeenCalled()
  })

  it('encerrou a conversa com a etiqueta: cancela e tira a etiqueta', async () => {
    mockPrisma.followUpJob.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.conversation.findFirst.mockResolvedValue({ tags: ['Urgente', 'Follow-up'] })

    const r = await aoAtualizarConversa({ ...base, encerrou: true, tagsAntes: ['Urgente', 'Follow-up'], tagsDepois: undefined, porPessoa: true })

    expect(r).toEqual({ acao: 'parado', canceladas: 1 })
    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({ where: { id: CONVERSA }, data: { tags: ['Urgente'] } })
    expect(mockPublish).toHaveBeenCalledWith(EMPRESA, { type: 'conversation:update', conversationId: CONVERSA })
  })

  it('outras etiquetas ou nenhuma mudança: não mexe em follow-up', async () => {
    expect(await aoAtualizarConversa({ ...base, tagsAntes: [], tagsDepois: ['Urgente'], porPessoa: true })).toBeNull()
    expect(await aoAtualizarConversa({ ...base, tagsAntes: ['Follow-up'], tagsDepois: undefined, porPessoa: true })).toBeNull()
    expect(mockPrisma.followUpJob.updateMany).not.toHaveBeenCalled()
    expect(mockPrisma.followUpJob.createMany).not.toHaveBeenCalled()
  })

  it('falha no banco não derruba a gravação da conversa', async () => {
    mockPrisma.conversation.findFirst.mockRejectedValue(new Error('db fora'))
    const erro = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(
      aoAtualizarConversa({ ...base, tagsAntes: [], tagsDepois: ['Follow-up'], porPessoa: true })
    ).resolves.toBeNull()
    erro.mockRestore()
  })
})

describe('cliente respondeu (webhook)', () => {
  it('cancela o agendado e tira a etiqueta; nunca agenda', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({ tags: ['Follow-up'] })

    await clienteRespondeu(EMPRESA, CONVERSA)

    expect(mockPrisma.followUpJob.updateMany).toHaveBeenCalledWith({
      where: { companyId: EMPRESA, conversationId: CONVERSA, status: 'pending' },
      data: { status: 'cancelled', errorMessage: M.clienteRespondeu },
    })
    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({ where: { id: CONVERSA }, data: { tags: [] } })
    expect(mockPrisma.followUpJob.createMany).not.toHaveBeenCalled()
  })

  it('conversa sem a etiqueta: só cancela (nada a tirar)', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({ tags: ['Urgente'] })

    await clienteRespondeu(EMPRESA, CONVERSA)

    expect(mockPrisma.conversation.update).not.toHaveBeenCalled()
  })
})

describe('fim da sequência', () => {
  it('nada mais agendado: a etiqueta sai', async () => {
    mockPrisma.followUpJob.count.mockResolvedValue(0)
    mockPrisma.conversation.findFirst.mockResolvedValue({ tags: ['Follow-up'] })
    await encerrarSeTerminou(EMPRESA, CONVERSA)
    expect(mockPrisma.conversation.update).toHaveBeenCalledWith({ where: { id: CONVERSA }, data: { tags: [] } })
  })

  it('ainda há etapa agendada: a etiqueta fica', async () => {
    mockPrisma.followUpJob.count.mockResolvedValue(1)
    await encerrarSeTerminou(EMPRESA, CONVERSA)
    expect(mockPrisma.conversation.update).not.toHaveBeenCalled()
  })
})

describe('conferência na hora do envio', () => {
  const job = { companyId: EMPRESA, conversationId: CONVERSA, inboxId: 'inb-1', stageOrder: 1, createdAt: new Date('2026-12-02T15:00:00Z') }
  const cliente = { firstName: 'Ana', phone: '5511999990000' }
  const meioDia = new Date('2026-12-03T15:00:00Z') // 12:00 em Brasília

  beforeEach(() => {
    mockPrisma.inbox.findFirst.mockResolvedValue({ aiAgentId: 'ag-1' })
    mockPrisma.aiAgent.findFirst.mockResolvedValue(agenteBase())
    mockPrisma.conversation.findFirst.mockResolvedValue({
      status: 'active',
      tags: ['Follow-up'],
      resumeUrlExpiresAt: null,
      company: { name: 'Casa', tradeName: 'Casa Brisa' },
    })
    mockPrisma.message.findFirst.mockResolvedValue(null)
    mockPrisma.review.findFirst.mockResolvedValue(null)
  })

  it('tudo certo: sai o texto da etapa com as variáveis', async () => {
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ texto: 'Oi Ana!' })
    // A resposta do cliente é procurada só depois do início da sequência.
    expect(mockPrisma.message.findFirst).toHaveBeenCalledWith({
      where: { conversationId: CONVERSA, senderType: 'client', createdAt: { gt: job.createdAt } },
      select: { id: true },
    })
  })

  it('etiqueta retirada: não sai e para a sequência', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({ status: 'active', tags: [], resumeUrlExpiresAt: null, company: null })
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ cancelar: M.etiquetaRetirada, pararSequencia: true })
  })

  it('cliente respondeu depois do início (qualquer canal): para e tira a etiqueta', async () => {
    mockPrisma.message.findFirst.mockResolvedValue({ id: 'msg-9' })
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ cancelar: M.clienteRespondeu, pararSequencia: true, tirarEtiqueta: true })
  })

  it('fora das 9h-20h: adia para o próximo 9h', async () => {
    const noite = new Date('2026-12-04T01:00:00Z') // 22:00 em Brasília
    expect(await conferirEnvio(job, cliente, noite)).toEqual({ adiarPara: new Date('2026-12-04T12:00:00Z') })
  })

  it('follow-up desligado depois do agendamento: não sai', async () => {
    mockPrisma.aiAgent.findFirst.mockResolvedValue({ ...agenteBase(), followUpEnabled: false })
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ cancelar: M.desligado, pararSequencia: true })
  })

  it('conversa encerrada: não sai e tira a etiqueta', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue({ status: 'closed', tags: ['Follow-up'], resumeUrlExpiresAt: null, company: null })
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ cancelar: M.conversaEncerrada, pararSequencia: true, tirarEtiqueta: true })
  })

  it('conversa de avaliação: não sai (o fluxo de avaliação do n8n continua intocado)', async () => {
    mockPrisma.review.findFirst.mockResolvedValue({ id: 'rev-1' })
    expect(await conferirEnvio(job, cliente, meioDia)).toEqual({ cancelar: 'Conversa de avaliação', pararSequencia: true, tirarEtiqueta: true })
  })

  it('etapa desligada depois do agendamento: só esta não sai', async () => {
    expect(await conferirEnvio({ ...job, stageOrder: 2 }, cliente, meioDia)).toEqual({ cancelar: 'Etapa 2 removida ou desligada' })
  })
})
