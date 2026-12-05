/**
 * v1.95 - Contato que nasce com o número no lugar do nome ganha o nome real
 * quando ele chega, com ou sem o 9.
 *
 * Caso real (Casa Brisa): a NicoChat mandou a confirmação da reserva antes de
 * o Marcelo escrever, o contato nasceu "554191512414" (sem o 9) e o telefone
 * ficou "5541991512414" (com o 9). Quando ele escreveu, o nome "Marcelo"
 * chegou e o CRM não usou, porque só trocava se nome === telefone.
 */

const mockCliente = { findMany: jest.fn(), updateMany: jest.fn() }
jest.mock('@/lib/db', () => ({ get prisma() { return { client: mockCliente } } }))
jest.mock('@/lib/realtime', () => ({ publishEvent: jest.fn() }))
jest.mock('@/lib/ai/pause', () => ({ pauseClientAI: jest.fn() }))
jest.mock('@/lib/solicitacoes/servico', () => ({ marcarAtendimentoIniciado: jest.fn() }))

import { nomeEhProvisorio, nomeReal, nomeParaTrocar } from '@/lib/nomeCliente'
import { preencherNomeProvisorio } from '@/lib/api/database'
import { canonicalPhone, phoneVariants } from '@/lib/api/utils'

beforeEach(() => {
  jest.clearAllMocks()
  mockCliente.updateMany.mockResolvedValue({ count: 1 })
})

describe('o que é nome provisório', () => {
  it.each([
    ['', true],
    ['   ', true],
    ['Novo Cliente', true],
    ['novo cliente', true],
    ['554191512414', true],
    ['5541991512414', true],
    ['+55 61 9825-0572', true],
    ['(61) 98254-0572', true],
    ['Marcelo', false],
    ['Marcelo (CB - Equipe Maya)', false],
    ['Hyago (equipe Maya)', false],
    ['Ana 2', false],
    ['😊', false],
  ])('%p -> %p', (nome, esperado) => {
    expect(nomeEhProvisorio(nome)).toBe(esperado)
  })

  it('nulo e indefinido também são provisórios', () => {
    expect(nomeEhProvisorio(null)).toBe(true)
    expect(nomeEhProvisorio(undefined)).toBe(true)
  })
})

describe('nome real entre os candidatos', () => {
  it('pula o vazio e o número, tira espaços das pontas', () => {
    expect(nomeReal('', 'Marcelo')).toBe('Marcelo')
    expect(nomeReal('556182540572', '  Ana Paula ')).toBe('Ana Paula')
    expect(nomeReal('Roberta Matos', 'Roberta Costa')).toBe('Roberta Matos')
  })

  it('sem nenhum nome de verdade: undefined', () => {
    expect(nomeReal(undefined, null, '', '+55 61 9825-0572')).toBeUndefined()
  })
})

describe('quando trocar o nome do contato', () => {
  it('caso do Marcelo: nome sem o 9, telefone com o 9, o nome chega e é usado', () => {
    expect(canonicalPhone('554191512414')).toBe('5541991512414') // por isso nome !== telefone
    expect(nomeParaTrocar('554191512414', 'Marcelo')).toBe('Marcelo')
  })

  it('nome que é o telefone com o 9 também troca', () => {
    expect(nomeParaTrocar('5561982540572', 'Helen Morais')).toBe('Helen Morais')
  })

  it('nome de verdade nunca muda (agenda, perfil ou digitado pela equipe)', () => {
    expect(nomeParaTrocar('Marcelo (CB - Equipe Maya)', 'Marcelo')).toBeUndefined()
    expect(nomeParaTrocar('Thays CB', 'Thays')).toBeUndefined()
    expect(nomeParaTrocar('Roberta Costa', 'Roberta Matos')).toBeUndefined()
  })

  it('o que chegou não é nome: não troca', () => {
    expect(nomeParaTrocar('556182540572', '')).toBeUndefined()
    expect(nomeParaTrocar('556182540572', undefined)).toBeUndefined()
    expect(nomeParaTrocar('556182540572', '+55 61 9825-0572')).toBeUndefined()
  })
})

describe('Evolution e Notificame (preencherNomeProvisorio)', () => {
  it('acha o contato pelas variações do número e troca só o nome provisório', async () => {
    mockCliente.findMany.mockResolvedValue([
      { id: 'c-numero', firstName: '554191512414' },
      { id: 'c-real', firstName: 'Marcelo (CB - Equipe Maya)' },
    ])

    await preencherNomeProvisorio('company-1', '554191512414', ' Marcelo ')

    const where = mockCliente.findMany.mock.calls[0][0].where
    expect(where.companyId).toBe('company-1')
    expect(where.OR[0].phone.in).toEqual(phoneVariants('554191512414'))
    expect(where.OR[0].phone.in).toContain('5541991512414')
    expect(mockCliente.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c-numero'] }, companyId: 'company-1' },
      data: { firstName: 'Marcelo' },
    })
  })

  it('nome que chegou é número ou vazio: nem procura', async () => {
    await preencherNomeProvisorio('company-1', '554191512414', '554191512414')
    await preencherNomeProvisorio('company-1', '554191512414', '')
    expect(mockCliente.findMany).not.toHaveBeenCalled()
  })

  it('todos já têm nome de verdade: não grava nada', async () => {
    mockCliente.findMany.mockResolvedValue([{ id: 'c-real', firstName: 'Marcelo' }])
    await preencherNomeProvisorio('company-1', '554191512414', 'Marcelo Souza')
    expect(mockCliente.updateMany).not.toHaveBeenCalled()
  })

  it('erro no banco não derruba o webhook', async () => {
    mockCliente.findMany.mockRejectedValue(new Error('banco fora'))
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(preencherNomeProvisorio('company-1', '554191512414', 'Marcelo')).resolves.toBeUndefined()
    aviso.mockRestore()
  })
})
