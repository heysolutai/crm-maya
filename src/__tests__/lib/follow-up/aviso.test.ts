/**
 * v1.86 - O aviso que o atendente vê ao mexer na etiqueta "Follow-up".
 */

import { avisoDoFollowUp } from '@/lib/follow-up/aviso'

it('agendado: quantas e quando sai a primeira (horário de Brasília)', () => {
  expect(avisoDoFollowUp({ acao: 'iniciado', agendadas: 2, primeira: '2026-12-04T12:00:00.000Z', motivo: null })).toEqual({
    title: 'Follow-up agendado',
    description: '2 mensagens. A primeira sai 04/12 às 09:00. Se o cliente responder, a sequência para sozinha.',
  })
})

it('não agendado: diz o porquê', () => {
  expect(avisoDoFollowUp({ acao: 'nao_iniciado', agendadas: 0, primeira: null, motivo: 'O follow-up está desligado nesta conexão.' })).toEqual({
    title: 'Etiqueta adicionada, mas o follow-up não foi agendado',
    description: 'O follow-up está desligado nesta conexão.',
  })
})

it('cancelado: quantas deixaram de sair; nada agendado = aviso normal da etiqueta', () => {
  expect(avisoDoFollowUp({ acao: 'parado', canceladas: 1 })).toEqual({
    title: 'Follow-up cancelado',
    description: '1 mensagem agendada não será enviada.',
  })
  expect(avisoDoFollowUp({ acao: 'parado', canceladas: 0 })).toBeNull()
  expect(avisoDoFollowUp(undefined)).toBeNull()
})
