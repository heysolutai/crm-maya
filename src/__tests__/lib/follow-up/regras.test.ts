/**
 * v1.86 - Follow-up por etiqueta: as regras puras (sem banco).
 * Horários em UTC; Brasília = UTC-3 (sem horário de verão).
 */

import {
  aplicarVariaveis,
  dentroDoHorario,
  ehEtiquetaFollowUp,
  etapasLigadas,
  horariosDasEtapas,
  proximoHorarioPermitido,
  semEtiquetaFollowUp,
  temEtiquetaFollowUp,
} from '@/lib/follow-up/regras'

const utc = (iso: string) => new Date(iso)

describe('etiqueta Follow-up', () => {
  it('reconhece as variações de escrita', () => {
    for (const t of ['Follow-up', 'follow up', 'FOLLOWUP', 'Follow_Up', ' follow-up ']) {
      expect(ehEtiquetaFollowUp(t)).toBe(true)
    }
    for (const t of ['Follow', 'Urgente', 'Follow-up 2', '', null, 3]) {
      expect(ehEtiquetaFollowUp(t)).toBe(false)
    }
  })

  it('tira só a etiqueta de follow-up e mantém as outras', () => {
    expect(semEtiquetaFollowUp(['Interessado', 'Follow-up', 'follow up', 'Urgente'])).toEqual(['Interessado', 'Urgente'])
    expect(temEtiquetaFollowUp(['Interessado'])).toBe(false)
    expect(temEtiquetaFollowUp(null)).toBe(false)
  })
})

describe('etapas que valem', () => {
  it('só ligadas, com tempo e texto, em ordem', () => {
    const etapas = etapasLigadas([
      { order: 3, delay_hours: 168, message: 'terceira', enabled: true },
      { order: 1, delay_hours: 24, message: ' primeira ', enabled: true },
      { order: 2, delay_hours: 72, message: 'desligada', enabled: false },
      { order: 4, delay_hours: 0, message: 'sem tempo', enabled: true },
      { order: 5, delay_hours: 24, message: '   ', enabled: true },
      { order: 6, delay_hours: 0.5, message: 'meia hora' },
    ])
    expect(etapas.map((e) => [e.order, e.delay_hours, e.message])).toEqual([
      [1, 24, 'primeira'],
      [3, 168, 'terceira'],
      [6, 0.5, 'meia hora'],
    ])
    expect(etapasLigadas(null)).toEqual([])
    expect(etapasLigadas('x')).toEqual([])
  })
})

describe('janela de envio: 9h às 20h (Brasília)', () => {
  it('dentro da janela fica como está', () => {
    expect(proximoHorarioPermitido(utc('2026-12-03T15:00:00Z')).toISOString()).toBe('2026-12-03T15:00:00.000Z') // 12:00
    expect(proximoHorarioPermitido(utc('2026-12-03T22:59:00Z')).toISOString()).toBe('2026-12-03T22:59:00.000Z') // 19:59
    expect(dentroDoHorario(utc('2026-12-03T12:00:00Z'))).toBe(true) // 09:00
  })

  it('antes das 9h espera o 9h do mesmo dia', () => {
    expect(proximoHorarioPermitido(utc('2026-12-03T10:00:00Z')).toISOString()).toBe('2026-12-03T12:00:00.000Z') // 07:00
    expect(proximoHorarioPermitido(utc('2026-12-04T03:00:00Z')).toISOString()).toBe('2026-12-04T12:00:00.000Z') // 00:00
  })

  it('das 20h em diante espera o 9h do dia seguinte (virando mês e ano)', () => {
    expect(dentroDoHorario(utc('2026-12-03T23:00:00Z'))).toBe(false) // 20:00
    expect(proximoHorarioPermitido(utc('2026-12-03T23:00:00Z')).toISOString()).toBe('2026-12-04T12:00:00.000Z')
    expect(proximoHorarioPermitido(utc('2026-11-30T23:30:00Z')).toISOString()).toBe('2026-12-01T12:00:00.000Z')
    expect(proximoHorarioPermitido(utc('2027-01-01T02:30:00Z')).toISOString()).toBe('2027-01-01T12:00:00.000Z') // 31/12 23:30
  })

  it('cada etapa conta a partir da etiqueta e respeita a janela', () => {
    const etiqueta = utc('2026-12-03T21:00:00Z') // 18:00
    const etapas = etapasLigadas([
      { order: 1, delay_hours: 1, message: 'a' },
      { order: 2, delay_hours: 3, message: 'b' },
      { order: 3, delay_hours: 24, message: 'c' },
    ])
    expect(horariosDasEtapas(etiqueta, etapas).map((h) => h.quando.toISOString())).toEqual([
      '2026-12-03T22:00:00.000Z', // 19:00
      '2026-12-04T12:00:00.000Z', // 21:00 -> 09:00 do dia seguinte
      '2026-12-04T21:00:00.000Z', // 18:00 do dia seguinte
    ])
  })
})

describe('variáveis da mensagem', () => {
  it('troca as quatro que a tela oferece', () => {
    const texto = aplicarVariaveis('Oi [client_name]! Aqui é da [company_name], agora [time]. Seu número: [client_phone]', {
      clienteNome: 'Ana',
      clienteTelefone: '5511999990000',
      empresaNome: 'Casa Brisa',
      agora: utc('2026-12-03T17:05:00Z'),
    })
    expect(texto).toBe('Oi Ana! Aqui é da Casa Brisa, agora 14:05. Seu número: 5511999990000')
  })

  it('sem nome vira "Cliente"', () => {
    expect(aplicarVariaveis('Oi [client_name]', { clienteNome: ' ', agora: new Date() })).toBe('Oi Cliente')
  })
})
