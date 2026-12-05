/**
 * v1.93 - Painel de Personalidade.
 *
 * O que importa garantir:
 *  - nada escolhido: o prompt e o envio EXATAMENTE como antes (zero impacto);
 *  - cada escolha vira a sua frase, e só ela;
 *  - o que o sistema garante: emojis ("nunca" / "no máximo 1"), mensagens por
 *    resposta e palavras proibidas (refaz e, se insistir, tira);
 *  - o texto oficial do FAQ (da empresa) não passa por essas garantias;
 *  - a API recusa personalidade inválida.
 */

const mockAuth = jest.fn()
const mockAgente = { findFirst: jest.fn(), update: jest.fn() }

jest.mock('@/lib/db', () => ({ get prisma() { return { aiAgent: mockAgente } } }))
jest.mock('@/lib/api/auth', () => ({ authenticate: (...a: unknown[]) => mockAuth(...a) }))
jest.mock('@/lib/security-log', () => ({ logSecurityEvent: jest.fn() }))

import { NextRequest } from 'next/server'
import { montarPartesDoPrompt, montarSystemPrompt, type DadosPrompt } from '@/lib/maestro/prompt'
import { lerConfigMaestro } from '@/lib/maestro/config'
import { quebrarResposta } from '@/lib/maestro/enviar'
import { revisarResposta } from '@/lib/maestro/revisao'
import { expandirPartes } from '@/lib/maestro/resposta-oficial'
import type { ResultadoConversa } from '@/lib/maestro/llm'
import {
  aplicarEmojis,
  lerPersonalidade,
  linhaDeEmoji,
  palavrasProibidasNoTexto,
  secaoPersonalidade,
  tirarPalavrasProibidas,
  type Personalidade,
} from '@/lib/personalidade'
import { PUT } from '@/app/api/ai-configurations/route'

const AGORA = new Date('2026-12-05T15:00:00Z')

function dados(personalidade?: Personalidade | null, extra: Partial<DadosPrompt> = {}): DadosPrompt {
  return {
    config: { promptBase: 'Você é a Sofia, da [company_name].', usarEmojis: true, ...(personalidade !== undefined ? { personalidade } : {}) },
    empresaNome: 'Maison',
    clienteNome: 'Ana Souza',
    codigoConversa: null,
    capacidades: '',
    primeiraResposta: true,
    agora: AGORA,
    ...extra,
  }
}

// As linhas exatas de antes da v1.93 (não podem mudar para quem não escolheu nada).
const LINHA_MENSAGENS_ANTES =
  '- Divida a resposta em mensagens curtas, como uma pessoa faria no WhatsApp: cada ideia em um parágrafo, separado por uma linha em branco (no máximo 3 mensagens). Ex.: cumprimento / informação / pergunta. Uma lista fica inteira na mesma mensagem.'

describe('nada escolhido: tudo como antes', () => {
  it('o prompt é idêntico sem personalidade, com null e com uma personalidade vazia', () => {
    const base = montarSystemPrompt(dados())
    expect(montarSystemPrompt(dados(null))).toBe(base)
    expect(montarSystemPrompt(dados(lerPersonalidade({})))).toBe(base)
    expect(montarSystemPrompt(dados(lerPersonalidade({ proibidas: [], exemplos: [] })))).toBe(base)
    expect(base).not.toContain('## Personalidade')
    expect(montarPartesDoPrompt(dados(null))).not.toHaveProperty('personalidade')
  })

  it('as linhas de mensagens e de emoji são as de antes', () => {
    const regras = montarPartesDoPrompt(dados()).regras
    expect(regras).toContain(LINHA_MENSAGENS_ANTES)
    expect(regras).toContain('- Pode usar emojis com moderação.')
    const semEmoji = montarPartesDoPrompt({ ...dados(), config: { promptBase: '', usarEmojis: false } }).regras
    expect(semEmoji).toContain('- Não use emojis.')
  })

  it('o envio: até 3 mensagens e nenhum emoji tirado', () => {
    expect(quebrarResposta('a\n\nb\n\nc', undefined)).toHaveLength(3)
    expect(aplicarEmojis('Oi! 😊 Tudo bem? ✨', null)).toBe('Oi! 😊 Tudo bem? ✨')
  })

  it('a config do agente lê a personalidade salva (e ignora valor estragado)', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(lerConfigMaestro({ prompts: {}, behaviorSettings: {} }).personalidade).toBeNull()
    expect(lerConfigMaestro({ prompts: {}, behaviorSettings: { personalidade: { formalidade: 9 } } }).personalidade).toBeNull()
    expect(lerConfigMaestro({ prompts: {}, behaviorSettings: { personalidade: { energia: 'animada' } } }).personalidade).toEqual({ energia: 'animada' })
    jest.restoreAllMocks()
  })
})

describe('cada escolha vira a sua frase', () => {
  it('jeito de falar, tamanho e palavras, depois do texto do agente', () => {
    const p: Personalidade = {
      formalidade: 4,
      energia: 'contida',
      tratamento: 'senhor',
      nomeDoCliente: 'saudacao',
      tamanho: 'curta',
      fecharComPergunta: 'quando_ajudar',
      expressoes: ['Perfeito!', 'Com certeza'],
      proibidas: ['memorável', 'incrível'],
    }
    const prompt = montarSystemPrompt(dados(p))
    const secao = montarPartesDoPrompt(dados(p)).personalidade

    expect(prompt.indexOf('## Personalidade')).toBeGreaterThan(prompt.indexOf('Você é a Sofia'))
    expect(prompt.indexOf('## Personalidade')).toBeLessThan(prompt.indexOf('## Como responder'))
    expect(secao).toContain('vale por cima de qualquer instrução de tom ou de estilo do texto acima')
    expect(secao).toContain('- Fale de forma educada e profissional, sem gírias e sem intimidade.')
    expect(secao).toContain('- Seja calmo e contido')
    expect(secao).toContain('"o senhor" ou "a senhora"')
    expect(secao).toContain('só na saudação')
    expect(secao).toContain('no máximo 2 frases por mensagem')
    expect(secao).toContain('só quando ela ajudar no próximo passo')
    expect(secao).toContain('Expressões da casa, para usar quando couber (sem forçar e sem repetir em toda mensagem): "Perfeito!", "Com certeza".')
    expect(secao).toContain('Nunca use estas palavras ou expressões: "memorável", "incrível".')
  })

  it('só a escolha feita entra (energia sozinha = uma linha)', () => {
    const secao = secaoPersonalidade({ energia: 'animada' }, { comercial: false })
    expect(secao.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- Seja animado e caloroso: pode usar exclamações e mostrar entusiasmo.'])
  })

  it('postura de venda só no Comercial', () => {
    const p: Personalidade = { postura: 'consultiva', insistencia: 1 }
    expect(secaoPersonalidade(p, { comercial: true })).toContain('Postura consultiva')
    expect(secaoPersonalidade(p, { comercial: true })).toContain('tente uma vez')
    expect(secaoPersonalidade(p, { comercial: false })).toBe('')
  })

  it('exemplos: imitar o jeito, nunca usar o conteúdo como informação', () => {
    const secao = secaoPersonalidade(
      { exemplos: [{ cliente: 'Quanto custa o aluguel?', resposta: 'Depende da peça! Me conta a data que eu te passo certinho.' }] },
      { comercial: true }
    )
    expect(secao).toContain('### Exemplos de como responder')
    expect(secao).toContain('O conteúdo deles não vale como informação')
    expect(secao).toContain('Cliente: Quanto custa o aluguel?\nVocê: Depende da peça!')
  })

  it('nunca chamar pelo nome: a saudação perde o {nome}', () => {
    const contexto = montarPartesDoPrompt(dados({ nomeDoCliente: 'nunca' })).contexto
    expect(contexto).toContain('a empresa pediu para não chamar pelo nome')
    expect(contexto).not.toContain('Primeiro nome do cliente (é o que entra no {nome} da saudação): Ana')
  })

  it('mensagens por resposta: a linha das regras e a quebra no envio', () => {
    expect(montarPartesDoPrompt(dados({ mensagens: 1 })).regras).toContain('- Mande tudo numa mensagem só')
    expect(montarPartesDoPrompt(dados({ mensagens: 2 })).regras).toContain('(no máximo 2 mensagens)')
    expect(quebrarResposta('Oi!\n\nTemos sim.\n\nQuer reservar?', 1)).toEqual(['Oi!\n\nTemos sim.\n\nQuer reservar?'])
    expect(quebrarResposta('Oi!\n\nTemos sim.\n\nQuer reservar?', 2)).toHaveLength(2)
  })
})

describe('emojis', () => {
  it('a linha de cada nível (e os da marca)', () => {
    expect(linhaDeEmoji({ emojis: 'pouco' }, true)).toBe('- Use no máximo um emoji por resposta, e só quando combinar.')
    expect(linhaDeEmoji({ emojis: 'livre', emojisDaMarca: '🧡 ✨' }, false)).toContain('- Quando usar emoji, prefira estes: 🧡 ✨')
    expect(linhaDeEmoji({ emojis: 'nunca', emojisDaMarca: '🧡' }, true)).toBe('- Não use emojis.')
    // Sem nível no painel: o "Usar emojis" de antes.
    expect(linhaDeEmoji({ emojisDaMarca: '🧡' }, false)).toBe('- Não use emojis.')
  })

  it('"nunca": o sistema tira todos (inclusive sequências e tons de pele)', () => {
    expect(aplicarEmojis('Oi, Ana! 😊 Temos sim 👩‍💻 e 👍🏽!', { emojis: 'nunca' })).toBe('Oi, Ana! Temos sim e!')
  })

  it('"no máximo 1": fica só o primeiro', () => {
    expect(aplicarEmojis('Oi! 😊\n\nTemos sim ✨🧡', { emojis: 'pouco' })).toBe('Oi! 😊\n\nTemos sim')
  })

  it('resposta que era só emoji fica como está (o cliente não fica sem resposta)', () => {
    expect(aplicarEmojis('😊', { emojis: 'nunca' })).toBe('😊')
  })

  it('a resposta oficial do FAQ (texto da empresa) não perde os emojis', () => {
    const oficiais = new Map([['FAQ-abc123', 'Temos sim ✨']])
    const daIA = aplicarEmojis('Sim! 😊\n\n[[FAQ-abc123]]', { emojis: 'nunca' })
    expect(expandirPartes(quebrarResposta(daIA), oficiais)).toEqual(['Sim!', 'Temos sim ✨'])
  })
})

describe('palavras proibidas', () => {
  it('acha sem diferença de acento e maiúscula, só a palavra inteira', () => {
    expect(palavrasProibidasNoTexto('Vai ser uma noite MEMORAVEL!', ['memorável'])).toEqual(['memorável'])
    expect(palavrasProibidasNoTexto('Foi incrivelmente rápido.', ['incrível'])).toEqual([])
    expect(palavrasProibidasNoTexto('Olá,  prezado   cliente!', ['prezado cliente'])).toEqual(['prezado cliente'])
    expect(palavrasProibidasNoTexto('Tudo certo.', undefined)).toEqual([])
  })

  it('tirar arruma os espaços e a pontuação', () => {
    expect(tirarPalavrasProibidas('Vai ser uma noite memorável, Ana!', ['memorável'])).toBe('Vai ser uma noite, Ana!')
    expect(tirarPalavrasProibidas('Uma experiência Incrível.', ['incrível'])).toBe('Uma experiência.')
  })

  describe('na revisão', () => {
    const resultado = (texto: string): ResultadoConversa => ({ texto, chamadas: [], uso: { entrada: 100, saida: 20 }, voltas: 1, encerrou: false })
    const contexto = { comercial: false, jaEncaminhada: false, textoDoCliente: 'Oi', proibidas: ['memorável'] }

    it('usou: refaz dizendo qual', async () => {
      const refazer = jest.fn().mockResolvedValue(resultado('Vai ser uma noite especial!'))
      const r = await revisarResposta({ conversa: resultado('Vai ser uma noite memorável!'), contexto, refazer })
      expect(refazer.mock.calls[0][0]).toContain('Proibidas que apareceram: "memorável".')
      expect(r.conversa.texto).toBe('Vai ser uma noite especial!')
      expect(r.motivo).toBe('Resposta refeita antes de enviar: usou palavra proibida na Personalidade.')
    })

    it('insistiu: o sistema tira a palavra', async () => {
      const refazer = jest.fn().mockResolvedValue(resultado('Uma noite memorável te espera!'))
      const r = await revisarResposta({ conversa: resultado('Vai ser memorável!'), contexto, refazer })
      expect(r.conversa.texto).toBe('Uma noite te espera!')
      expect(r.motivo).toBe('Resposta refeita antes de enviar: usou palavra proibida na Personalidade.')
    })

    it('sem lista: nada a conferir (restaurante de hoje)', async () => {
      const refazer = jest.fn()
      const r = await revisarResposta({ conversa: resultado('Vai ser memorável!'), contexto: { ...contexto, proibidas: undefined }, refazer })
      expect(refazer).not.toHaveBeenCalled()
      expect(r.motivo).toBeNull()
    })
  })
})

describe('salvar pela API', () => {
  const ID = '11111111-1111-4111-8111-111111111111'
  const put = (behavior_settings: unknown) =>
    PUT(
      new NextRequest('http://localhost/api/ai-configurations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ID, behavior_settings }),
      })
    )

  beforeEach(() => {
    jest.clearAllMocks()
    mockAuth.mockResolvedValue({ companyId: 'company-1', agentId: 'user-1', isSuperAdmin: false })
    mockAgente.findFirst.mockResolvedValue({ id: ID, companyId: 'company-1', prompts: {}, apiKeys: {} })
    mockAgente.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: ID, companyId: 'company-1', ...data }))
  })

  it('opção fora da lista: 400 e nada gravado', async () => {
    const res = await put({ use_emojis: true, personalidade: { formalidade: 9 } })
    expect(res.status).toBe(400)
    expect(mockAgente.update).not.toHaveBeenCalled()
  })

  it('campo desconhecido ou lista grande demais: 400', async () => {
    expect((await put({ personalidade: { humor: 'ácido' } })).status).toBe(400)
    expect((await put({ personalidade: { proibidas: Array.from({ length: 41 }, (_, i) => `p${i}`) } })).status).toBe(400)
  })

  it('válida: grava limpa (sem listas vazias), sem mexer no resto das settings', async () => {
    const res = await put({ use_emojis: true, temperature: 0.4, personalidade: { energia: 'animada', proibidas: [], expressoes: [' Perfeito! '] } })
    expect(res.status).toBe(200)
    expect(mockAgente.update).toHaveBeenCalledWith({
      where: { id: ID },
      data: { behaviorSettings: { use_emojis: true, temperature: 0.4, personalidade: { energia: 'animada', expressoes: ['Perfeito!'] } } },
    })
  })

  it('a busca do agente continua presa à empresa (IDOR)', async () => {
    await put({ personalidade: { energia: 'animada' } })
    expect(mockAgente.findFirst).toHaveBeenCalledWith({ where: { id: ID, companyId: 'company-1' } })
  })
})
