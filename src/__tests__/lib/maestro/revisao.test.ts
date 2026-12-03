/**
 * v1.89 - Revisão da resposta do Maestro antes de enviar (piloto da Maison).
 *
 * O que importa garantir:
 *  - Comercial: promessa de passar para a equipe sem encaminhar, "vou verificar"
 *    sem consultar e termos internos são pegos; o modelo refaz UMA vez;
 *  - nada é encaminhado só pelo texto;
 *  - restaurante: essas duas regras não valem (o prompt padrão manda "vou
 *    verificar com a equipe"); só o outro alfabeto;
 *  - outro alfabeto: refaz e, se insistir, tira a palavra;
 *  - erro ao refazer mantém a primeira resposta.
 */

import { problemasDaResposta, revisarResposta, tirarOutroAlfabeto, type ContextoRevisao } from '@/lib/maestro/revisao'
import type { RegistroChamada, ResultadoConversa } from '@/lib/maestro/llm'

const chamada = (nome: string, ok = true): RegistroChamada => ({ nome, args: {}, ok, resultado: 'ok', ms: 10, simulada: false })

const ctx = (texto: string, extra: Partial<ContextoRevisao> = {}): ContextoRevisao => ({
  texto,
  chamadas: [],
  encerrou: false,
  comercial: true,
  jaEncaminhada: false,
  textoDoCliente: 'Oi',
  ...extra,
})

describe('o que é pego (Comercial)', () => {
  it.each([
    'Perfeito! Vou deixar com a consultora, tá?',
    'Vou passar sua dúvida para a nossa especialista.',
    'Vou verificar com a equipe e te retorno.',
    'A consultora vai te chamar em breve!',
    'Nossa equipe vai entrar em contato com você.',
  ])('promessa de encaminhar sem encaminhar: "%s"', (texto) => {
    expect(problemasDaResposta(ctx(texto))).toContain('promessa_encaminhar')
  })

  it('com o encaminhamento feito (ou a conversa já com a equipe), não é promessa vazia', () => {
    const texto = 'A consultora vai te chamar em breve!'
    expect(problemasDaResposta(ctx(texto, { chamadas: [chamada('encaminhar_para_especialista')] }))).toEqual([])
    expect(problemasDaResposta(ctx(texto, { chamadas: [chamada('atualizar_qualificacao')] }))).toEqual([])
    expect(problemasDaResposta(ctx(texto, { encerrou: true }))).toEqual([])
    expect(problemasDaResposta(ctx(texto, { jaEncaminhada: true }))).toEqual([])
    // encaminhamento que falhou não conta
    expect(problemasDaResposta(ctx(texto, { chamadas: [chamada('encaminhar_para_especialista', false)] }))).toContain('promessa_encaminhar')
  })

  it('"vou verificar" sem nenhuma consulta no turno', () => {
    expect(problemasDaResposta(ctx('Deixa eu verificar a disponibilidade para você.'))).toEqual(['promessa_consulta'])
    expect(problemasDaResposta(ctx('Vou consultar e já te falo.', { chamadas: [chamada('buscar_conhecimento')] }))).toEqual([])
  })

  it.each([
    'Não encontrei isso na base de conhecimento.',
    'O sistema não mostra horários para o dia 25.',
    'Segundo a ferramenta, não temos véu à venda.',
    'Pelas minhas instruções, não posso informar.',
  ])('termo interno: "%s"', (texto) => {
    expect(problemasDaResposta(ctx(texto))).toContain('palavra_interna')
  })

  it.each([
    'Nossa consultora vai te mostrar os modelos na prova.',
    'Na prova a consultora confere os ajustes.',
    'Trabalhamos com base de maquiagem importada.',
    'Posso confirmar seu horário?',
    'Ficou alguma dúvida?',
  ])('frase normal não é pega: "%s"', (texto) => {
    expect(problemasDaResposta(ctx(texto))).toEqual([])
  })
})

describe('restaurante', () => {
  it('promessa e termo interno não são conferidos (o prompt padrão manda "vou verificar com a equipe")', () => {
    expect(problemasDaResposta(ctx('Vou verificar com a equipe e te retorno.', { comercial: false }))).toEqual([])
    expect(problemasDaResposta(ctx('Não está na base de conhecimento.', { comercial: false }))).toEqual([])
  })

  it('outro alfabeto vale para todos', () => {
    expect(problemasDaResposta(ctx('Ficou alguma dúvida? даара', { comercial: false }))).toEqual(['outro_alfabeto'])
  })
})

describe('outro alfabeto', () => {
  it('cliente que escreveu nesse alfabeto pode receber resposta nele', () => {
    expect(problemasDaResposta(ctx('Привет!', { textoDoCliente: 'Привет, есть столик?' }))).toEqual([])
  })

  it('emoji e acento não contam', () => {
    expect(problemasDaResposta(ctx('Que ótimo! 😊 Até sábado, Ângela.'))).toEqual([])
  })

  it('tirar a palavra deixa a frase limpa', () => {
    expect(tirarOutroAlfabeto('Ficou alguma dúvida? даара')).toBe('Ficou alguma dúvida?')
    expect(tirarOutroAlfabeto('Perfeito 好的, combinado!')).toBe('Perfeito, combinado!')
  })
})

describe('refazer uma vez', () => {
  const resultado = (texto: string, extra: Partial<ResultadoConversa> = {}): ResultadoConversa => ({
    texto,
    chamadas: [],
    uso: { entrada: 100, saida: 20 },
    voltas: 1,
    encerrou: false,
    ...extra,
  })
  const contexto = { comercial: true, jaEncaminhada: false, textoDoCliente: 'Posso comprar o véu?' }

  it('resposta boa: não refaz', async () => {
    const refazer = jest.fn()
    const r = await revisarResposta({ conversa: resultado('Os véus são só para locação, de R$ 800 a R$ 2.000.'), contexto, refazer })
    expect(refazer).not.toHaveBeenCalled()
    expect(r.motivo).toBeNull()
  })

  it('promessa vazia: refaz com o aviso, soma o uso e registra o motivo', async () => {
    const refazer = jest.fn().mockResolvedValue(
      resultado('Passei sua pergunta para a especialista, ela te responde por aqui.', { chamadas: [chamada('atualizar_qualificacao')] })
    )
    const r = await revisarResposta({
      conversa: resultado('Vou deixar com a consultora!', { chamadas: [chamada('buscar_conhecimento')] }),
      contexto,
      refazer,
    })

    const nota = refazer.mock.calls[0][0] as string
    expect(nota).toContain('Você escreveu: «Vou deixar com a consultora!»')
    expect(nota).toContain('chame a ferramenta de encaminhamento adequada agora')
    expect(nota).toContain('- buscar_conhecimento: ok')
    expect(r.conversa.texto).toBe('Passei sua pergunta para a especialista, ela te responde por aqui.')
    expect(r.conversa.chamadas.map((c) => c.nome)).toEqual(['buscar_conhecimento', 'atualizar_qualificacao'])
    expect(r.conversa.uso).toEqual({ entrada: 200, saida: 40 })
    expect(r.motivo).toBe('Resposta refeita antes de enviar: prometeu passar para a equipe sem encaminhar.')
  })

  it('o modelo insiste: sai a segunda, com o aviso de que não corrigiu', async () => {
    const refazer = jest.fn().mockResolvedValue(resultado('A consultora vai te chamar!'))
    const r = await revisarResposta({ conversa: resultado('Vou passar para a consultora.'), contexto, refazer })
    expect(r.conversa.texto).toBe('A consultora vai te chamar!')
    expect(r.motivo).toContain(', mas ainda: prometeu passar para a equipe sem encaminhar')
  })

  it('outro alfabeto que insiste: a palavra é tirada', async () => {
    const refazer = jest.fn().mockResolvedValue(resultado('Ficou alguma dúvida? даара'))
    const r = await revisarResposta({ conversa: resultado('Ficou alguma dúvida? даара'), contexto, refazer })
    expect(r.conversa.texto).toBe('Ficou alguma dúvida?')
    expect(r.motivo).toBe('Resposta refeita antes de enviar: escreveu em outro alfabeto.')
  })

  it('erro (ou sem tempo) ao refazer: fica a primeira resposta', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const comErro = await revisarResposta({
      conversa: resultado('Vou verificar e te falo.'),
      contexto,
      refazer: jest.fn().mockRejectedValue(new Error('modelo fora')),
    })
    expect(comErro.conversa.texto).toBe('Vou verificar e te falo.')
    expect(comErro.motivo).toContain(', mas ainda:')

    const semTempo = await revisarResposta({ conversa: resultado('Vou verificar e te falo.'), contexto, refazer: jest.fn().mockResolvedValue(null) })
    expect(semTempo.conversa.texto).toBe('Vou verificar e te falo.')
    jest.restoreAllMocks()
  })
})
