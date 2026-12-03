/**
 * Modo Comercial (SDR), v1.83: o funil de oportunidades com a trava das
 * perguntas obrigatorias, o texto da IA sem restaurante, as ferramentas que so
 * existem no Comercial e as chaves que so mudam pelas rotas proprias.
 * Banco em memoria (sem Postgres): o que importa aqui e a regra de negocio.
 */

type Linha = Record<string, unknown>

const mockDb: {
  settings: Linha
  regras: Linha[]
  cards: Linha[]
  notas: string[]
  pausas: number
  avisos: number
  seq: number
} = { settings: {}, regras: [], cards: [], notas: [], pausas: 0, avisos: 0, seq: 0 }

function mockCombina(c: Linha, w: Linha): boolean {
  for (const [k, v] of Object.entries(w)) {
    if (k === 'OR') {
      if (!(v as Linha[]).some((o) => mockCombina(c, o))) return false
      continue
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      const cond = v as { in?: unknown[]; not?: unknown }
      if (cond.in && !cond.in.includes(c[k])) return false
      if ('not' in cond && c[k] === cond.not) return false
      continue
    }
    if (c[k] !== v) return false
  }
  return true
}

jest.mock('@/lib/db', () => ({
  prisma: {
    aiAgent: { findFirst: jest.fn(async () => ({ id: 'agente-1', toolMode: 'none' })) },
    company: {
      findUnique: jest.fn(async () => ({ settings: mockDb.settings, name: 'Acme', tradeName: null })),
      findFirst: jest.fn(async () => ({ settings: mockDb.settings, name: 'Acme', tradeName: null })),
    },
    companyIntegration: { findMany: jest.fn(async () => []) },
    handoffRule: {
      count: jest.fn(async () => mockDb.regras.length),
      findFirst: jest.fn(async (q: { where: Linha }) => mockDb.regras.find((r) => mockCombina(r, q.where)) ?? null),
      findMany: jest.fn(async () => mockDb.regras),
      createMany: jest.fn(async (q: { data: Linha[] }) => {
        for (const d of q.data) mockDb.regras.push({ id: `regra-${++mockDb.seq}`, isActive: true, flowMode: 'coletar', introMessage: '', introImages: [], responseMode: 'adaptar', notifyPhones: [], ...d })
        return { count: q.data.length }
      }),
    },
    handoffRequest: {
      findFirst: jest.fn(async (q: { where: Linha }) => {
        const achados = mockDb.cards.filter((c) => mockCombina(c, q.where))
        return achados[achados.length - 1] ?? null
      }),
      create: jest.fn(async (q: { data: Linha }) => {
        const card = { id: `card-${++mockDb.seq}`, createdAt: new Date(), forwardedAt: null, firstResponseAt: null, closedAt: null, ...q.data }
        mockDb.cards.push(card)
        return { id: card.id }
      }),
      update: jest.fn(async (q: { where: { id: string }; data: Linha }) => {
        const card = mockDb.cards.find((c) => c.id === q.where.id)
        if (card) Object.assign(card, q.data)
        return card
      }),
    },
    conversation: {
      findFirst: jest.fn(async () => ({ tags: [] })),
      update: jest.fn(async () => ({ clientId: 'cliente-1' })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    conversationNote: {
      create: jest.fn(async (q: { data: { note: string } }) => {
        mockDb.notas.push(q.data.note)
        return { id: 'nota', note: q.data.note, creator: null }
      }),
    },
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn(async () => undefined) }))
jest.mock('@/lib/ai/pause', () => ({
  pauseClientAI: jest.fn(async () => {
    mockDb.pausas++
  }),
}))
jest.mock('@/lib/conversations/events', () => ({ logConversationEvent: jest.fn(async () => undefined) }))
jest.mock('@/lib/solicitacoes/avisos', () => ({
  avisarEquipe: jest.fn(async () => {
    mockDb.avisos++
  }),
}))

import type { ToolContext } from '@/lib/ai-tools/types'
import { atualizarQualificacao, encaminharParaEspecialista, marcarForaDoPerfilTool, registrarInteresse } from '@/lib/ai-tools/comercial'
import { buildCapabilitiesPrompt, listCompanyTools, resolveCompanyTool, toFunctions } from '@/lib/ai-tools/registry'
import { enabledNativeNames, getNativeTool } from '@/lib/ai-tools/native'
import { montarSystemPrompt } from '@/lib/maestro/prompt'
import { garantirRegras } from '@/lib/solicitacoes/servico'
import { etapaDe, funisDoTipo } from '@/lib/solicitacoes/funis'
import { faltaQualificar, juntarDuvidas, lerQualificacao, qualificacaoSchema, type QualificacaoComercial } from '@/lib/comercial/qualificacao'
import { manterChavesProtegidas, tipoNegocio } from '@/lib/tipoNegocio'

const QUALIFICACAO: QualificacaoComercial = {
  interesse: 'Perguntou preço ou descreveu uma necessidade',
  naoInteresse: 'Só cumprimentou',
  perguntas: [
    { rotulo: 'Porte da empresa', pergunta: 'Quantas pessoas trabalham aí?', obrigatoria: true },
    { rotulo: 'Necessidade', pergunta: 'O que quer resolver?', obrigatoria: true },
    { rotulo: 'Prazo', pergunta: '', obrigatoria: false },
  ],
  foraDoPerfil: 'empresa com menos de 5 pessoas',
  mensagemForaDoPerfil: 'Obrigado, {nome}! Hoje a {empresa} atende só empresas maiores.',
}

const ctx = {
  empresa: { id: 'empresa-1', nome: 'Acme' },
  conversa: { id: 'conversa-1', codigo: null },
  cliente: { id: 'cliente-1', nome: 'Ana Souza', telefone: '5511999990000' },
} as unknown as ToolContext

async function prepararEmpresaComercial(q: QualificacaoComercial = QUALIFICACAO) {
  mockDb.settings = { segment: 'comercial', comercial: { qualificacao: q } }
  mockDb.regras = []
  mockDb.cards = []
  mockDb.notas = []
  mockDb.pausas = 0
  mockDb.avisos = 0
  await garantirRegras('empresa-1')
}

const doCard = () => mockDb.cards[mockDb.cards.length - 1]

describe('tipo de negocio', () => {
  it('so "comercial" exato liga o Comercial', () => {
    expect(tipoNegocio({ segment: 'comercial' })).toBe('comercial')
    for (const s of [null, {}, { segment: 'Comercial' }, { segment: 'restaurante' }, { segment: 'clinica' }, 'comercial']) {
      expect(tipoNegocio(s)).toBe('restaurante')
    }
  })

  it('rotas genericas nao mudam o tipo nem a qualificacao', () => {
    const atual = { segment: 'comercial', comercial: { qualificacao: { interesse: 'x' } }, ai_pause_minutes: 5 }
    expect(manterChavesProtegidas(atual, { ...atual, segment: 'restaurante', comercial: null, ai_pause_minutes: 10 })).toEqual({
      segment: 'comercial',
      comercial: { qualificacao: { interesse: 'x' } },
      ai_pause_minutes: 10,
    })
    // Restaurante: ninguem consegue ligar o Comercial por uma rota generica.
    expect(manterChavesProtegidas({ ai_pause_minutes: 5 }, { segment: 'comercial', ai_pause_minutes: 5 })).toEqual({ ai_pause_minutes: 5 })
  })
})

describe('qualificacao', () => {
  it('confere as obrigatorias sem ligar para acento e caixa', () => {
    expect(faltaQualificar(QUALIFICACAO, {})).toEqual(['Porte da empresa', 'Necessidade'])
    expect(faltaQualificar(QUALIFICACAO, { 'porte da empresa': '30 pessoas', Necessidade: 'não informado' })).toEqual(['Necessidade'])
    expect(faltaQualificar(QUALIFICACAO, { 'Porte da Empresa': 30, necessidade: 'organizar vendas' })).toEqual([])
  })

  it('valida nomes repetidos e reservados', () => {
    const repetida = { ...QUALIFICACAO, perguntas: [...QUALIFICACAO.perguntas, { rotulo: 'porte da EMPRESA', pergunta: '', obrigatoria: false }] }
    expect(qualificacaoSchema.safeParse(repetida).success).toBe(false)
    const reservada = { ...QUALIFICACAO, perguntas: [{ rotulo: 'Dúvidas pendentes', pergunta: '', obrigatoria: false }] }
    expect(qualificacaoSchema.safeParse(reservada).success).toBe(false)
    expect(qualificacaoSchema.safeParse(QUALIFICACAO).success).toBe(true)
  })

  it('le o padrao quando nada foi salvo e junta duvidas sem repetir', () => {
    expect(lerQualificacao({}).perguntas.length).toBeGreaterThan(0)
    expect(juntarDuvidas('Tem app? | Aceita boleto?', 'tem APP?\nFaz integração?')).toBe('Tem app? | Aceita boleto? | Faz integração?')
  })
})

describe('funil de oportunidades (Comercial)', () => {
  it('nasce com as regras comerciais (sem evento personalizado)', async () => {
    await prepararEmpresaComercial()
    const chaves = mockDb.regras.map((r) => r.key)
    expect(chaves).toEqual(expect.arrayContaining(['lead_qualificado', 'pediu_atendente', 'cliente_atual', 'outros_assuntos', 'falha_ia']))
    expect(chaves).not.toContain('evento_personalizado')
    expect(chaves).not.toContain('duvida_sem_resposta')
  })

  it('interesse abre UM card em qualificacao, sem aviso nem pausa', async () => {
    await prepararEmpresaComercial()
    const primeira = await registrarInteresse.run(ctx, { resumo: 'Quer organizar o atendimento' })
    const segunda = await registrarInteresse.run(ctx, { resumo: 'Quer organizar o atendimento da equipe' })
    // v1.89: a segunda chamada avisa a IA que ja estava registrado (ela chamava quase toda mensagem).
    expect(primeira.result).toContain('Interesse registrado.')
    expect(segunda.result).toContain('Não chame registrar_interesse de novo')
    expect(mockDb.cards).toHaveLength(1)
    expect(doCard()).toMatchObject({ funnel: 'eventos', stage: 'interesse', summary: 'Quer organizar o atendimento da equipe' })
    expect(mockDb.avisos).toBe(0)
    expect(mockDb.pausas).toBe(0)
  })

  it('trava o encaminhamento sem as obrigatorias e libera com elas', async () => {
    await prepararEmpresaComercial()
    await registrarInteresse.run(ctx, { resumo: 'Quer o plano' })
    const barrado = await encaminharParaEspecialista.run(ctx, { resumo: 'Quer o plano', categoria: 'lead_qualificado' })
    expect(barrado.result).toContain('falta qualificar Porte da empresa, Necessidade')
    expect(doCard().stage).toBe('interesse')
    expect(mockDb.avisos).toBe(0)

    const r = await atualizarQualificacao.run(ctx, { respostas: 'porte da empresa: 30 pessoas', duvidas: 'Tem integração com ERP?' })
    expect(r.result).toContain('Ainda falta qualificar: Necessidade')
    expect(doCard().data).toMatchObject({ 'Porte da empresa': '30 pessoas', 'Dúvidas pendentes': 'Tem integração com ERP?' })
    expect(doCard().stage).toBe('interesse')

    const ok = await encaminharParaEspecialista.run(ctx, {
      resumo: 'Quer o plano para 30 pessoas',
      categoria: 'lead_qualificado',
      respostas: 'Necessidade: organizar vendas',
      dados: 'Nome completo: Ana Souza; Melhor horário para contato: 14h',
    })
    expect(ok.result).toContain('Oportunidades › Lead qualificado')
    expect(mockDb.cards).toHaveLength(1)
    expect(doCard()).toMatchObject({ stage: 'novo' })
    expect(doCard().forwardedAt).toBeInstanceOf(Date)
    expect(doCard().data).toMatchObject({ 'Porte da empresa': '30 pessoas', Necessidade: 'organizar vendas', 'Nome completo': 'Ana Souza' })
    expect(mockDb.pausas).toBe(1)
    expect(mockDb.notas.some((n) => n.includes('Oportunidades › Lead qualificado'))).toBe(true)
  })

  it('lead que pede o especialista passa, marcado como qualificacao incompleta', async () => {
    await prepararEmpresaComercial()
    const r = await encaminharParaEspecialista.run(ctx, { resumo: 'Quer falar com vendedor', categoria: 'lead_qualificado', pedido_do_lead: true })
    expect(r.result).toContain('Oportunidades')
    expect(doCard()).toMatchObject({ stage: 'novo' })
    expect(doCard().data).toMatchObject({ Qualificação: 'incompleta (o lead pediu o especialista)' })
  })

  it('fora do perfil so a partir da qualificacao; com o especialista, nao mexe', async () => {
    await prepararEmpresaComercial()
    await registrarInteresse.run(ctx, { resumo: 'Quer o plano' })
    const r = await marcarForaDoPerfilTool.run(ctx, { motivo: 'Empresa com 2 pessoas' })
    expect(r.result).toContain('Obrigado, Ana! Hoje a Acme atende só empresas maiores.')
    expect(doCard()).toMatchObject({ stage: 'fora_do_perfil', data: { 'Motivo (fora do perfil)': 'Empresa com 2 pessoas' } })
    expect(doCard().closedAt).toBeInstanceOf(Date)

    await prepararEmpresaComercial()
    await encaminharParaEspecialista.run(ctx, { resumo: 'x', pedido_do_lead: true })
    const nada = await marcarForaDoPerfilTool.run(ctx, { motivo: 'mudou de ideia' })
    expect(nada.result).toContain('já está com um especialista')
    expect(doCard().stage).toBe('novo')
  })

  it('"Fora do perfil" e etapa so do Comercial', () => {
    expect(etapaDe('eventos', 'fora_do_perfil', 'comercial')?.final).toBe(true)
    expect(etapaDe('eventos', 'fora_do_perfil')).toBeUndefined()
    expect(funisDoTipo('comercial').eventos.label).toBe('Oportunidades')
    expect(funisDoTipo('restaurante').eventos.label).toBe('Eventos personalizados')
  })
})

describe('o que a IA recebe no Comercial', () => {
  it('sem restaurante, com a qualificacao e os especialistas', async () => {
    await prepararEmpresaComercial()
    const tools = await listCompanyTools('empresa-1', { agentId: 'agente-1' })
    const nomes = tools.map((t) => t.name)
    expect(nomes).toEqual(
      expect.arrayContaining(['buscar_conhecimento', 'transferir_para_humano', 'registrar_interesse', 'atualizar_qualificacao', 'encaminhar_para_especialista', 'marcar_fora_do_perfil'])
    )
    expect(nomes).not.toContain('encaminhar_para_eventos')
    expect(nomes).not.toContain('consultar_agenda')

    const prompt = montarSystemPrompt({
      config: { promptBase: 'Você é a Bia, SDR da [company_name].', usarEmojis: false },
      empresaNome: 'Acme',
      clienteNome: 'Ana',
      codigoConversa: null,
      capacidades: buildCapabilitiesPrompt(tools, { tipo: 'comercial' }),
      primeiraResposta: true,
      agora: new Date('2026-12-01T15:00:00Z'),
      tipo: 'comercial',
    })
    const funcoes = JSON.stringify(toFunctions(tools))
    for (const proibida of [/card[aá]pio/i, /reserva/i, /restaurante/i, /\bda casa\b/i, /evento personalizado/i]) {
      expect(prompt).not.toMatch(proibida)
      expect(funcoes).not.toMatch(proibida)
    }
    expect(prompt).toContain('Você é a Bia, SDR da Acme.')
    expect(prompt).toContain('### Qualificação e encaminhamento ao especialista')
    expect(prompt).toContain('- Porte da empresa: "Quantas pessoas trabalham aí?"')
    expect(prompt).toContain('Fora do perfil quando: empresa com menos de 5 pessoas.')
    expect(prompt).toContain('categoria "lead_qualificado"')
    expect(prompt).toContain('A dúvida do lead vem primeiro')
  })

  it('sem criterio de fora do perfil, a IA nao desqualifica sozinha', async () => {
    await prepararEmpresaComercial({ ...QUALIFICACAO, foraDoPerfil: '' })
    const nomes = (await listCompanyTools('empresa-1', { agentId: 'agente-1' })).map((t) => t.name)
    expect(nomes).not.toContain('marcar_fora_do_perfil')
  })

  it('o funil e uma chave so na tela e restaurante nunca executa as ferramentas do Comercial', async () => {
    expect(enabledNativeNames({ segment: 'comercial', ai_native_tools: ['buscar_conhecimento'] })).toEqual(['buscar_conhecimento'])
    expect(enabledNativeNames({ segment: 'comercial', ai_native_tools: ['qualificar_leads', 'encaminhar_para_eventos'] })).toEqual([
      'registrar_interesse',
      'atualizar_qualificacao',
      'encaminhar_para_especialista',
      'marcar_fora_do_perfil',
    ])
    expect(getNativeTool('buscar_conhecimento', 'comercial')?.description).not.toMatch(/card[aá]pio/i)
    expect(getNativeTool('registrar_interesse')).toBeUndefined()

    mockDb.settings = {}
    expect(await resolveCompanyTool('empresa-1', 'registrar_interesse')).toBeNull()
    expect(await resolveCompanyTool('empresa-1', 'encaminhar_para_especialista')).toBeNull()
    mockDb.settings = { segment: 'comercial' }
    expect(await resolveCompanyTool('empresa-1', 'encaminhar_para_eventos')).toBeNull()
    expect((await resolveCompanyTool('empresa-1', 'encaminhar_para_especialista'))?.name).toBe('encaminhar_para_especialista')
  })
})
