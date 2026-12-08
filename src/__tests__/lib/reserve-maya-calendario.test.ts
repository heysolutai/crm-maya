/**
 * v1.99 - Calendário oficial do Reserve Maya lido pelo Chat.
 *  - lê o formato do Lovable (dias, faixas de horário, fechado com motivo);
 *  - guarda por restaurante e mês: a segunda leitura não consulta de novo;
 *  - o aviso de mudança apaga o mês; a última resposta boa fica para falha;
 *  - assinatura do aviso (HMAC) e a resposta da IA com dia fechado.
 */

import { createHmac } from 'node:crypto'

const mockSetting = jest.fn()
jest.mock('@/lib/system-settings', () => ({ getSystemSetting: (...a: unknown[]) => mockSetting(...a) }))
jest.mock('@/lib/db', () => ({ prisma: {} }))

const loja = new Map<string, string>()
const fakeRedis = {
  get: jest.fn(async (k: string) => loja.get(k) ?? null),
  set: jest.fn(async (k: string, v: string) => {
    loja.set(k, v)
    return 'OK'
  }),
  del: jest.fn(async (...ks: string[]) => ks.filter((k) => loja.delete(k)).length),
  scan: jest.fn(async (_cursor: string, _m: string, padrao: string) => ['0', [...loja.keys()].filter((k) => k.startsWith(padrao.replace('*', '')))]),
}
jest.mock('@/lib/queue/connection', () => ({ getRedisConnection: () => fakeRedis }))
jest.mock('@/lib/queue/distributed-lock', () => ({ pegarTravaEsperando: async () => async () => {} }))

import {
  assinaturaValida,
  diasDoMes,
  esquecerCalendario,
  lerRespostaDoCalendario,
  mesesDoPeriodo,
  ultimoDiaDoMes,
} from '@/lib/reserve-maya/calendario'
import { respostaDaConsulta, resolverDia, type RegraAgenda } from '@/lib/agenda/regras'

/** Resposta de exemplo do Lovable (calendar-query). */
const RESPOSTA = {
  restaurante_id: 'rm-1',
  dias: [
    {
      data: '2026-12-19',
      dia_semana: 'Sábado',
      aberto: true,
      motivo_fechamento: null,
      horario_portas: '12:00 às 16:00 e 19:00 às 23:30',
      faixas: [
        { identificador_faixa: '1', horario_inicio: '12:00', horario_fim: '16:00', aceita_reservas: true, exige_pagamento_antecipado: false, valor_por_pessoa: null, tamanho_maximo_grupo: 10, observacoes_regra: 'Reserva padrão sem taxa antecipada.' },
        { identificador_faixa: '2', horario_inicio: '19:00', horario_fim: '23:30', aceita_reservas: true, exige_pagamento_antecipado: true, valor_por_pessoa: 50, tamanho_maximo_grupo: 8, observacoes_regra: 'Exige sinal via PIX.' },
      ],
      eventos_especiais: [],
    },
    { data: '2026-12-24', dia_semana: 'Quinta-feira', aberto: false, motivo_fechamento: 'Recesso de Natal da equipe.', horario_portas: null, faixas: [], eventos_especiais: [] },
    { data: '2026-12-25', aberto: 'sim' },
  ],
}

describe('leitura da resposta do Reserve Maya', () => {
  it('dias, faixas de horário e o fechado com motivo; dia sem "aberto" válido fica de fora', () => {
    const dias = lerRespostaDoCalendario(RESPOSTA)
    expect(dias.map((d) => d.data)).toEqual(['2026-12-19', '2026-12-24'])
    expect(dias[0]).toMatchObject({ aberto: true, motivo: null, horarioPortas: '12:00 às 16:00 e 19:00 às 23:30' })
    expect(dias[0].faixas[1]).toEqual({
      inicio: '19:00',
      fim: '23:30',
      aceitaReservas: true,
      exigePagamento: true,
      valorPorPessoa: 50,
      maxGrupo: 8,
      observacoes: 'Exige sinal via PIX.',
    })
    expect(dias[1]).toMatchObject({ aberto: false, motivo: 'Recesso de Natal da equipe.', faixas: [] })
  })

  it('v1.102: evento especial completo (caso real: Noite Italiana, 18/02/2027)', () => {
    const [dia] = lerRespostaDoCalendario({
      dias: [
        {
          data: '2027-02-18',
          aberto: true,
          horario_portas: null,
          faixas: [{ horario_inicio: '18:00', horario_fim: '20:30', aceita_reservas: true, tamanho_maximo_grupo: 16 }],
          eventos_especiais: [
            { nome: 'Noite Italiana', horario_inicio: '20:00', horario_fim: '20:00', exige_pagamento_antecipado: false, valor_por_pessoa: null, tamanho_maximo_grupo: 15, esgotado: false, aceita_reservas_normais: false, mensagem: null },
          ],
        },
      ],
    })
    expect(dia.eventos).toEqual([
      { nome: 'Noite Italiana', inicio: '20:00', fim: '20:00', exigePagamento: false, valorPorPessoa: null, maxGrupo: 15, esgotado: false, aceitaReservasNormais: false, mensagem: null },
    ])
    expect(dia.faixas[0]).toMatchObject({ inicio: '18:00', fim: '20:30', maxGrupo: 16 })
  })

  it('meses do período e último dia do mês', () => {
    expect(mesesDoPeriodo('2026-12-20', '2027-02-03')).toEqual(['2026-12', '2027-01', '2027-02'])
    expect(ultimoDiaDoMes('2027-02')).toBe('2027-02-28')
    expect(ultimoDiaDoMes('2028-02')).toBe('2028-02-29')
  })
})

describe('consulta com memória (performance)', () => {
  const mockFetch = jest.fn()
  const fetchOriginal = global.fetch

  beforeAll(() => {
    global.fetch = mockFetch as unknown as typeof fetch
  })
  afterAll(() => {
    global.fetch = fetchOriginal
  })
  beforeEach(() => {
    loja.clear()
    mockFetch.mockReset()
    mockFetch.mockResolvedValue({ ok: true, json: async () => RESPOSTA })
    mockSetting.mockImplementation(async (k: string) =>
      k === 'reserve_maya_calendar_url' ? 'https://rm.supabase.co/functions/v1/calendar-query/' : k === 'reserve_maya_calendar_token' ? 'tok-123' : undefined
    )
  })

  it('desligado (sem endereço ou chave no Sistema): nada é consultado', async () => {
    mockSetting.mockResolvedValue(undefined)
    expect(await diasDoMes('rm-1', '2026-12')).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('primeira leitura consulta o mês inteiro; a segunda usa o guardado', async () => {
    const r1 = await diasDoMes('rm-1', '2026-12')
    expect(r1?.origem).toBe('consulta')
    const url = String(mockFetch.mock.calls[0][0])
    expect(url).toBe('https://rm.supabase.co/functions/v1/calendar-query?restaurant_id=rm-1&data_inicio=2026-12-01&data_fim=2026-12-31')
    expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe('Bearer tok-123')

    const r2 = await diasDoMes('rm-1', '2026-12')
    expect(r2?.origem).toBe('guardado')
    expect(r2?.dias.find((d) => d.data === '2026-12-24')?.aberto).toBe(false)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('"fresco" (conferência ao salvar) consulta de novo', async () => {
    await diasDoMes('rm-1', '2026-12')
    await diasDoMes('rm-1', '2026-12', { fresco: true })
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('aviso de mudança apaga o mês; se a consulta falhar, usa a última resposta boa', async () => {
    await diasDoMes('rm-1', '2026-12')
    expect(await esquecerCalendario('rm-1', ['2026-12-24'])).toBe(1)
    mockFetch.mockRejectedValueOnce(new Error('fora do ar'))
    const r = await diasDoMes('rm-1', '2026-12')
    expect(r?.origem).toBe('ultima_boa')
    expect(r?.dias.find((d) => d.data === '2026-12-24')?.motivo).toBe('Recesso de Natal da equipe.')
  })

  it('aviso sem datas (mudança sem data final): apaga todos os meses só desse restaurante', async () => {
    await diasDoMes('rm-1', '2026-12')
    await diasDoMes('rm-1', '2027-01')
    await diasDoMes('rm-2', '2026-12')
    expect(await esquecerCalendario('rm-1', [])).toBe(2)
    expect(loja.has('rm-cal2:rm-2:2026-12')).toBe(true)
    expect(loja.has('rm-cal2-ultima:rm-1:2026-12')).toBe(true)
  })
})

describe('assinatura do aviso', () => {
  const corpo = '{"restaurante_id":"rm-1","datas_afetadas":["2026-12-24"]}'
  const hex = createHmac('sha256', 'segredo').update(corpo).digest('hex')

  it('aceita com e sem o prefixo sha256=', () => {
    expect(assinaturaValida('segredo', corpo, `sha256=${hex}`)).toBe(true)
    expect(assinaturaValida('segredo', corpo, hex)).toBe(true)
  })

  it('recusa assinatura errada, corpo alterado ou sem assinatura', () => {
    expect(assinaturaValida('outro', corpo, `sha256=${hex}`)).toBe(false)
    expect(assinaturaValida('segredo', `${corpo} `, `sha256=${hex}`)).toBe(false)
    expect(assinaturaValida('segredo', corpo, null)).toBe(false)
  })
})

describe('a IA com dia fechado no Reserve Maya', () => {
  const dj: RegraAgenda = {
    id: 'r-dj', categoria: 'atracao', tipo: 'semanal', inicio: null, fim: null, diasSemana: [4, 5],
    textoCliente: 'DJ Fulano às 22h', notaInterna: null, ativa: true, atualizadaEm: '2026-11-01T00:00:00.000Z',
  }
  const dias = (inicio: string, n: number) => Array.from({ length: n }, (_, i) => resolverDia([dj], `2026-12-${String(Number(inicio.slice(8)) + i).padStart(2, '0')}`, []))

  it('dia fechado: só "a casa estará fechada", sem o DJ', () => {
    const r = JSON.parse(respostaDaConsulta(dias('2026-12-24', 1), new Map([['2026-12-24', 'Recesso de Natal da equipe.']])))
    expect(r.instruction).toContain('A casa estará fechada em quinta-feira, 24/12 (Recesso de Natal da equipe.)')
    expect(r.instruction).toContain('não informe programação')
    expect(JSON.stringify(r)).not.toContain('DJ Fulano')
    expect(r.dias_fechados).toEqual([{ date: '2026-12-24', date_label: 'quinta-feira, 24/12', fechado: true, motivo_fechamento: 'Recesso de Natal da equipe.' }])
  })

  it('período com um dia fechado: os outros seguem com a programação de sempre', () => {
    const r = JSON.parse(respostaDaConsulta(dias('2026-12-24', 2), new Map([['2026-12-24', null]])))
    expect(r.instruction).toMatch(/^A casa estará fechada em quinta-feira, 24\/12, segundo o sistema de reservas/)
    expect(r.dias.map((d: { date: string }) => d.date)).toEqual(['2026-12-25'])
    expect(r.dias[0].itens[0].texto).toBe('DJ Fulano às 22h')
  })

  it('sem dia fechado: a resposta é exatamente a de antes', () => {
    expect(respostaDaConsulta(dias('2026-12-24', 2), new Map())).toBe(respostaDaConsulta(dias('2026-12-24', 2)))
    expect(respostaDaConsulta(dias('2026-12-24', 2), new Map([['2026-12-31', null]]))).toBe(respostaDaConsulta(dias('2026-12-24', 2)))
  })
})
