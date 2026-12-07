/**
 * v1.97 - Pedido do Hermes (Casa Brisa):
 *
 *  1. o calendário do contexto do Maestro passa de 14 para 60 dias: "dia 22 de
 *     janeiro" já vem com o dia da semana e o ano certos (2027-01-22);
 *  2. a IA disse "não há programação especial cadastrada": o texto do dia
 *     vazio não proibia palavra nenhuma. Agora as duas respostas (com e sem
 *     itens) proíbem agenda, cadastro, cadastrada, registrada e sistema, e o dia
 *     vazio traz a frase modelo "Não temos programação especial nesse dia.".
 *     Quem perguntou de valor continua indo para a base de conhecimento.
 *
 * O n8n não muda: não usa este calendário e tem o texto congelado da v1.77.
 */

import { calendarioProximosDias, DIAS_CALENDARIO, montarSystemPrompt } from '@/lib/maestro/prompt'
import { respostaDaConsulta, resolverDia, somarDias, type RegraAgenda } from '@/lib/agenda/regras'
import { respostaDaConsultaN8n } from '@/lib/agenda/texto-n8n'

// Segunda, 07/12/2026, 10h em Brasília.
const AGORA = new Date('2026-12-07T13:00:00Z')

const PROIBIDAS = 'Não fale em agenda, cadastro, cadastrada, registrada ou sistema.'

describe('calendário do contexto', () => {
  it('60 dias, de hoje a 04/02/2027, no mesmo formato', () => {
    const linhas = calendarioProximosDias(AGORA)
    expect(DIAS_CALENDARIO).toBe(60)
    expect(linhas).toHaveLength(60)
    expect(linhas[0]).toBe('  segunda-feira 07/12 = 2026-12-07 (hoje)')
    expect(linhas[1]).toBe('  terça-feira 08/12 = 2026-12-08 (amanhã)')
    expect(linhas[59]).toBe('  quinta-feira 04/02 = 2027-02-04')
  })

  it('o caso do teste: sexta, 22 de janeiro, com o ano que vem', () => {
    expect(calendarioProximosDias(AGORA)).toContain('  sexta-feira 22/01 = 2027-01-22')
  })

  it('entra inteiro no prompt do Maestro', () => {
    const prompt = montarSystemPrompt({
      config: { promptBase: 'Você é a Maya.', usarEmojis: false },
      empresaNome: 'Casa Teste',
      clienteNome: 'Ana',
      codigoConversa: null,
      capacidades: '',
      agora: AGORA,
    })
    expect(prompt).toContain('- Calendário dos próximos dias (use para "sábado", "sexta que vem" etc.):\n  segunda-feira 07/12 = 2026-12-07 (hoje)')
    expect(prompt).toContain('  sexta-feira 22/01 = 2027-01-22')
    // v1.98: logo depois do calendário vem a regra do dia da semana que não bate com a data.
    expect(prompt).toContain('  quinta-feira 04/02 = 2027-02-04\n- Se o cliente disser um dia da semana e uma data que não batem')
    expect(prompt).not.toContain('05/02 = 2027-02-05')
  })
})

describe('resposta do consultar_agenda sem programação', () => {
  const vazio = (inicio: string, n: number) => Array.from({ length: n }, (_, i) => resolverDia([], somarDias(inicio, i), []))
  /** Até 7 dias a resposta é JSON (dias + instruction). */
  const instrucao = (inicio: string, n: number): string => JSON.parse(respostaDaConsulta(vazio(inicio, n))).instruction

  it('um dia: frase modelo "nesse dia" e as palavras proibidas', () => {
    const r = instrucao('2027-01-22', 1)
    expect(r).toContain('Não há programação especial para sexta-feira, 22/01.')
    expect(r).toContain('numa frase simples como "Não temos programação especial nesse dia."')
    expect(r).toContain(PROIBIDAS)
    expect(r).not.toMatch(/não há programação especial cadastrada/i)
  })

  it('quem perguntou de valor continua indo para a base, sem falar de programação', () => {
    const r = instrucao('2027-01-22', 1)
    expect(r).toContain('Se perguntou de um valor ou regra da casa (entrada, rolha, couvert, taxa...), não fale de programação: busque na base de conhecimento (buscar_conhecimento)')
    expect(r).toContain('sem afirmar que não haverá atração, DJ ou cobrança')
  })

  it('alguns dias, todos vazios: "nesses dias"', () => {
    const r = instrucao('2026-12-07', 3)
    expect(r).toContain('Não há programação especial para estes dias.')
    expect(r).toContain('"Não temos programação especial nesses dias."')
    expect(r).toContain(PROIBIDAS)
  })

  it('período longo vazio (texto simples): "nesse período"', () => {
    const r = respostaDaConsulta(vazio('2026-12-07', 30))
    expect(r).toContain('Não há programação especial para o período de segunda-feira, 07/12 a terça-feira, 05/01.')
    expect(r).toContain('"Não temos programação especial nesse período."')
    expect(r).toContain(PROIBIDAS)
  })
})

describe('resposta do consultar_agenda com programação', () => {
  const dj: RegraAgenda = {
    id: 'r-dj', categoria: 'atracao', tipo: 'semanal', inicio: null, fim: null, diasSemana: [5],
    textoCliente: 'DJ Fulano a partir das 20h', notaInterna: null, ativa: true, atualizadaEm: '2026-11-01T00:00:00.000Z',
  }

  it('um dia, uma semana e um período longo: todos com as palavras proibidas', () => {
    for (const n of [1, 7, 30]) {
      const inicio = n === 1 ? '2027-01-22' : '2026-12-07'
      const dias = Array.from({ length: n }, (_, i) => resolverDia([dj], somarDias(inicio, i), []))
      const { instruction } = JSON.parse(respostaDaConsulta(dias))
      expect(instruction).toContain(PROIBIDAS)
      expect(instruction).toContain('Não copie o nome da categoria como rótulo (ex.: "Atração / DJ:"); use a categoria só para a frase fazer sentido')
    }
  })
})

describe('n8n: texto congelado da v1.77, sem mudança', () => {
  it('continua igual (inclusive o "cadastrada" de antes)', () => {
    const dia = resolverDia([], '2027-01-22', [])
    expect(respostaDaConsultaN8n([dia])).toContain('Sem programação especial cadastrada para esta data.')
  })
})
