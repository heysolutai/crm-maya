/**
 * v1.88 - O que buscar_conhecimento devolve.
 *  - Maestro: itens com a nota de semelhanca e a instrucao de usar so o que
 *    responde DIRETAMENTE (assunto parecido nao vale); sem item: aviso claro.
 *  - n8n (POST /api/ai-tools): exatamente os textos de antes.
 */

const mockSearch = jest.fn()

jest.mock('@/lib/db', () => ({ prisma: {} }))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
jest.mock('@/lib/ai/embeddings', () => ({
  resolveOpenAiKey: jest.fn().mockResolvedValue('sk-teste'),
  generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
}))
jest.mock('@/lib/vector-db', () => ({ searchFaq: (...a: unknown[]) => mockSearch(...a) }))

import { NATIVE_TOOLS } from '@/lib/ai-tools/native'
import { BASE_SEM_RESPOSTA, textoDaBaseParaOMaestro } from '@/lib/ai-tools/base-conhecimento'
import type { ToolContext } from '@/lib/ai-tools/types'

const buscar = NATIVE_TOOLS.find((t) => t.name === 'buscar_conhecimento')!
const ctx = (n8n: boolean) => ({ knowledge: 'faq_maison', empresa: { id: 'company-1' }, ...(n8n ? { n8n: true } : {}) }) as unknown as ToolContext

const HORARIO = { text: 'Horário de funcionamento: seg a sex 10h-19h, sáb 9h-14h.', score: 0.612 }
const LONGE = { text: 'Estacionamento conveniado na rua de trás.', score: 0.18 }

beforeEach(() => mockSearch.mockReset())

describe('Maestro', () => {
  it('itens com a nota e a instrução de usar só o que responde diretamente', async () => {
    mockSearch.mockResolvedValue([HORARIO, LONGE])
    const r = await buscar.run(ctx(false), { pergunta: 'Vocês abrem no feriado de 25/12?' })

    expect(r.ok).toBe(true)
    expect(r.result).toContain('Use só o que responde DIRETAMENTE')
    expect(r.result).toContain('perguntou de feriado e o item fala do horário normal')
    expect(r.result).toContain('1. (semelhança 0,61) Horário de funcionamento')
    expect(r.result).not.toContain('Estacionamento') // abaixo da nota mínima
  })

  it('nada parecido: aviso claro de que nenhum item responde', async () => {
    mockSearch.mockResolvedValue([LONGE])
    const r = await buscar.run(ctx(false), { pergunta: 'Posso comprar o véu?' })
    expect(r.result).toBe(BASE_SEM_RESPOSTA)
  })
})

describe('n8n: textos de antes', () => {
  it('itens sem nota e sem instrução nova', async () => {
    mockSearch.mockResolvedValue([HORARIO])
    const r = await buscar.run(ctx(true), { pergunta: 'Horário?' })
    expect(r.result).toBe('1. Horário de funcionamento: seg a sex 10h-19h, sáb 9h-14h.')
  })

  it('nada encontrado: o aviso de sempre', async () => {
    mockSearch.mockResolvedValue([])
    const r = await buscar.run(ctx(true), { pergunta: 'x' })
    expect(r.result).toBe('Nada encontrado na base de conhecimento sobre isso. Não invente: diga que vai verificar.')
  })
})

it('texto nunca passa do limite', () => {
  const muitos = Array.from({ length: 4 }, (_, i) => ({ text: 'x'.repeat(2000), score: 0.9 - i * 0.1 }))
  expect(textoDaBaseParaOMaestro(muitos).length).toBeLessThanOrEqual(4000)
})
