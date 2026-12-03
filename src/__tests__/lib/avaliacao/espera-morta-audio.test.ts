/**
 * v1.87 - Resposta em ÁUDIO (ou mídia) para uma avaliação que o n8n já tinha
 * encerrado (a espera não existe mais: 404/409/410).
 *
 * Áudio e mídia gastam a espera do fluxo na entrada (o job deles não é
 * cancelável) e chegam ao worker com a url pronta. Antes, nesse caso a espera
 * morta virava "erro HTTP 409" com 3 tentativas e a conversa seguia "Em
 * avaliação" até o prazo. Agora é tratada igual ao texto.
 */

import type { Job } from 'bullmq'
import type { N8NWebhookJob } from '@/lib/queue/queues'

const mockRegistrarTurno = jest.fn()
const mockEncerrar = jest.fn()
const mockConsumir = jest.fn()

jest.mock('@/lib/db', () => ({ prisma: { message: { findFirst: jest.fn(), updateMany: jest.fn() } } }))
jest.mock('@/lib/queue/connection', () => ({ getRedisConnection: jest.fn() }))
jest.mock('@/lib/queue/queues', () => ({ QUEUE_NAMES: {}, reagendarN8NWebhook: jest.fn() }))
jest.mock('@/lib/conversations/resume-url', () => ({ consumirResumeUrl: (...a: unknown[]) => mockConsumir(...a) }))
jest.mock('@/lib/channels/adapters/whatsapp-cloud', () => ({ sendCloudTyping: jest.fn() }))
jest.mock('@/lib/ai/turns', () => ({ registrarTurno: (...a: unknown[]) => mockRegistrarTurno(...a) }))
jest.mock('@/lib/avaliacao/ciclo', () => ({
  encerrarAvaliacao: (...a: unknown[]) => mockEncerrar(...a),
  estadoDaAvaliacaoDaConversa: jest.fn(),
}))
const mockMotivoSemDestino = jest.fn()
jest.mock('@/lib/ai/motivo-sem-destino', () => ({ motivoSemDestino: (...a: unknown[]) => mockMotivoSemDestino(...a) }))

import { processN8NWebhook } from '@/lib/queue/workers/n8n-webhook.worker'

const ESPERA = 'https://webhook.reservemaya.com.br/webhook-waiting/37526?signature=abc'

function job(data: Partial<N8NWebhookJob>): Job<N8NWebhookJob> {
  return {
    id: 'job-1',
    attemptsMade: 0,
    opts: { attempts: 3 },
    data: {
      webhookUrl: '',
      payload: { conteudo: 'Foi tudo ótimo', fromMe: false, ai_status: 'active' },
      companyId: 'company-1',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      ...data,
    },
  } as unknown as Job<N8NWebhookJob>
}

const respostaHttp = (status: number) => ({ ok: status < 400, status, text: async () => 'execucao terminada' })

beforeEach(() => {
  jest.clearAllMocks()
  mockConsumir.mockResolvedValue(null)
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  jest.restoreAllMocks()
})

it.each([404, 409, 410])('áudio para espera que o n8n já encerrou (HTTP %i): encerra a avaliação, sem erro e sem repetir', async (status) => {
  global.fetch = jest.fn().mockResolvedValue(respostaHttp(status)) as unknown as typeof fetch

  const r = await processN8NWebhook(job({ webhookUrl: ESPERA, esperaDoFluxo: true }))

  expect(r).toEqual({ skipped: true })
  expect(global.fetch).toHaveBeenCalledWith(ESPERA, expect.objectContaining({ method: 'POST' }))
  expect(mockRegistrarTurno).toHaveBeenCalledWith(
    expect.objectContaining({
      status: 'ignorado',
      destino: 'fluxo_externo',
      motivo: 'a avaliação já tinha terminado no n8n',
      httpStatus: status,
    })
  )
  expect(mockEncerrar).toHaveBeenCalledWith('company-1', 'conv-1', 'fluxo_nao_retomou')
})

it('texto: continua igual (a espera consumida no envio também encerra a avaliação)', async () => {
  mockConsumir.mockResolvedValue(ESPERA)
  global.fetch = jest.fn().mockResolvedValue(respostaHttp(409)) as unknown as typeof fetch

  const r = await processN8NWebhook(job({ webhookUrl: 'https://n8n/webhook/atendimento', resolverResumeUrl: true }))

  expect(r).toEqual({ skipped: true })
  expect(global.fetch).toHaveBeenCalledWith(ESPERA, expect.anything())
  expect(mockEncerrar).toHaveBeenCalledWith('company-1', 'conv-1', 'fluxo_nao_retomou')
})

it('webhook comum (fora da avaliação) com 409: segue como erro, com nova tentativa, e não mexe na avaliação', async () => {
  global.fetch = jest.fn().mockResolvedValue(respostaHttp(409)) as unknown as typeof fetch

  await expect(processN8NWebhook(job({ webhookUrl: 'https://n8n/webhook/atendimento' }))).rejects.toThrow('N8N webhook returned 409')

  expect(mockEncerrar).not.toHaveBeenCalled()
  expect(mockRegistrarTurno).not.toHaveBeenCalled() // erro só é registrado na última tentativa
})

it('v1.90: mensagem sem destino (avaliação já fechada, sem IA) grava o motivo de verdade', async () => {
  global.fetch = jest.fn() as unknown as typeof fetch
  mockMotivoSemDestino.mockResolvedValue('IA desligada neste WhatsApp')

  const r = await processN8NWebhook(job({ webhookUrl: '', resolverResumeUrl: false, payload: { conteudo: 'Claro', fromMe: false, numero_cliente: '554991249992' } }))

  expect(r).toEqual({ skipped: true })
  expect(global.fetch).not.toHaveBeenCalled()
  expect(mockMotivoSemDestino).toHaveBeenCalledWith('company-1', 'conv-1', '554991249992')
  expect(mockRegistrarTurno).toHaveBeenCalledWith(expect.objectContaining({ status: 'ignorado', motivo: 'IA desligada neste WhatsApp', destino: null }))
})

it('áudio com outra falha do n8n (500): segue como erro, com nova tentativa', async () => {
  global.fetch = jest.fn().mockResolvedValue(respostaHttp(500)) as unknown as typeof fetch

  await expect(processN8NWebhook(job({ webhookUrl: ESPERA, esperaDoFluxo: true }))).rejects.toThrow('N8N webhook returned 500')

  expect(mockEncerrar).not.toHaveBeenCalled()
})
