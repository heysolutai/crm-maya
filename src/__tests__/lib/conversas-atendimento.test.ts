/**
 * v1.112 - Quem está atendendo a conversa (uma regra só para o selo, o filtro e a contagem).
 *  - encerrada > avaliação > equipe > aguardando > IA;
 *  - pausa feita pela equipe (painel ou celular) = com a equipe; pausa
 *    automática (a IA transferiu) = aguardando equipe;
 *  - IA desligada na conexão ou só para números de teste = aguardando equipe;
 *  - a lista (GET /api/conversations?atendimento=) devolve só as do estado e
 *    não deixa sair a lista de números de teste; a contagem bate com a regra.
 */

const mockLinhas: Array<Record<string, unknown>> = []
const mockFindMany = jest.fn(async () => mockLinhas)
jest.mock('@/lib/db', () => ({
  prisma: {
    conversation: { findMany: (...a: unknown[]) => mockFindMany(...(a as [])) },
    userRole: { findFirst: jest.fn(async () => ({ role: 'company_admin' })) },
  },
}))
jest.mock('@/lib/api/auth', () => ({ authenticate: async () => ({ companyId: 'emp-1', agentId: 'u-1', isSuperAdmin: false }) }))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
jest.mock('@/lib/services/audit', () => ({ logAction: jest.fn() }))
jest.mock('@/lib/solicitacoes/servico', () => ({ concluirAtendimentosDaConversa: jest.fn() }))
jest.mock('@/lib/follow-up/servico', () => ({ aoAtualizarConversa: jest.fn() }))

import { NextRequest } from 'next/server'
import { GET as lista } from '@/app/api/conversations/route'
import { GET as contagem } from '@/app/api/conversations/atendimento/route'
import { quemAtende, type DadosDoAtendimento } from '@/lib/conversas/atendimento'
import { iaDaConexao, prefiltroDoAtendimento } from '@/lib/conversas/filtro-da-lista'

const AGORA = new Date('2026-12-10T15:00:00Z').getTime()
const base: DadosDoAtendimento = { status: 'active', transferida: false, avaliacaoAtiva: false, iaDaConexao: 'ligada', pausa: null }
const pausa = (por: string | null, ate: string | null = null) => ({ pausada: true, ate, por })

describe('quem atende', () => {
  it('a IA responde: com a IA', () => {
    expect(quemAtende(base, AGORA).estado).toBe('ia')
  })

  it('precedência: encerrada > avaliação > equipe', () => {
    expect(quemAtende({ ...base, status: 'closed', transferida: true, pausa: pausa('ai') }, AGORA).estado).toBe('encerrada')
    expect(quemAtende({ ...base, avaliacaoAtiva: true, transferida: true }, AGORA).estado).toBe('avaliacao')
    expect(quemAtende({ ...base, transferida: true, iaDaConexao: 'desligada' }, AGORA).estado).toBe('equipe')
  })

  it('a equipe pausou a IA (painel ou celular): com a equipe', () => {
    expect(quemAtende({ ...base, pausa: pausa('u-9') }, AGORA)).toMatchObject({ estado: 'equipe', motivo: 'A equipe pausou a IA' })
    expect(quemAtende({ ...base, pausa: pausa('phone') }, AGORA)).toMatchObject({ estado: 'equipe', motivo: 'Respondida pelo celular' })
  })

  it('a IA passou para a equipe e ninguém assumiu: aguardando equipe', () => {
    expect(quemAtende({ ...base, status: 'pending', pausa: pausa('ai') }, AGORA)).toMatchObject({
      estado: 'aguardando',
      motivo: 'A IA passou para a equipe',
    })
  })

  it('IA desligada na conexão ou só para números de teste: aguardando equipe', () => {
    expect(quemAtende({ ...base, iaDaConexao: 'desligada' }, AGORA)).toMatchObject({ estado: 'aguardando', motivo: 'IA desligada nesta conexão' })
    expect(quemAtende({ ...base, iaDaConexao: 'fora_do_teste' }, AGORA)).toMatchObject({
      estado: 'aguardando',
      motivo: 'IA ligada só para números de teste',
    })
  })

  it('pausa vencida: a IA voltou', () => {
    expect(quemAtende({ ...base, pausa: pausa('ai', '2026-12-10T14:00:00Z') }, AGORA).estado).toBe('ia')
    expect(quemAtende({ ...base, pausa: pausa('system', '2026-12-10T16:00:00Z') }, AGORA)).toMatchObject({
      estado: 'aguardando',
      pausadaAte: '2026-12-10T16:00:00.000Z',
    })
  })
})

describe('IA da conexão (servidor)', () => {
  it('sem agente ou desligado: desligada; com números de teste, só eles', () => {
    expect(iaDaConexao({ client: { phone: '5541998679696' } as never, inbox: { aiAgent: null } })).toBe('desligada')
    expect(iaDaConexao({ client: { phone: '5541998679696' } as never, inbox: { aiAgent: { isActive: false, onlyPhone: null } } })).toBe('desligada')
    const teste = { aiAgent: { isActive: true, onlyPhone: '41998679696' } }
    expect(iaDaConexao({ client: { phone: '5541998679696' } as never, inbox: teste })).toBe('ligada')
    expect(iaDaConexao({ client: { phone: '5562999197953' } as never, inbox: teste })).toBe('fora_do_teste')
  })

  it('pré-filtro: encerradas só fechadas; as outras só abertas', () => {
    expect(prefiltroDoAtendimento('encerrada')).toEqual({ status: 'closed' })
    expect(JSON.stringify(prefiltroDoAtendimento('aguardando'))).toContain('"status":{"not":"closed"}')
  })
})

describe('lista e contagem (rotas)', () => {
  const linha = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    status: 'active',
    transferredTo: null,
    evaluationStatus: null,
    client: { phone: '5541998679696', aiPaused: false, aiPausedUntil: null, aiPausedBy: null },
    inbox: { id: 'in-1', displayName: 'WhatsApp', aiAgent: { isActive: true, onlyPhone: '41998679696' } },
    transferAgent: null,
    department: null,
    messages: [],
    ...extra,
  })

  beforeEach(() => {
    mockLinhas.length = 0
    mockLinhas.push(
      linha('c-ia'),
      linha('c-teste', { client: { phone: '5562999197953', aiPaused: false, aiPausedUntil: null, aiPausedBy: null } }),
      linha('c-equipe', { transferredTo: 'u-2' }),
      linha('c-fila', { status: 'pending', client: { phone: '5541998679696', aiPaused: true, aiPausedUntil: null, aiPausedBy: 'ai' } }),
      linha('c-fechada', { status: 'closed' })
    )
  })

  it('?atendimento=aguardando: só as que esperam a equipe, sem os números de teste na resposta', async () => {
    const r = await lista(new NextRequest('http://localhost/api/conversations?atendimento=aguardando'))
    const corpo = await r.json()
    expect(corpo.map((c: { id: string }) => c.id)).toEqual(['c-teste', 'c-fila'])
    expect(JSON.stringify(corpo)).not.toContain('onlyPhone')
    expect(corpo[0].ia_conexao).toBe('fora_do_teste')
    expect(corpo[0].inbox.aiAgent).toBeUndefined()
  })

  it('contagem por estado', async () => {
    const r = await (await contagem(new NextRequest('http://localhost/api/conversations/atendimento'))).json()
    expect(r).toMatchObject({ ia: 1, aguardando: 2, equipe: 1, avaliacao: 0, encerrada: 1, abertas: 4, parcial: false })
  })
})
