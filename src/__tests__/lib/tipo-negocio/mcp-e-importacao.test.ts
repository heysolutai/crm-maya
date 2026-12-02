/**
 * v1.83 (Comercial): MCP do CRM (qualificacao e ferramentas pelo tipo) e a
 * leitura de planilha da importacao da base de conhecimento.
 */

const mockBanco: { settings: unknown; mudancas: Array<Record<string, unknown>> } = { settings: {}, mudancas: [] }

jest.mock('@/lib/db', () => {
  const banco = {
    company: {
      findFirst: jest.fn(async () => ({ settings: mockBanco.settings })),
      findUnique: jest.fn(async () => ({ settings: mockBanco.settings })),
      updateMany: jest.fn(async (q: { data: { settings: unknown } }) => {
        mockBanco.settings = q.data.settings
        return { count: 1 }
      }),
    },
    configChange: {
      create: jest.fn(async (q: { data: Record<string, unknown> }) => {
        const nova = { id: `mudanca-${mockBanco.mudancas.length + 1}`, ...q.data }
        mockBanco.mudancas.push(nova)
        return nova
      }),
    },
  }
  return { prisma: { ...banco, $transaction: jest.fn(async (fn: (tx: typeof banco) => Promise<unknown>) => fn(banco)) } }
})
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn(async () => undefined) }))
jest.mock('@/lib/solicitacoes/avisos', () => ({ limparCacheEquipe: jest.fn() }))

import { alterarFerramentas, alterarQualificacao, listarFerramentas, versaoDaQualificacao } from '@/lib/mcp-crm/configuracao'
import { QUALIFICACAO_PADRAO, lerQualificacao, type QualificacaoComercial } from '@/lib/comercial/qualificacao'
import { itensDoCsv, lerCsv } from '@/components/settings/importarFaq'

jest.mock('@/lib/ai-tools/registry', () => ({
  listCompanyTools: jest.fn(async () => []),
  modoDe: (m: string | null | undefined) => (m === 'mcp' || m === 'none' ? m : 'function_calls'),
}))

const NOVA: QualificacaoComercial = {
  ...QUALIFICACAO_PADRAO,
  perguntas: [
    { rotulo: 'Porte da empresa', pergunta: 'Quantas pessoas trabalham aí?', obrigatoria: true },
    { rotulo: 'Prazo', pergunta: '', obrigatoria: false },
  ],
}

describe('qualificacao pelo MCP', () => {
  beforeEach(() => {
    mockBanco.mudancas = []
  })

  it('restaurante: recusa', async () => {
    mockBanco.settings = {}
    await expect(alterarQualificacao('empresa-1', NOVA, { origem: 'mcp' })).rejects.toThrow('só para empresas do tipo Comercial')
  })

  it('previa nao grava; aplicada grava com historico e versao nova', async () => {
    mockBanco.settings = { segment: 'comercial', outra: 1 }
    const versao = versaoDaQualificacao(lerQualificacao(mockBanco.settings))

    const previa = await alterarQualificacao('empresa-1', NOVA, { origem: 'mcp', versao, simular: true, motivo: 'teste' })
    expect(previa.simulado).toBe(true)
    expect(mockBanco.mudancas).toHaveLength(0)
    expect(lerQualificacao(mockBanco.settings)).toEqual(QUALIFICACAO_PADRAO)

    const feita = await alterarQualificacao('empresa-1', NOVA, { origem: 'mcp', versao, motivo: 'teste' })
    expect(feita.simulado).toBe(false)
    expect(feita.versao).toBe(versaoDaQualificacao(NOVA))
    expect(lerQualificacao(mockBanco.settings)).toEqual(NOVA)
    expect((mockBanco.settings as Record<string, unknown>).outra).toBe(1)
    expect(mockBanco.mudancas[0]).toMatchObject({ entity: 'qualificacao', action: 'editar', origin: 'mcp', reason: 'teste' })
  })

  it('versao velha: recusa', async () => {
    mockBanco.settings = { segment: 'comercial', comercial: { qualificacao: NOVA } }
    await expect(
      alterarQualificacao('empresa-1', QUALIFICACAO_PADRAO, { origem: 'mcp', versao: 'versao-antiga' })
    ).rejects.toThrow('mudou depois da sua leitura')
  })

  it('tela: grava sem versao e com motivo padrao', async () => {
    mockBanco.settings = { segment: 'comercial' }
    await alterarQualificacao('empresa-1', NOVA, { origem: 'tela' })
    expect(mockBanco.mudancas[0]).toMatchObject({ origin: 'tela' })
    expect(String(mockBanco.mudancas[0].reason)).toContain('tela')
  })
})

describe('ferramentas nativas pelo tipo', () => {
  it('comercial: lista as chaves da tela e aceita qualificar_leads', async () => {
    mockBanco.settings = { segment: 'comercial' }
    const lista = await listarFerramentas('empresa-1', null)
    expect(lista.nativas.map((n) => n.nome)).toEqual(['buscar_conhecimento', 'transferir_para_humano', 'qualificar_leads'])
    expect(lista.nativas.every((n) => n.ligada)).toBe(true)

    const r = await alterarFerramentas('empresa-1', { motivo: 'teste', simular: true, versao: lista.versao, ligar: [], desligar: ['qualificar_leads'] })
    expect(r.depois).toEqual({ nativas: ['buscar_conhecimento', 'transferir_para_humano'] })
  })

  it('comercial: recusa ferramenta de restaurante', async () => {
    mockBanco.settings = { segment: 'comercial' }
    const lista = await listarFerramentas('empresa-1', null)
    await expect(
      alterarFerramentas('empresa-1', { motivo: 'teste', simular: true, versao: lista.versao, ligar: ['encaminhar_para_eventos'], desligar: [] })
    ).rejects.toThrow('não existe para Comercial')
  })

  it('restaurante: igual a antes (recusa qualificar_leads)', async () => {
    mockBanco.settings = {}
    const lista = await listarFerramentas('empresa-1', null)
    expect(lista.nativas.map((n) => n.nome)).toEqual(['buscar_conhecimento', 'consultar_agenda', 'transferir_para_humano', 'encaminhar_para_eventos'])
    await expect(
      alterarFerramentas('empresa-1', { motivo: 'teste', simular: true, versao: lista.versao, ligar: ['qualificar_leads'], desligar: [] })
    ).rejects.toThrow('não existe para Restaurante')
    const r = await alterarFerramentas('empresa-1', { motivo: 'teste', simular: true, versao: lista.versao, ligar: ['encaminhar_para_eventos'], desligar: [] })
    expect(r.depois).toEqual({ nativas: ['buscar_conhecimento', 'transferir_para_humano', 'encaminhar_para_eventos'] })
  })
})

describe('planilha da importacao', () => {
  it('ponto e virgula com cabecalho, aspas e quebra de linha', () => {
    const csv = '﻿Pergunta;Resposta\r\n"Vocês atendem empresas?";"Sim; de todos os portes."\r\n"Tem fidelidade?";"Não.\nCancela quando quiser."\r\n;sem pergunta\r\n'
    const { itens, ignoradas } = itensDoCsv(csv)
    expect(itens).toEqual([
      { pergunta: 'Vocês atendem empresas?', resposta: 'Sim; de todos os portes.' },
      { pergunta: 'Tem fidelidade?', resposta: 'Não.\nCancela quando quiser.' },
    ])
    expect(ignoradas).toBe(1)
  })

  it('virgula sem cabecalho e aspas escapadas', () => {
    const { itens } = itensDoCsv('Qual o prazo?,"Até 5 dias, o ""padrão"""\nAceita Pix?,Sim')
    expect(itens).toEqual([
      { pergunta: 'Qual o prazo?', resposta: 'Até 5 dias, o "padrão"' },
      { pergunta: 'Aceita Pix?', resposta: 'Sim' },
    ])
  })

  it('tab e colunas invertidas pelo cabecalho', () => {
    expect(lerCsv('resposta\tpergunta\nSim\tTem estacionamento?')).toEqual([
      ['resposta', 'pergunta'],
      ['Sim', 'Tem estacionamento?'],
    ])
    expect(itensDoCsv('resposta\tpergunta\nSim\tTem estacionamento?').itens).toEqual([{ pergunta: 'Tem estacionamento?', resposta: 'Sim' }])
  })
})
