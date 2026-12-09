/**
 * v1.106 - Módulo de avaliação pelo MCP (Hermes).
 *  - ver: os 4 textos e os links com versão; ligado, hora, conexão e espera só
 *    para leitura;
 *  - alterar: só o que vem ("" ou null limpa), com prévia, versão, histórico e
 *    desfazer; não liga o módulo nem mexe em hora/conexão/espera/e-mails;
 *  - avisos: texto que fica vazio, critério sem a proteção do link para nota
 *    baixa, link que não parece do Google/TripAdvisor; gravar com aviso exige
 *    confirmar_avisos;
 *  - a tabela e o formato que o n8n lê não mudam (mesmos campos da tela).
 */

const mockBanco: { settings: Record<string, unknown> | null; mudancas: Array<Record<string, unknown>> } = { settings: null, mudancas: [] }

jest.mock('@/lib/db', () => {
  const banco = {
    reviewSettings: {
      findUnique: jest.fn(async () => mockBanco.settings),
      updateMany: jest.fn(async (q: { where: { updatedAt: Date }; data: Record<string, unknown> }) => {
        if (!mockBanco.settings || mockBanco.settings.updatedAt !== q.where.updatedAt) return { count: 0 }
        mockBanco.settings = { ...mockBanco.settings, ...q.data, updatedAt: new Date() }
        return { count: 1 }
      }),
      create: jest.fn(async (q: { data: Record<string, unknown> }) => {
        mockBanco.settings = { id: 'rs-1', enabled: false, dispatchHour: 9, inboxId: null, agruparSegundos: 10, relatorioSemanal: false, updatedAt: new Date(), ...q.data }
        return mockBanco.settings
      }),
    },
    inbox: { findFirst: jest.fn(async () => ({ displayName: 'WhatsApp da casa', instanceName: 'casa' })) },
    configChange: {
      findFirst: jest.fn(async (q: { where: { id: string } }) => mockBanco.mudancas.find((m) => m.id === q.where.id) ?? null),
      create: jest.fn(async (q: { data: Record<string, unknown> }) => {
        const nova = { id: `mudanca-${mockBanco.mudancas.length + 1}`, undoneAt: null, ...q.data }
        mockBanco.mudancas.push(nova)
        return nova
      }),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  }
  return { prisma: { ...banco, $transaction: jest.fn(async (fn: (tx: typeof banco) => Promise<unknown>) => fn(banco)) } }
})
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn(async () => undefined) }))
jest.mock('@/lib/solicitacoes/avisos', () => ({ limparCacheEquipe: jest.fn() }))
jest.mock('@/lib/ai-tools/registry', () => ({
  listCompanyTools: jest.fn(async () => []),
  modoDe: (m: string | null | undefined) => (m === 'mcp' || m === 'none' ? m : 'function_calls'),
}))

import {
  alterarAvaliacao,
  alterarAvaliacaoSchema,
  criterioProtegeNotaBaixa,
  desfazerAlteracao,
  fotoAvaliacao,
  verAvaliacao,
  versaoDaAvaliacao,
} from '@/lib/mcp-crm/configuracao'
import { SUGGESTED_PROMPT_CRITERIA } from '@/components/setup/review-defaults'

const SALVA = () => ({
  id: 'rs-1',
  companyId: 'emp-1',
  enabled: true,
  dispatchHour: 11,
  inboxId: 'in-1',
  googleUrl: 'https://g.page/r/casa/review',
  tripadvisorUrl: null,
  prompt1: 'Peça uma nota de 0 a 10.',
  prompt2: SUGGESTED_PROMPT_CRITERIA,
  promptFinal: 'Agradeça.',
  greeting: 'Olá! Como foi a visita?',
  agruparSegundos: 10,
  relatorioSemanal: false,
  relatorioEmails: [],
  updatedAt: new Date('2026-12-01T10:00:00Z'),
})

const versaoAtual = () => versaoDaAvaliacao(fotoAvaliacao(mockBanco.settings as never))
const pedido = (mudancas: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  alterarAvaliacaoSchema.parse({ versao: versaoAtual(), motivo: 'Ajuste pedido pelo André', mudancas, ...extra })

beforeEach(() => {
  jest.clearAllMocks()
  mockBanco.settings = SALVA()
  mockBanco.mudancas = []
})

describe('o critério protege a nota baixa?', () => {
  it('o texto sugerido protege; sem a frase, não', () => {
    expect(criterioProtegeNotaBaixa(SUGGESTED_PROMPT_CRITERIA)).toBe(true)
    expect(criterioProtegeNotaBaixa('Só mande o link do Google para promotores (9 ou 10).')).toBe(true)
    expect(criterioProtegeNotaBaixa('Agradeça e mande o link do Google.')).toBe(false)
    expect(criterioProtegeNotaBaixa(null)).toBe(false)
  })
})

describe('ver_avaliacao', () => {
  it('textos, links e versão; o resto só para leitura', async () => {
    const r = await verAvaliacao('emp-1')
    expect(r).toMatchObject({
      salva: true,
      saudacao: 'Olá! Como foi a visita?',
      linkGoogle: 'https://g.page/r/casa/review',
      moduloLigado: true,
      horaDoEnvio: 11,
      conexao: 'WhatsApp da casa',
      criterioProtegeNotaBaixa: true,
    })
    expect(r.versao).toBe(versaoAtual())
  })

  it('nunca salva: tudo vazio e o módulo desligado', async () => {
    mockBanco.settings = null
    expect(await verAvaliacao('emp-1')).toMatchObject({ salva: false, saudacao: null, moduloLigado: false, horaDoEnvio: 9 })
  })
})

describe('alterar_avaliacao', () => {
  it('prévia: muda só o que veio, sem gravar', async () => {
    const r = await alterarAvaliacao('emp-1', pedido({ saudacao_inicial: 'Oi! Que bom ter você aqui ontem.' }))
    expect(r.simulado).toBe(true)
    expect(r.depois).toMatchObject({ saudacao: 'Oi! Que bom ter você aqui ontem.', promptFeedback: 'Peça uma nota de 0 a 10.' })
    expect(r.avisos).toEqual([])
    expect(mockBanco.mudancas).toHaveLength(0)
  })

  it('aplicar: grava os mesmos campos da tela (o n8n lê igual) e registra no histórico', async () => {
    const r = await alterarAvaliacao('emp-1', pedido({ resposta_final: 'Obrigado pela visita!' }, { simular: false }))
    expect(r.alteracaoId).toBe('mudanca-1')
    expect(mockBanco.settings).toMatchObject({ promptFinal: 'Obrigado pela visita!', enabled: true, dispatchHour: 11, inboxId: 'in-1' })
    expect(mockBanco.mudancas[0]).toMatchObject({ entity: 'avaliacao', action: 'editar', origin: 'mcp' })
  })

  it('primeira vez (nada salvo): cria com o módulo desligado', async () => {
    mockBanco.settings = null
    await alterarAvaliacao('emp-1', pedido({ saudacao_inicial: 'Olá!' }, { simular: false }))
    expect(mockBanco.settings).toMatchObject({ greeting: 'Olá!', enabled: false })
  })

  it('avisos: texto vazio, critério sem proteção, link estranho; gravar exige confirmar', async () => {
    const mudancas = { saudacao_inicial: '', prompt_criterio: 'Agradeça e mande o link do Google.', link_google: 'https://exemplo.com/avalie' }
    const previa = await alterarAvaliacao('emp-1', pedido(mudancas))
    expect(previa.depois).toMatchObject({ saudacao: null })
    expect(previa.avisos).toHaveLength(3)
    expect(previa.avisos.join(' ')).toContain('Saudação inicial fica vazio')
    expect(previa.avisos.join(' ')).toContain('NÃO vai para quem deu nota baixa')
    expect(previa.avisos.join(' ')).toContain('não parece ser do Google')

    await expect(alterarAvaliacao('emp-1', pedido(mudancas, { simular: false }))).rejects.toThrow('confirmar_avisos=true')
    expect(mockBanco.mudancas).toHaveLength(0)
    await alterarAvaliacao('emp-1', pedido(mudancas, { simular: false, confirmar_avisos: true }))
    expect(mockBanco.settings).toMatchObject({ greeting: null, googleUrl: 'https://exemplo.com/avalie' })
  })

  it('recusa: versão velha, valores iguais, link sem https, campo desconhecido', async () => {
    await expect(alterarAvaliacao('emp-1', { ...pedido({ saudacao_inicial: 'Oi' }), versao: 'velha0000000' })).rejects.toThrow('mudou depois da sua leitura')
    await expect(alterarAvaliacao('emp-1', pedido({ saudacao_inicial: 'Olá! Como foi a visita?' }))).rejects.toThrow('iguais aos atuais')
    expect(() => pedido({ link_google: 'g.page/casa' })).toThrow()
    expect(() => pedido({ hora_do_envio: 8 })).toThrow()
  })

  it('desfazer: volta o texto anterior; se mudou depois (pela tela), recusa', async () => {
    await alterarAvaliacao('emp-1', pedido({ prompt_feedback: 'Peça uma nota de 1 a 5.' }, { simular: false }))
    const r = await desfazerAlteracao('emp-1', { id: 'mudanca-1', motivo: 'Voltar', simular: false })
    expect(r.entidade).toBe('avaliacao')
    expect(mockBanco.settings).toMatchObject({ prompt1: 'Peça uma nota de 0 a 10.' })

    await alterarAvaliacao('emp-1', pedido({ prompt_feedback: 'Outra versão.' }, { simular: false }))
    mockBanco.settings = { ...mockBanco.settings, prompt1: 'Mudado na tela.' }
    await expect(desfazerAlteracao('emp-1', { id: 'mudanca-3', motivo: 'Voltar', simular: false })).rejects.toThrow('mudou depois')
  })
})
