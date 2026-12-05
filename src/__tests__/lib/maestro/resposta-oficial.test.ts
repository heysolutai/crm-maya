/**
 * v1.92 - Resposta oficial do FAQ.
 *
 * Caso real (Comercial SDR, 04/12): "Vocês alugam acessórios?" e a IA
 * respondeu seca e resumida, em vez do texto que a empresa cadastrou. No modo
 * "exata" a IA escreve o código da resposta e o Maestro envia o texto oficial.
 *
 * O que importa garantir:
 *  - o texto que o cliente recebe é EXATAMENTE o cadastrado (parágrafos,
 *    negrito, emoji), inteiro numa mensagem, e a pergunta seguinte em outra;
 *  - a IA que reescreve é pega: refaz uma vez e, se insistir, o sistema troca;
 *  - restaurante (padrão "adaptar") e n8n: nada muda.
 */

const mockSearch = jest.fn()
const mockConversa = jest.fn()

jest.mock('@/lib/db', () => ({
  prisma: {
    conversation: { findFirst: (...a: unknown[]) => mockConversa(...a) },
    aiAgent: { findFirst: jest.fn().mockResolvedValue(null) },
  },
}))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
jest.mock('@/lib/ai/embeddings', () => ({
  resolveOpenAiKey: jest.fn().mockResolvedValue('sk-teste'),
  generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]),
}))
jest.mock('@/lib/vector-db', () => ({ searchFaq: (...a: unknown[]) => mockSearch(...a) }))

import { NATIVE_TOOLS } from '@/lib/ai-tools/native'
import { buildConversationContext } from '@/lib/ai-tools/context'
import { codigoDaResposta, modoRespostaFaq, textoDaBaseExata, textoDaBaseParaOMaestro } from '@/lib/ai-tools/base-conhecimento'
import {
  expandirPartes,
  expandirRespostas,
  reescreveuRespostaOficial,
  respostasOficiais,
  trocarPelaRespostaOficial,
} from '@/lib/maestro/resposta-oficial'
import { quebrarResposta } from '@/lib/maestro/enviar'
import { problemasDaResposta, revisarResposta } from '@/lib/maestro/revisao'
import type { RegistroChamada, ResultadoConversa } from '@/lib/maestro/llm'
import type { ToolContext } from '@/lib/ai-tools/types'

const ACESSORIOS_ID = 'abc12345-6789-4abc-8def-0123456789ab'
const CODIGO = 'FAQ-abc123'
const RESPOSTA_ACESSORIOS =
  'Sim! Temos uma curadoria de acessórios para completar o seu look: *véus, tiaras, brincos e colares* ✨\n\n' +
  'Os acessórios podem ser alugados junto com o vestido ou separadamente, e a prova é feita no mesmo horário do vestido, aqui no ateliê.\n\n' +
  'Os valores variam de acordo com a peça: a nossa consultora apresenta as opções no dia da prova.'

const ITEM_ACESSORIOS = {
  text: `Vocês alugam acessórios?\n${RESPOSTA_ACESSORIOS}`,
  score: 0.71,
  metadata: { faq_id: ACESSORIOS_ID, question: 'Vocês alugam acessórios?', answer: RESPOSTA_ACESSORIOS },
}
const ITEM_HORARIO = {
  text: 'Qual o horário?\nAtendemos de terça a sábado, das 10h às 19h, com hora marcada.',
  score: 0.42,
  metadata: {
    faq_id: '99887766-5544-4333-8222-111100009999',
    question: 'Qual o horário?',
    answer: 'Atendemos de terça a sábado, das 10h às 19h, com hora marcada.',
  },
}

const buscar = NATIVE_TOOLS.find((t) => t.name === 'buscar_conhecimento')!
const ctx = (extra: Partial<ToolContext> = {}) =>
  ({ knowledge: 'faq_maison', empresa: { id: 'company-1' }, ...extra }) as unknown as ToolContext

const busca = (resultado: string, ok = true): RegistroChamada => ({
  nome: 'buscar_conhecimento',
  args: { pergunta: 'Vocês alugam acessórios?' },
  ok,
  resultado,
  ms: 10,
  simulada: false,
})

const BUSCA_EXATA = busca(textoDaBaseExata([ITEM_ACESSORIOS, ITEM_HORARIO]))
const OFICIAIS = respostasOficiais([BUSCA_EXATA])

beforeEach(() => {
  mockSearch.mockReset()
  mockConversa.mockReset()
})

describe('qual modo vale', () => {
  it('sem escolha salva: Comercial envia como está escrita; restaurante continua adaptando', () => {
    expect(modoRespostaFaq({}, 'comercial')).toBe('exata')
    expect(modoRespostaFaq(null, 'restaurante')).toBe('adaptar')
    expect(modoRespostaFaq(undefined, undefined)).toBe('adaptar')
  })

  it('a escolha da tela vale por cima do padrão', () => {
    expect(modoRespostaFaq({ faq_resposta: 'adaptar' }, 'comercial')).toBe('adaptar')
    expect(modoRespostaFaq({ faq_resposta: 'exata' }, 'restaurante')).toBe('exata')
    expect(modoRespostaFaq({ faq_resposta: 'qualquer' }, 'restaurante')).toBe('adaptar')
  })

  it('o contexto da conversa leva o modo do agente do WhatsApp', async () => {
    const conversa = (segment: string | undefined, behaviorSettings: unknown) => ({
      id: 'conv-1',
      friendlyId: 'C1',
      company: { id: 'company-1', name: 'Maison', tradeName: null, settings: segment ? { segment } : {} },
      client: null,
      inbox: { id: 'inbox-1', displayName: 'WhatsApp', instanceName: null, channelConfig: {}, aiAgent: { knowledge: 'faq_maison', behaviorSettings } },
    })
    mockConversa.mockResolvedValueOnce(conversa('comercial', {}))
    expect((await buildConversationContext('company-1', 'conv-1'))?.faqResposta).toBe('exata')
    mockConversa.mockResolvedValueOnce(conversa(undefined, {}))
    expect((await buildConversationContext('company-1', 'conv-1'))?.faqResposta).toBe('adaptar')
    mockConversa.mockResolvedValueOnce(conversa('comercial', { faq_resposta: 'adaptar' }))
    expect((await buildConversationContext('company-1', 'conv-1'))?.faqResposta).toBe('adaptar')
    // A busca da conversa continua presa à empresa (IDOR).
    expect(mockConversa.mock.calls[0][0].where).toEqual({ id: 'conv-1', companyId: 'company-1' })
  })
})

describe('o que buscar_conhecimento devolve', () => {
  it('modo exata: código, pergunta cadastrada e a resposta oficial inteira', async () => {
    mockSearch.mockResolvedValue([ITEM_ACESSORIOS])
    const r = await buscar.run(ctx({ faqResposta: 'exata' }), { pergunta: 'Vocês alugam acessórios?' })

    expect(r.result).toContain('Use só o que responde DIRETAMENTE')
    expect(r.result).toContain('Não reescreva, não resuma e não complete a resposta oficial')
    expect(r.result).toContain(`1. Código [[${CODIGO}]] (semelhança 0,71)`)
    expect(r.result).toContain('Pergunta cadastrada: Vocês alugam acessórios?')
    expect(respostasOficiais([busca(r.result)]).get(CODIGO)).toBe(RESPOSTA_ACESSORIOS)
  })

  it('restaurante (adaptar, ou sem modo): exatamente o texto da v1.88', async () => {
    mockSearch.mockResolvedValue([ITEM_ACESSORIOS])
    const adaptar = await buscar.run(ctx({ faqResposta: 'adaptar' }), { pergunta: 'x' })
    const semModo = await buscar.run(ctx(), { pergunta: 'x' })
    expect(adaptar.result).toBe(textoDaBaseParaOMaestro([ITEM_ACESSORIOS]))
    expect(semModo.result).toBe(adaptar.result)
    expect(adaptar.result).not.toContain('[[FAQ-')
  })

  it('n8n: o texto de sempre, mesmo com o modo exata', async () => {
    mockSearch.mockResolvedValue([ITEM_HORARIO])
    const r = await buscar.run(ctx({ faqResposta: 'exata', n8n: true }), { pergunta: 'Horário?' })
    expect(r.result).toBe(`1. ${ITEM_HORARIO.text}`)
  })

  it('item que não cabe inteiro sai da lista (nunca vai pela metade)', () => {
    const grande = { ...ITEM_HORARIO, metadata: { ...ITEM_HORARIO.metadata, answer: 'y'.repeat(2900) } }
    const texto = textoDaBaseExata([ITEM_ACESSORIOS, grande])
    expect(texto.length).toBeLessThanOrEqual(4000)
    expect(texto).toContain(`[[${CODIGO}]]`)
    expect(texto).not.toContain('y'.repeat(100))
    expect(respostasOficiais([busca(texto)]).size).toBe(1)
  })

  it('índice antigo (sem a resposta separada): vai como texto, sem código', () => {
    const antigo = { text: 'Qual o horário?\nDas 10h às 19h.', score: 0.5, metadata: {} }
    const texto = textoDaBaseExata([antigo])
    expect(texto).toContain('1. (semelhança 0,50) Qual o horário?')
    expect(respostasOficiais([busca(texto)]).size).toBe(0)
  })

  it('código curto e estável a partir do id do FAQ', () => {
    expect(codigoDaResposta(ACESSORIOS_ID)).toBe(CODIGO)
    expect(codigoDaResposta('xyz')).toBeNull()
  })
})

describe('o cliente recebe o texto cadastrado', () => {
  it('a abertura, a resposta oficial inteira numa mensagem e a próxima pergunta em outra', () => {
    const daIA = `Sim!\n\n[[${CODIGO}]]\n\nVocê já tem a data do casamento?`
    const partes = expandirPartes(quebrarResposta(daIA), OFICIAIS)
    expect(partes).toEqual(['Sim!', RESPOSTA_ACESSORIOS, 'Você já tem a data do casamento?'])
  })

  it('com a saudação: continua tudo lá, sem cortar a resposta oficial', () => {
    const daIA = `Oi, Ana! Que bom falar com você.\n\nSim!\n\n[[${CODIGO}]]\n\nVocê já tem a data?`
    const partes = expandirPartes(quebrarResposta(daIA), OFICIAIS)
    expect(partes.length).toBeLessThanOrEqual(3)
    expect(partes.join('\n\n')).toContain(RESPOSTA_ACESSORIOS)
    expect(partes[partes.length - 1]).toBe('Você já tem a data?')
  })

  it('o código passa pela conversão do markdown sem mudar', () => {
    expect(quebrarResposta(`**Sim!** [[${CODIGO}]]`)).toEqual([`*Sim!* [[${CODIGO}]]`])
  })

  it('código desconhecido (inventado) nunca chega ao cliente', () => {
    const r = expandirRespostas('Sim! [[FAQ-ffffff]]', OFICIAIS)
    expect(r.texto).toBe('Sim!')
    expect(r.desconhecidos).toEqual(['FAQ-ffffff'])
    expect(expandirPartes(['[[FAQ-ffffff]]', 'Quer ver as opções?'], OFICIAIS)).toEqual(['Quer ver as opções?'])
  })

  it('maiúsculas e espaços no código não atrapalham', () => {
    expect(expandirRespostas('[[ FAQ-ABC123 ]]', OFICIAIS).texto).toBe(RESPOSTA_ACESSORIOS)
  })

  it('só valem as buscas deste turno que deram certo', () => {
    expect(respostasOficiais([busca(textoDaBaseExata([ITEM_ACESSORIOS]), false)]).size).toBe(0)
    expect(respostasOficiais([{ ...BUSCA_EXATA, nome: 'outra' }]).size).toBe(0)
  })
})

describe('a IA reescreveu a resposta oficial?', () => {
  it('o caso real: resposta seca com as palavras da oficial', () => {
    const seca = 'Sim, alugamos acessórios como véus, tiaras e brincos.\n\nVocê já tem a data do casamento?'
    expect(reescreveuRespostaOficial(seca, OFICIAIS)).toBe(CODIGO)
  })

  it('usou o código: ela escolheu, não confere', () => {
    expect(reescreveuRespostaOficial(`Sim! [[${CODIGO}]]\n\nAlugamos véus e tiaras.`, OFICIAIS)).toBeNull()
  })

  it('achou que o item não responde: passa', () => {
    expect(reescreveuRespostaOficial('No momento trabalhamos só com locação de vestidos de noiva. Quer que eu te conte como funciona?', OFICIAIS)).toBeNull()
    expect(reescreveuRespostaOficial('Ainda não tenho o horário do feriado de 25/12: vou confirmar com a equipe e te aviso.', OFICIAIS)).toBeNull()
  })

  it('só a pergunta da qualificação, ou saudação: passa', () => {
    expect(reescreveuRespostaOficial('Oi, Ana! Tudo bem?\n\nPara qual ocasião seriam os acessórios?', OFICIAIS)).toBeNull()
  })

  it('modo adaptar (sem resposta oficial no turno): nunca confere', () => {
    const seca = 'Sim, alugamos acessórios como véus, tiaras e brincos.'
    expect(reescreveuRespostaOficial(seca, respostasOficiais([busca(textoDaBaseParaOMaestro([ITEM_ACESSORIOS]))]))).toBeNull()
  })

  it('último recurso: o trecho reescrito vira o código e a pergunta continua', () => {
    const seca = 'Oi, Ana!\n\nSim, alugamos acessórios como véus, tiaras e brincos. Você já tem a data do casamento?'
    expect(trocarPelaRespostaOficial(seca, OFICIAIS)).toBe(`Oi, Ana!\n\n[[${CODIGO}]]\n\nVocê já tem a data do casamento?`)
  })
})

describe('revisão antes de enviar', () => {
  const resultado = (texto: string, extra: Partial<ResultadoConversa> = {}): ResultadoConversa => ({
    texto,
    chamadas: [BUSCA_EXATA],
    uso: { entrada: 100, saida: 20 },
    voltas: 1,
    encerrou: false,
    ...extra,
  })
  const contexto = { comercial: true, jaEncaminhada: false, textoDoCliente: 'Vocês alugam acessórios?' }
  const SECA = 'Sim, alugamos acessórios como véus, tiaras e brincos.\n\nVocê já tem a data do casamento?'

  it('reescreveu: refaz pedindo o código; a segunda usa o código', async () => {
    const refazer = jest.fn().mockResolvedValue(resultado(`Sim!\n\n[[${CODIGO}]]\n\nVocê já tem a data do casamento?`, { chamadas: [] }))
    const r = await revisarResposta({ conversa: resultado(SECA), contexto, refazer })

    const nota = refazer.mock.calls[0][0] as string
    expect(nota).toContain('Você reescreveu com as suas palavras uma resposta oficial da base')
    expect(nota).toContain(`O código é [[${CODIGO}]].`)
    expect(r.motivo).toBe('Resposta refeita antes de enviar: reescreveu a resposta oficial do FAQ.')
    // A busca da primeira tentativa continua valendo para trocar o código.
    expect(expandirPartes(quebrarResposta(r.conversa.texto), respostasOficiais(r.conversa.chamadas))[1]).toBe(RESPOSTA_ACESSORIOS)
  })

  it('insistiu: o sistema troca o trecho pela resposta oficial', async () => {
    const refazer = jest.fn().mockResolvedValue(resultado(SECA, { chamadas: [] }))
    const r = await revisarResposta({ conversa: resultado(SECA), contexto, refazer })
    expect(r.conversa.texto).toBe(`[[${CODIGO}]]\n\nVocê já tem a data do casamento?`)
    expect(r.motivo).toBe('Resposta refeita antes de enviar: reescreveu a resposta oficial do FAQ. O sistema trocou o trecho pela resposta oficial do FAQ.')
  })

  it('o texto da empresa não dispara as checagens da IA ("a nossa consultora apresenta...")', () => {
    const problemas = problemasDaResposta({ ...contexto, texto: `Sim!\n\n[[${CODIGO}]]`, chamadas: [BUSCA_EXATA], encerrou: false })
    expect(problemas).toEqual([])
  })

  it('usou o código de primeira: não refaz', async () => {
    const refazer = jest.fn()
    const r = await revisarResposta({ conversa: resultado(`[[${CODIGO}]]\n\nVocê já tem a data?`), contexto, refazer })
    expect(refazer).not.toHaveBeenCalled()
    expect(r.motivo).toBeNull()
  })
})
