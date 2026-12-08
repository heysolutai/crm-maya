/**
 * v1.105 - Jeito de falar todo na Personalidade.
 *  - Tom de voz e "Como a IA responde" saíram da aba Prompt (Maestro): o valor
 *    salvo continua no texto da IA exatamente como estava e aparece na
 *    Personalidade como "Como hoje" (só no modo simples em uso);
 *  - Observações (texto livre opcional) entram na seção Personalidade; vazias,
 *    o prompt é o de antes;
 *  - MCP: ver e alterar a Personalidade (só o que muda; null volta a "não
 *    definido"), com versão, prévia, histórico e desfazer; postura só no
 *    Comercial; emoji leva junto o "Usar emojis" antigo;
 *  - MCP: tom e como_responde de alterar_campos são recusados no Maestro.
 */

const mockAgente: { behaviorSettings: unknown; engine: string; prompts: unknown } = { behaviorSettings: {}, engine: 'maestro', prompts: {} }
const mockMudancas: Array<Record<string, unknown>> = []
const mockGravacoes: Array<Record<string, unknown>> = []

jest.mock('@/lib/db', () => {
  const banco = {
    aiAgent: {
      findFirst: jest.fn(async () => ({ id: 'ag-1', name: 'Sofia', isActive: true, onlyPhone: null, apiKeys: {}, inboxes: [], ...mockAgente })),
      updateMany: jest.fn(async (q: { where: Record<string, unknown>; data: { behaviorSettings: unknown } }) => {
        mockGravacoes.push(q)
        mockAgente.behaviorSettings = q.data.behaviorSettings
        return { count: 1 }
      }),
    },
    configChange: {
      findFirst: jest.fn(async (q: { where: { id: string } }) => mockMudancas.find((m) => m.id === q.where.id) ?? null),
      create: jest.fn(async (q: { data: Record<string, unknown> }) => {
        const nova = { id: `mudanca-${mockMudancas.length + 1}`, undoneAt: null, ...q.data }
        mockMudancas.push(nova)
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
  buildCapabilitiesPrompt: jest.fn(() => ''),
  modoDe: (m: string | null | undefined) => (m === 'mcp' || m === 'none' ? m : 'function_calls'),
}))
jest.mock('@/lib/api/auth', () => ({ authenticate: async () => ({ companyId: 'emp-1' }) }))
jest.mock('@/lib/tipoNegocio.server', () => ({ tipoDaEmpresa: async () => 'restaurante' }))

import { NextRequest } from 'next/server'
import { PATCH as alterarPrompt } from '@/app/api/ai-configurations/prompt/route'
import { marcaDoPrompt } from '@/lib/promptHistorico'

import { buildPromptCompleto, DEFAULT_SIMPLE_FORM, type SimpleForm } from '@/lib/agentSimpleConfig'
import { jeitoDeHoje, lerPersonalidade, secaoPersonalidade } from '@/lib/personalidade'
import {
  alterarPersonalidade,
  alterarPersonalidadeSchema,
  desfazerAlteracao,
  fotoPersonalidade,
  verPersonalidade,
  versaoDaPersonalidade,
} from '@/lib/mcp-crm/configuracao'

const FORM: SimpleForm = { ...DEFAULT_SIMPLE_FORM, aiName: 'Sofia', restaurantName: 'Cantina', tone: 'formal', verbosity: 'objetivo' }
const SIMPLES = { simple: FORM, prompt_completo: buildPromptCompleto(FORM) }

beforeEach(() => {
  jest.clearAllMocks()
  mockMudancas.length = 0
  mockGravacoes.length = 0
  mockAgente.behaviorSettings = { use_emojis: true, outra: 1 }
  mockAgente.engine = 'maestro'
  mockAgente.prompts = SIMPLES
})

describe('tom e tamanho de antes: "Como hoje"', () => {
  it('o texto da IA continua com o tom e o tamanho salvos (nada muda sozinho)', () => {
    expect(SIMPLES.prompt_completo).toContain('## COMO FALAR\nMantenha um tom educado, profissional e respeitoso o tempo todo. Seja objetivo')
  })

  it('modo simples em uso: a Personalidade mostra o que a IA já usa', () => {
    expect(jeitoDeHoje(SIMPLES)).toEqual({
      tom: { valor: 'formal', rotulo: 'Formal', dica: 'Educado e profissional' },
      resposta: { valor: 'objetivo', rotulo: 'Fala pouco', dica: 'Respostas curtas e diretas' },
    })
  })

  it('texto escrito à mão (avançado) ou nada salvo: sem "como hoje"', () => {
    expect(jeitoDeHoje({ simple: FORM, prompt_completo: 'Você é a Sofia. Texto escrito à mão pelo suporte, com o tom dele.' })).toBeNull()
    expect(jeitoDeHoje({})).toBeNull()
    expect(jeitoDeHoje(null)).toBeNull()
  })
})

describe('Observações na Personalidade', () => {
  it('entram na seção Personalidade, com o aviso de que não são informação', () => {
    const secao = secaoPersonalidade({ observacoes: 'Fale "a gente" em vez de "nós".' }, { comercial: false })
    expect(secao).toContain('## Personalidade')
    expect(secao).toContain('### Observações da empresa sobre o jeito de falar')
    expect(secao).toContain('Fale "a gente" em vez de "nós".')
    expect(secao).toContain('preço, horário, prazo e condição vêm sempre da base de conhecimento')
  })

  it('só observações já contam como escolha; em branco, nada muda', () => {
    expect(lerPersonalidade({ observacoes: 'Use "Imagina!" ao agradecer.' })).toEqual({ observacoes: 'Use "Imagina!" ao agradecer.' })
    expect(lerPersonalidade({ observacoes: '   ' })).toBeNull()
    expect(secaoPersonalidade({ observacoes: '' }, { comercial: false })).toBe('')
  })

  it('mais de 1000 caracteres: inválido', () => {
    expect(lerPersonalidade({ observacoes: 'x'.repeat(1001) })).toBeNull()
  })
})

describe('Personalidade pelo MCP', () => {
  const versao = () => versaoDaPersonalidade(fotoPersonalidade(mockAgente.behaviorSettings))
  const pedido = (mudancas: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    alterarPersonalidadeSchema.parse({ agente_id: '11111111-1111-4111-8111-111111111111', versao: versao(), motivo: 'Ajuste pedido pelo André', mudancas, ...extra })

  it('ver: escolhas, versão e o "como hoje"', async () => {
    mockAgente.behaviorSettings = { personalidade: { energia: 'animada' }, use_emojis: true }
    const r = await verPersonalidade('emp-1', 'ag-1')
    expect(r.personalidade).toEqual({ energia: 'animada' })
    expect(r.comoHoje?.tom.rotulo).toBe('Formal')
    expect(r.versao).toBe(versao())
  })

  it('prévia: muda só o que veio e não grava', async () => {
    const r = await alterarPersonalidade('emp-1', pedido({ formalidade: 2, observacoes: 'Fale "a gente".' }), 'restaurante')
    expect(r.simulado).toBe(true)
    expect(r.depois).toEqual({ personalidade: { formalidade: 2, observacoes: 'Fale "a gente".' }, usarEmojis: true })
    expect(mockGravacoes).toHaveLength(0)
  })

  it('aplicar: grava só a personalidade (o resto do comportamento fica) e registra no histórico', async () => {
    const r = await alterarPersonalidade('emp-1', pedido({ tamanho: 'curta', emojis: 'nunca' }, { simular: false }), 'restaurante')
    expect(r.alteracaoId).toBe('mudanca-1')
    expect(mockAgente.behaviorSettings).toEqual({ outra: 1, personalidade: { tamanho: 'curta', emojis: 'nunca' }, use_emojis: false })
    expect(mockMudancas[0]).toMatchObject({ entity: 'personalidade', entityId: 'ag-1', action: 'editar', origin: 'mcp' })
  })

  it('null volta a "não definido"; sem nenhuma escolha a chave sai', async () => {
    mockAgente.behaviorSettings = { personalidade: { formalidade: 4 } }
    await alterarPersonalidade('emp-1', pedido({ formalidade: null }, { simular: false }), 'restaurante')
    expect(mockAgente.behaviorSettings).toEqual({})
  })

  it('recusa: versão velha, valores iguais, postura no restaurante, opção inválida', async () => {
    await expect(alterarPersonalidade('emp-1', { ...pedido({ tamanho: 'curta' }), versao: 'velha0000000' }, 'restaurante')).rejects.toThrow(
      'mudou depois da sua leitura'
    )
    mockAgente.behaviorSettings = { personalidade: { tamanho: 'curta' } }
    await expect(alterarPersonalidade('emp-1', pedido({ tamanho: 'curta' }), 'restaurante')).rejects.toThrow('iguais aos atuais')
    await expect(alterarPersonalidade('emp-1', pedido({ postura: 'direta' }), 'restaurante')).rejects.toThrow('só para empresa Comercial')
    expect(() => pedido({ formalidade: 9 })).toThrow()
  })

  it('Comercial: postura e insistência valem', async () => {
    const r = await alterarPersonalidade('emp-1', pedido({ postura: 'consultiva', insistencia: 1 }), 'comercial')
    expect(r.depois).toMatchObject({ personalidade: { postura: 'consultiva', insistencia: 1 } })
  })

  it('desfazer: volta exatamente como estava (inclusive sem o "Usar emojis")', async () => {
    mockAgente.behaviorSettings = { outra: 1 }
    await alterarPersonalidade('emp-1', pedido({ emojis: 'pouco' }, { simular: false }), 'restaurante')
    expect(mockAgente.behaviorSettings).toEqual({ outra: 1, personalidade: { emojis: 'pouco' }, use_emojis: true })
    const r = await desfazerAlteracao('emp-1', { id: 'mudanca-1', motivo: 'Voltar', simular: false })
    expect(r.entidade).toBe('personalidade')
    expect(mockAgente.behaviorSettings).toEqual({ outra: 1 })
  })

  it('tom pelo alterar_campos: recusado no Maestro (aponta a Personalidade); no n8n continua', async () => {
    const patch = (campos: Record<string, string>) =>
      alterarPrompt(
        new NextRequest('http://localhost/api/ai-configurations/prompt', {
          method: 'PATCH',
          body: JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', versao: marcaDoPrompt(SIMPLES.prompt_completo), motivo: 'Trocar o tom', campos, simular: true }),
          headers: { 'Content-Type': 'application/json' },
        })
      )
    const maestro = await patch({ tom: 'amigavel' })
    expect(maestro.status).toBe(409)
    expect((await maestro.json()).error).toContain('alterar_personalidade')

    mockAgente.engine = 'n8n'
    const n8n = await patch({ tom: 'amigavel' })
    expect(n8n.status).toBe(200)
    expect((await n8n.json()).promptNovo).toContain('Fale de forma calorosa')
  })

  it('desfazer depois de outra mudança: recusa', async () => {
    await alterarPersonalidade('emp-1', pedido({ tratamento: 'senhor' }, { simular: false }), 'restaurante')
    mockAgente.behaviorSettings = { personalidade: { tratamento: 'voce' } }
    await expect(desfazerAlteracao('emp-1', { id: 'mudanca-1', motivo: 'Voltar', simular: false })).rejects.toThrow('mudou depois')
  })
})
