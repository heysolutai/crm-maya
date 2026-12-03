/**
 * v1.90 - Mensagem sem destino na fila de entrega ao n8n: o motivo certo.
 *
 * Caso real (Aspas, 02/12 10:29): a avaliação da Thalita terminou certinho
 * (nota 5, link do Google) e as mensagens seguintes ("Foi uma experiência
 * fantástica…", "Claro") ficaram sem destino, porque o Aspas não usa IA no
 * atendimento. A fila gravava "sem fluxo de IA configurado" = PROBLEMA falso.
 */

import { explicarTurno, ehProblema, MOTIVOS } from '@/lib/ai/motivos'

const mockAgente = jest.fn()
const mockEquipe = jest.fn()

jest.mock('@/lib/maestro/agente', () => ({ resolverAgenteDaConversa: (...a: unknown[]) => mockAgente(...a) }))
jest.mock('@/lib/solicitacoes/avisos', () => ({ ehNumeroDaEquipe: (...a: unknown[]) => mockEquipe(...a) }))

import { motivoSemDestino } from '@/lib/ai/motivo-sem-destino'

const agente = (extra: Record<string, unknown> = {}) => ({ id: 'ag-1', engine: 'maestro', isActive: true, onlyPhone: null, ...extra })

beforeEach(() => {
  jest.clearAllMocks()
  mockEquipe.mockResolvedValue(false)
})

const explicacao = (motivo: string) =>
  explicarTurno({ status: 'ignorado', motivo, createdAt: new Date(), respondidoEm: null, pausadoAte: null, bloqueios: 0, httpStatus: null, destino: null })

it('IA desligada no WhatsApp (o Aspas): motivo normal, fora de "Problemas"', async () => {
  mockAgente.mockResolvedValue(agente({ isActive: false }))
  const motivo = await motivoSemDestino('company-1', 'conv-1', '554991249992')
  expect(motivo).toBe(MOTIVOS.IA_DESLIGADA)
  expect(ehProblema(explicacao(motivo))).toBe(false)
  expect(explicacao(motivo).resultado).toBe('IA desligada')
})

it('IA só para números de teste e cliente fora da lista: motivo normal', async () => {
  mockAgente.mockResolvedValue(agente({ onlyPhone: '5511999990000' }))
  const motivo = await motivoSemDestino('company-1', 'conv-1', '554991249992')
  expect(motivo).toBe(MOTIVOS.IA_SO_OUTRO_NUMERO)
  expect(ehProblema(explicacao(motivo))).toBe(false)
})

it('número da equipe: motivo normal', async () => {
  mockAgente.mockResolvedValue(agente())
  mockEquipe.mockResolvedValue(true)
  const motivo = await motivoSemDestino('company-1', 'conv-1', '5547999990000')
  expect(motivo).toBe(MOTIVOS.NUMERO_DA_EQUIPE)
  expect(ehProblema(explicacao(motivo))).toBe(false)
})

it('IA LIGADA e mesmo assim sem destino: continua sendo problema (configuração quebrada)', async () => {
  mockAgente.mockResolvedValue(agente())
  const motivo = await motivoSemDestino('company-1', 'conv-1', '554991249992')
  expect(motivo).toBe(MOTIVOS.SEM_FLUXO)
  expect(ehProblema(explicacao(motivo))).toBe(true)
})

it('sem agente nenhum ou erro ao ler: fica "sem fluxo" (lado seguro: aparece para o suporte)', async () => {
  mockAgente.mockResolvedValue(null)
  expect(await motivoSemDestino('company-1', 'conv-1', null)).toBe(MOTIVOS.SEM_FLUXO)

  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockAgente.mockRejectedValue(new Error('banco fora'))
  expect(await motivoSemDestino('company-1', 'conv-1', '554991249992')).toBe(MOTIVOS.SEM_FLUXO)
  jest.restoreAllMocks()
})
