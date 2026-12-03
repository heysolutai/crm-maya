/**
 * v1.88 - Raciocinio no Maestro (piloto da Maison, 02-03/12/2026).
 *
 *  - GPT-5.4 e 5.6 com raciocinio (low/medium/high) vao pela Responses API: no
 *    Chat Completions o reasoning_effort com ferramentas volta HTTP 400.
 *    Com "none" seguem no Chat Completions, como sempre.
 *  - Rede de seguranca: fornecedor recusou o raciocinio (400 no parametro de
 *    raciocinio) antes de qualquer ferramenta rodar -> repete UMA vez sem
 *    raciocinio, em vez de mandar a conversa para a equipe.
 */

import { formatoDaChamada, raciocinioDeRecuo } from '@/lib/aiConfig'
import { lerConfigMaestro } from '@/lib/maestro/config'
import { conversar, type ParamsConversa } from '@/lib/maestro/llm'
import { ErroModelo } from '@/lib/maestro/llm-comum'

const URL_CHAT = 'https://api.openai.com/v1/chat/completions'
const URL_RESPONSES = 'https://api.openai.com/v1/responses'

describe('formato da chamada', () => {
  it('GPT-5.6 Luna e 5.4 Mini: "none" no Chat Completions, com raciocinio na Responses', () => {
    for (const m of ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.4-mini-2026-03-17', 'gpt-5.4-nano-2026-03-17']) {
      expect(formatoDaChamada(m, 'none')).toBe('chat')
      expect(formatoDaChamada(m, null)).toBe('chat')
      expect(formatoDaChamada(m, 'low')).toBe('responses')
      expect(formatoDaChamada(m, 'high')).toBe('responses')
    }
  })

  it('os outros modelos nao mudam', () => {
    expect(formatoDaChamada('gpt-6.1-terra', 'low')).toBe('responses')
    expect(formatoDaChamada('gpt-4.1-mini-2025-04-14', null)).toBe('chat')
    expect(formatoDaChamada('gpt-6-luna', 'none')).toBe('chat')
    expect(formatoDaChamada('claude-haiku-5-5', 'low')).toBe('messages')
  })

  it('config do agente: o formato acompanha o raciocinio salvo', () => {
    const agente = (raciocinio: string) => ({
      prompts: {},
      behaviorSettings: { preferred_model: 'gpt-5.6-luna', model_provider: 'openai', reasoning_effort: raciocinio },
    })
    expect(lerConfigMaestro(agente('low'))).toMatchObject({ modelo: 'gpt-5.6-luna', raciocinio: 'low', formato: 'responses' })
    expect(lerConfigMaestro(agente('none'))).toMatchObject({ modelo: 'gpt-5.6-luna', raciocinio: 'none', formato: 'chat' })
  })

  it('nivel de recuo: "none" se o modelo aceita, senao nao envia', () => {
    expect(raciocinioDeRecuo('gpt-5.6-luna')).toBe('none')
    expect(raciocinioDeRecuo('claude-haiku-5-5')).toBe('none')
    expect(raciocinioDeRecuo('gpt-6.2-sol')).toBeNull()
  })
})

describe('rede de seguranca: fornecedor recusou o raciocinio', () => {
  const resposta = (status: number, corpo: unknown) =>
    ({ ok: status < 400, status, headers: new Headers(), json: async () => corpo }) as unknown as Response
  const recusa = () => resposta(400, { error: { code: 'unsupported_parameter', param: 'reasoning_effort' } })
  const ok = (texto: string) => resposta(200, { choices: [{ message: { content: texto } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })

  const ferramenta = {
    type: 'function' as const,
    function: {
      name: 'buscar_conhecimento',
      description: 'x',
      parameters: { type: 'object' as const, properties: {}, required: [] as string[], additionalProperties: false as const },
    },
  }
  const base = (extra: Partial<ParamsConversa> = {}): ParamsConversa => ({
    apiKey: 'sk-teste',
    modelo: 'gpt-5.6-luna',
    fornecedor: 'openai',
    formato: 'responses',
    temperatura: null,
    raciocinio: 'low',
    system: 'Você é a assistente.',
    historico: [{ role: 'user', content: 'Oi' }],
    tools: [ferramenta],
    executar: jest.fn().mockResolvedValue({ ok: true, texto: 'resultado' }),
    ...extra,
  })

  let chamadas: { url: string; corpo: Record<string, unknown> }[] = []
  const fetchComRespostas = (...respostas: Response[]) => {
    chamadas = []
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      chamadas.push({ url, corpo: JSON.parse(init.body) })
      const r = respostas.shift()
      if (!r) throw new Error('chamada a mais')
      return r
    }) as unknown as typeof fetch
  }

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => jest.restoreAllMocks())

  it('repete uma vez sem raciocinio, no formato de sempre, e avisa', async () => {
    fetchComRespostas(recusa(), ok('Oi! Como posso ajudar?'))

    const r = await conversar(base())

    expect(r.texto).toBe('Oi! Como posso ajudar?')
    expect(r.raciocinioRecusado).toBe('low')
    expect(chamadas.map((c) => c.url)).toEqual([URL_RESPONSES, URL_CHAT])
    expect(chamadas[1].corpo.reasoning_effort).toBe('none')
  })

  it('outra recusa (nao e o raciocinio): nao repete', async () => {
    fetchComRespostas(resposta(400, { error: { code: 'invalid_value', param: 'messages' } }))

    await expect(conversar(base({ formato: 'chat', modelo: 'gpt-5.1-2025-11-13' }))).rejects.toBeInstanceOf(ErroModelo)
    expect(chamadas).toHaveLength(1)
  })

  it('ja estava sem raciocinio: nao repete', async () => {
    fetchComRespostas(recusa())

    await expect(conversar(base({ raciocinio: 'none', formato: 'chat' }))).rejects.toBeInstanceOf(ErroModelo)
    expect(chamadas).toHaveLength(1)
  })

  it('uma ferramenta ja rodou: nao repete (rodaria a acao de novo)', async () => {
    const pediuFerramenta = resposta(200, {
      choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'buscar_conhecimento', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    })
    fetchComRespostas(pediuFerramenta, recusa())
    const p = base({ formato: 'chat', modelo: 'gpt-5.1-2025-11-13' })

    await expect(conversar(p)).rejects.toBeInstanceOf(ErroModelo)
    expect(p.executar).toHaveBeenCalledTimes(1)
    expect(chamadas).toHaveLength(2)
  })
})
