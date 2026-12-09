/**
 * v1.111 - Modo simples do agente Comercial (SDR).
 *  - o formulário monta o texto da IA (campo vazio não vira seção);
 *  - o texto gerado é reconhecido como modo simples; o restaurante não muda;
 *  - o Maestro remonta o texto do formulário certo (Comercial ≠ restaurante);
 *  - o histórico guarda o formulário do Comercial (restaurar volta os campos);
 *  - MCP: alterar_campos do Comercial no modo simples; campo do restaurante é
 *    recusado; editar o texto no modo simples é recusado; sem texto, o
 *    primeiro vem por prompt_novo; no avançado, o texto livre segue valendo.
 */

const mockAgente: { prompts: unknown; engine: string } = { prompts: {}, engine: 'maestro' }
const mockGravado: Array<Record<string, unknown>> = []

jest.mock('@/lib/db', () => ({
  prisma: {
    aiAgent: {
      findFirst: jest.fn(async () => ({
        id: 'ag-1',
        name: 'SDR',
        isActive: true,
        onlyPhone: null,
        engine: mockAgente.engine,
        prompts: mockAgente.prompts,
        behaviorSettings: {},
        apiKeys: {},
        inboxes: [],
      })),
      updateMany: jest.fn(async (q: { data: { prompts: Record<string, unknown> } }) => {
        mockGravado.push(q.data.prompts)
        return { count: 1 }
      }),
    },
  },
}))
jest.mock('@/lib/api/auth', () => ({ authenticate: async () => ({ companyId: 'emp-1' }) }))
jest.mock('@/lib/tipoNegocio.server', () => ({ tipoDaEmpresa: async () => 'comercial' }))
jest.mock('@/lib/ai-tools/registry', () => ({ listCompanyTools: jest.fn(async () => []), buildCapabilitiesPrompt: jest.fn(() => '') }))

import { NextRequest } from 'next/server'
import { PATCH } from '@/app/api/ai-configurations/prompt/route'
import { buildPromptComercial, DEFAULT_FORM_COMERCIAL, normalizarFormComercial, type FormComercial } from '@/lib/agentComercialConfig'
import { buildPromptCompleto, DEFAULT_SIMPLE_FORM } from '@/lib/agentSimpleConfig'
import { formularioQueGerou, modoDoPrompt } from '@/lib/promptModo'
import { historicoComTroca, marcaDoPrompt } from '@/lib/promptHistorico'
import { textoDoAgente } from '@/lib/maestro/config'

const FORM: FormComercial = {
  ...DEFAULT_FORM_COMERCIAL,
  aiName: 'Sofia',
  companyName: 'Clínica Vitta',
  greeting: 'Oi, {nome}! Aqui é a Sofia, da Clínica Vitta. {resposta}',
  offer: 'Implantes e lentes de contato dental para adultos em Goiânia.',
  about: '15 anos de mercado e planejamento digital 3D.',
  qualify: 'Entender a necessidade, depois a urgência, depois o orçamento.',
  objections: '"Está caro" → mostrar o parcelamento.\n- "Vou pensar" → oferecer avaliação sem compromisso.',
  limitations: 'Não dar preço fechado sem avaliação.',
}
const SIMPLES = { simple_comercial: FORM, prompt_completo: buildPromptComercial(FORM) }

beforeEach(() => {
  mockGravado.length = 0
  mockAgente.engine = 'maestro'
  mockAgente.prompts = SIMPLES
})

describe('o texto montado pelo formulário', () => {
  it('quem é, objetivo, saudação, oferta, qualificação, objeções e o que nunca fazer', () => {
    const t = SIMPLES.prompt_completo
    expect(t.startsWith('Você é Sofia, SDR da Clínica Vitta.')).toBe(true)
    expect(t).toContain('## OBJETIVO\nEntender o que o lead precisa')
    expect(t).toContain('## SAUDAÇÃO INICIAL\nNa sua primeira resposta da conversa, use a saudação abaixo')
    expect(t).toContain('## O QUE A EMPRESA OFERECE\nImplantes e lentes')
    expect(t).toContain('- Nesta empresa: Entender a necessidade, depois a urgência, depois o orçamento.')
    expect(t).toContain('## OBJEÇÕES COMUNS\n- "Está caro" → mostrar o parcelamento.\n- "Vou pensar"')
    expect(t).toContain('- Não prometa desconto, prazo ou condição que não esteja na base de conhecimento.\n- Não dar preço fechado sem avaliação.')
  })

  it('campo vazio não vira seção', () => {
    const t = buildPromptComercial({ ...DEFAULT_FORM_COMERCIAL, aiName: 'Léo' })
    expect(t).not.toContain('SAUDAÇÃO INICIAL')
    expect(t).not.toContain('O QUE A EMPRESA OFERECE')
    expect(t).not.toContain('OBJEÇÕES')
    expect(t).not.toContain('LINKS')
    expect(t).toContain('## O QUE NUNCA FAZER')
  })

  it('lixo salvo de fora fica de fora', () => {
    expect(normalizarFormComercial({ aiName: 'Sofia', template: '{{x}}', offer: 3 })).toEqual({ ...DEFAULT_FORM_COMERCIAL, aiName: 'Sofia' })
  })
})

describe('modo em uso e o motor', () => {
  it('texto do formulário do Comercial = modo simples; editado à mão = avançado', () => {
    expect(formularioQueGerou(SIMPLES, SIMPLES.prompt_completo)).toBe('comercial')
    expect(modoDoPrompt(SIMPLES)).toBe('simples')
    expect(modoDoPrompt({ ...SIMPLES, prompt_completo: `${SIMPLES.prompt_completo}\nUma frase a mais.` })).toBe('avancado')
  })

  it('o restaurante continua igual', () => {
    const rest = { simple: { ...DEFAULT_SIMPLE_FORM, aiName: 'Ana' }, prompt_completo: buildPromptCompleto({ ...DEFAULT_SIMPLE_FORM, aiName: 'Ana' }) }
    expect(formularioQueGerou(rest, rest.prompt_completo)).toBe('restaurante')
    expect(textoDoAgente(rest)).toBe(buildPromptCompleto({ ...DEFAULT_SIMPLE_FORM, aiName: 'Ana' }))
  })

  it('o Maestro remonta o texto do Comercial (e não o do restaurante)', () => {
    expect(textoDoAgente({ ...SIMPLES, simple: DEFAULT_SIMPLE_FORM })).toBe(buildPromptComercial(FORM))
  })

  it('o histórico guarda o formulário do Comercial', () => {
    const [versao] = historicoComTroca(SIMPLES, 'Outro texto escrito à mão, bem maior que cinquenta caracteres.', 'tela')
    expect(versao.simple_comercial).toEqual(FORM)
    expect(versao.simple).toBeUndefined()
  })
})

describe('MCP (alterar_campos / alterar_prompt) no Comercial', () => {
  const patch = (corpo: Record<string, unknown>) =>
    PATCH(
      new NextRequest('http://localhost/api/ai-configurations/prompt', {
        method: 'PATCH',
        body: JSON.stringify({
          id: '11111111-1111-4111-8111-111111111111',
          versao: marcaDoPrompt(String((mockAgente.prompts as Record<string, unknown>).prompt_completo ?? '')),
          motivo: 'Ajuste do Hermes',
          ...corpo,
        }),
        headers: { 'Content-Type': 'application/json' },
      })
    )

  it('modo simples: muda os campos do Comercial e regrava o texto', async () => {
    const r = await patch({ campos: { oferta: 'Clareamento e lentes.' } })
    expect(r.status).toBe(200)
    expect(mockGravado[0].simple_comercial).toMatchObject({ offer: 'Clareamento e lentes.', aiName: 'Sofia' })
    expect(mockGravado[0].prompt_completo).toBe(buildPromptComercial({ ...FORM, offer: 'Clareamento e lentes.' }))
  })

  it('campo do restaurante no Comercial: recusado', async () => {
    const r = await patch({ campos: { endereco: 'Rua A, 1' }, simular: true })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toContain('não existe no modo simples do Comercial')
  })

  it('editar o texto direto no modo simples: recusado (use os campos)', async () => {
    const r = await patch({ trocar: 'Você é Sofia', por: 'Você é Ana', simular: true })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toContain('alterar_campos')
  })

  it('modo avançado: os campos são recusados e o texto livre vale', async () => {
    mockAgente.prompts = { prompt_completo: 'Você é a Ana, SDR da Acme. Texto livre escrito à mão, com mais de cinquenta caracteres.' }
    expect((await patch({ campos: { oferta: 'X' }, simular: true })).status).toBe(409)
    expect((await patch({ trocar: 'Ana', por: 'Bia', simular: true })).status).toBe(200)
  })

  it('sem texto: o primeiro vem por prompt_novo', async () => {
    mockAgente.prompts = {}
    const r = await patch({ prompt_novo: 'Você é a Ana, SDR da Acme. Primeiro texto, com mais de cinquenta caracteres.', simular: true })
    expect(r.status).toBe(200)
  })

  it('v1.112: trocar_modo passa o agente do avançado para o modo simples (com prévia)', async () => {
    mockAgente.prompts = { prompt_completo: 'Você é a Ana, SDR da Acme. Texto livre escrito à mão, com mais de cinquenta caracteres.' }
    expect((await patch({ campos: { nome_ia: 'Ana' }, simular: true })).status).toBe(409)
    const r = await patch({ campos: { nome_ia: 'Ana', nome_empresa: 'Acme' }, trocar_modo: true, simular: true })
    expect(r.status).toBe(200)
    const corpo = await r.json()
    expect(corpo).toMatchObject({ modo: 'avancado', modoDepois: 'simples' })
    expect(corpo.promptNovo).toBe(buildPromptComercial({ ...DEFAULT_FORM_COMERCIAL, aiName: 'Ana', companyName: 'Acme' }))
  })

  it('v1.112: restaurar com trocar_modo volta uma versão do outro modo', async () => {
    const livre = 'Você é a Ana, SDR da Acme. Texto livre escrito à mão, com mais de cinquenta caracteres.'
    mockAgente.prompts = { ...SIMPLES, historico: [{ prompt: livre, trocadoEm: '2026-12-09T10:00:00.000Z', origem: 'mcp' }] }
    expect((await patch({ restaurar: 1, simular: true })).status).toBe(409)
    const r = await patch({ restaurar: 1, trocar_modo: true, simular: true })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ modo: 'simples', modoDepois: 'avancado', promptNovo: livre })
  })
})
