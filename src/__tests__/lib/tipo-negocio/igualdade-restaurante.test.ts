/**
 * Garantia do "Tipo de negocio" (v1.83): o que a IA de RESTAURANTE recebe tem
 * que sair IDENTICO, letra por letra, ao que saia antes do modo Comercial
 * existir. O snapshot foi gravado na v1.82, antes de qualquer mudanca; se este
 * teste falhar, algum texto de restaurante mudou e isso precisa ser explicado.
 *
 * Cobre: prompt de sistema inteiro (as 4 partes), roteiro das ferramentas
 * (Maestro e n8n), definicao das funcoes que o modelo recebe, ferramentas
 * nativas, funis, regras padrao e as respostas das regras.
 */

type Linha = Record<string, unknown>

const mockEstado: {
  settings: unknown
  agente: { id: string; toolMode: string } | null
  integracoes: Linha[]
  regras: Linha[]
  criadas: unknown[]
} = { settings: {}, agente: null, integracoes: [], regras: [], criadas: [] }

jest.mock('@/lib/db', () => ({
  prisma: {
    aiAgent: { findFirst: jest.fn(async () => mockEstado.agente) },
    company: {
      findUnique: jest.fn(async () => ({ settings: mockEstado.settings })),
      findFirst: jest.fn(async () => ({ settings: mockEstado.settings, name: 'Casa Teste', tradeName: null })),
    },
    companyIntegration: { findMany: jest.fn(async () => mockEstado.integracoes) },
    handoffRule: {
      count: jest.fn(async () => mockEstado.regras.length),
      findFirst: jest.fn(async (q: { where: { key?: string } }) => mockEstado.regras.find((r) => r.key === q.where.key) ?? null),
      findMany: jest.fn(async () => mockEstado.regras),
      createMany: jest.fn(async (q: { data: unknown[] }) => {
        mockEstado.criadas.push(...q.data)
        return { count: q.data.length }
      }),
    },
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn(async () => undefined) }))

import { REGRAS_PADRAO, type RegraPadrao } from '@/lib/solicitacoes/regras-padrao'
import { listCompanyTools, buildCapabilitiesPrompt, toFunctions } from '@/lib/ai-tools/registry'
import { NATIVE_TOOLS, DEFAULT_NATIVE_TOOLS, enabledNativeNames, apresentarEventoPersonalizado } from '@/lib/ai-tools/native'
import { montarPartesDoPrompt, montarSystemPrompt } from '@/lib/maestro/prompt'
import { FUNIS, FUNIS_VALIDOS, VARIAVEIS_RESPOSTA, etapasAbertas, etapasDeEntrada, ehPedido, preencherResposta } from '@/lib/solicitacoes/funis'
import { garantirRegras, respostaParaIA } from '@/lib/solicitacoes/servico'
import type { HandoffRule } from '@prisma/client'

const AGORA = new Date('2026-12-01T15:00:00Z')

function regraDe(r: RegraPadrao, i: number, extra: Partial<HandoffRule> = {}): HandoffRule {
  return {
    id: `regra-${i}`,
    companyId: 'empresa-1',
    funnel: r.funnel,
    key: r.key,
    name: r.name,
    tag: r.tag,
    trigger: r.trigger,
    notWhen: r.notWhen,
    examples: r.examples,
    collectFields: r.collectFields,
    askMessage: r.askMessage ?? '',
    flowMode: 'coletar',
    introMessage: '',
    introImages: [],
    responseMessage: r.responseMessage,
    responseMode: 'adaptar',
    pauseAi: r.pauseAi,
    notifyPhones: [],
    isSystem: r.isSystem ?? false,
    isActive: true,
    sortOrder: i,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...extra,
  } as HandoffRule
}

const regrasPadrao = (): HandoffRule[] => REGRAS_PADRAO.map((r, i) => regraDe(r, i))

const regrasComApresentacao = (): HandoffRule[] =>
  REGRAS_PADRAO.map((r, i) =>
    r.key === 'evento_personalizado'
      ? regraDe(r, i, {
          flowMode: 'apresentar',
          introMessage: 'Temos um espaço lindo para eventos!',
          introImages: ['https://exemplo.com/foto.jpg'],
        })
      : regraDe(r, i)
  )

function ferramentaHttp(name: string, isWrite: boolean, postActions: unknown[] = []) {
  return {
    name,
    label: name,
    aiDescription: `Descrição de ${name}`,
    promptHint: null,
    parameters: [{ key: 'data', type: 'date', description: 'Data', required: true }],
    method: 'POST',
    path: `/${name}`,
    bodyTemplate: {},
    responseTemplate: null,
    postActions,
    isWrite,
  }
}

function ferramentaMcp(toolName: string, isWrite: boolean) {
  return {
    name: `reservemaya_${toolName}`,
    label: toolName,
    aiDescription: `Descrição MCP de ${toolName}`,
    promptHint: null,
    parameters: [],
    method: 'POST',
    path: toolName,
    bodyTemplate: {},
    responseTemplate: null,
    postActions: [],
    isWrite,
    inputSchema: { type: 'object', properties: { date: { type: 'string' } }, required: ['date'] },
  }
}

const integracaoHttp = {
  enabledTools: ['verificar_disponibilidade', 'criar_reserva', 'consultar_reserva', 'cancelar_reserva'],
  config: {},
  integration: {
    id: 'int-http',
    name: 'Catálogo',
    kind: 'http',
    aiAgentId: null,
    baseUrl: 'https://exemplo.com',
    headers: {},
    configFields: [],
    tools: [
      ferramentaHttp('verificar_disponibilidade', false),
      ferramentaHttp('criar_reserva', true, [{ type: 'registrar_reserva' }]),
      ferramentaHttp('consultar_reserva', false),
      ferramentaHttp('cancelar_reserva', true),
    ],
  },
}

const nomesMcp: [string, boolean][] = [
  ['get_restaurant_info', false],
  ['check_availability', false],
  ['create_reservation', true],
  ['get_my_reservations', false],
  ['update_my_reservation', true],
  ['cancel_my_reservation', true],
  ['list_special_events', false],
  ['send_menu_pdf', true],
]

const integracaoMcp = {
  enabledTools: nomesMcp.map(([n]) => `reservemaya_${n}`),
  config: {},
  integration: {
    id: 'int-mcp',
    name: 'Reserve Maya',
    kind: 'mcp',
    aiAgentId: 'agente-1',
    baseUrl: 'https://mcp.exemplo.com',
    headers: {},
    configFields: [],
    tools: nomesMcp.map(([n, w]) => ferramentaMcp(n, w)),
  },
}

interface Cenario {
  settings: unknown
  agente: { id: string; toolMode: string } | null
  integracoes: Linha[]
  regras: HandoffRule[]
}

const CENARIOS: Record<string, Cenario> = {
  'A) Reserve Maya por MCP + nativas padrao': {
    settings: {},
    agente: { id: 'agente-1', toolMode: 'mcp' },
    integracoes: [integracaoMcp],
    regras: regrasPadrao(),
  },
  'B) Catalogo HTTP + todas as nativas + agenda': {
    settings: { ai_native_tools: ['buscar_conhecimento', 'consultar_agenda', 'transferir_para_humano', 'encaminhar_para_eventos'] },
    agente: { id: 'agente-1', toolMode: 'function_calls' },
    integracoes: [integracaoHttp],
    regras: regrasPadrao(),
  },
  'C) So nativas padrao, sem sistema de reservas': {
    settings: {},
    agente: { id: 'agente-1', toolMode: 'none' },
    integracoes: [],
    regras: regrasPadrao(),
  },
  'D) Eventos com apresentacao + MCP + segmento restaurante': {
    settings: { segment: 'restaurante', ai_native_tools: ['buscar_conhecimento', 'transferir_para_humano', 'encaminhar_para_eventos'] },
    agente: { id: 'agente-1', toolMode: 'mcp' },
    integracoes: [integracaoMcp],
    regras: regrasComApresentacao(),
  },
  'E) Nenhuma nativa ligada': {
    settings: { ai_native_tools: [] },
    agente: { id: 'agente-1', toolMode: 'none' },
    integracoes: [],
    regras: regrasPadrao(),
  },
  'F) Regras desligadas (sem categorias)': {
    settings: { ai_native_tools: ['buscar_conhecimento', 'transferir_para_humano', 'encaminhar_para_eventos'] },
    agente: { id: 'agente-1', toolMode: 'none' },
    integracoes: [],
    regras: regrasPadrao().map((r) => ({ ...r, isActive: r.isSystem })),
  },
  'G) Segmento de outro nicho escrito a mao (continua restaurante)': {
    settings: { segment: 'clinica' },
    agente: { id: 'agente-1', toolMode: 'none' },
    integracoes: [],
    regras: regrasPadrao(),
  },
}

async function montarCenario(c: Cenario) {
  mockEstado.settings = c.settings
  mockEstado.agente = c.agente
  mockEstado.integracoes = c.integracoes
  mockEstado.regras = c.regras
  const tools = await listCompanyTools('empresa-1', { agentId: c.agente?.id ?? null })
  const capacidades = buildCapabilitiesPrompt(tools)
  return {
    ferramentas: tools.map((t) => ({ name: t.name, label: t.label, source: t.source, roteiro: t.roteiro ?? null })),
    funcoes: toFunctions(tools),
    roteiroN8n: buildCapabilitiesPrompt(tools, { n8n: true }),
    prompt: montarSystemPrompt({
      config: { promptBase: 'Você é a Sofia do [company_name]. Hoje é [date], [time]. Oi [client_name]!', usarEmojis: true },
      empresaNome: 'Casa Teste',
      clienteNome: 'Maria Souza',
      codigoConversa: 'ABC123',
      capacidades,
      primeiraResposta: true,
      agora: AGORA,
    }),
  }
}

describe('restaurante: o que a IA recebe nao muda', () => {
  for (const [nome, cenario] of Object.entries(CENARIOS)) {
    it(nome, async () => {
      expect(await montarCenario(cenario)).toMatchSnapshot()
    })
  }

  it('prompt: variacoes do contexto e do texto padrao', () => {
    const base = { empresaNome: 'Casa Teste', codigoConversa: null, capacidades: '', agora: AGORA }
    const saidas = {
      semPrompt: montarPartesDoPrompt({ ...base, config: { promptBase: '   ', usarEmojis: false }, clienteNome: null }),
      semNome: montarPartesDoPrompt({ ...base, config: { promptBase: 'Oi [client_name] do [company_name]', usarEmojis: true }, clienteNome: '📞 5511999999999' }),
      jaRespondeu: montarPartesDoPrompt({ ...base, config: { promptBase: 'Texto', usarEmojis: false }, clienteNome: 'JOÃO', primeiraResposta: false }),
      avaliacao: montarPartesDoPrompt({
        ...base,
        config: { promptBase: 'Texto', usarEmojis: true },
        clienteNome: 'Ana',
        avaliacaoAtrasada: { enviadaEm: new Date('2026-11-29T13:00:00Z') },
      }),
      empresaSemNome: montarPartesDoPrompt({ ...base, empresaNome: '', config: { promptBase: 'Bem-vindo ao [company_name]', usarEmojis: true }, clienteNome: 'Ana' }),
    }
    expect(saidas).toMatchSnapshot()
  })
})

describe('restaurante: ferramentas nativas, funis e regras nao mudam', () => {
  it('ferramentas nativas', () => {
    const meta = [...NATIVE_TOOLS, apresentarEventoPersonalizado].map((t) => ({
      name: t.name,
      label: t.label,
      help: t.help,
      description: t.description,
      promptHint: t.promptHint,
      parameters: t.parameters,
      isWrite: t.isWrite,
    }))
    expect({
      meta,
      padrao: DEFAULT_NATIVE_TOOLS,
      ligadas: {
        semSettings: enabledNativeNames(null),
        vazio: enabledNativeNames({}),
        lista: enabledNativeNames({ ai_native_tools: ['buscar_conhecimento', 'xyz', 'encaminhar_para_eventos'] }),
        segmentoRestaurante: enabledNativeNames({ segment: 'restaurante' }),
        segmentoOutro: enabledNativeNames({ segment: 'clinica' }),
      },
    }).toMatchSnapshot()
  })

  it('funis e etapas', () => {
    expect({
      FUNIS,
      FUNIS_VALIDOS,
      VARIAVEIS_RESPOSTA,
      abertas: FUNIS_VALIDOS.map((f) => etapasAbertas(f)),
      entrada: FUNIS_VALIDOS.map((f) => etapasDeEntrada(f)),
      pedido: [
        ehPedido({ stage: 'interesse', interestAt: new Date(0), forwardedAt: null }),
        ehPedido({ stage: 'perdido', interestAt: new Date(0), forwardedAt: null }),
        ehPedido({ stage: 'perdido', interestAt: null, forwardedAt: null }),
        ehPedido({ stage: 'novo', interestAt: null, forwardedAt: null }),
        ehPedido({ stage: 'fechado', interestAt: new Date(0), forwardedAt: new Date(0) }),
      ],
    }).toMatchSnapshot()
  })

  it('regras padrao e respostas das regras', async () => {
    mockEstado.regras = []
    mockEstado.criadas = []
    mockEstado.settings = {}
    await garantirRegras('empresa-1')
    const respostas = regrasPadrao().map((r) =>
      respostaParaIA(r, { nome: 'Maria', resumo: 'aniversário de 30 pessoas', restaurante: 'Casa Teste' })
    )
    expect({
      REGRAS_PADRAO,
      criadasNaPrimeiraLeitura: mockEstado.criadas,
      respostas,
      exato: respostaParaIA({ ...regrasPadrao()[1], responseMode: 'exato', pauseAi: false }, { nome: '', resumo: null, restaurante: null }),
      preenchida: preencherResposta('Oi {nome}, do {restaurante}: {resumo}!', { nome: 'Ana', resumo: '', restaurante: 'Casa' }),
    }).toMatchSnapshot()
  })
})
