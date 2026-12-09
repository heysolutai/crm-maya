import { consultarAgendaParaIA, DIAS_BUSCA_ASSUNTO } from '@/lib/agenda/servico'
import { MAX_DIAS_CONSULTA } from '@/lib/agenda/regras'
import type { NativeTool } from './native'

/**
 * consultar_agenda: o que vale numa data (entrada, rodizio, atracao/DJ,
 * observacao), ja resolvido pelo codigo (src/lib/agenda). Nunca horario, vaga
 * ou reserva: isso e do sistema de reservas.
 */
export const consultarAgenda: NativeTool = {
  name: 'consultar_agenda',
  label: 'Consultar a Agenda da Casa',
  help: 'A IA consulta o que vale em cada data (entrada, rodízio, atração, DJ), cadastrado na Agenda da Casa.',
  description:
    'Consulta a Agenda da casa: o que vale numa data (valor de entrada ou de rodízio, atração, DJ, banda, promoções, happy hour, ' +
    'observação do dia). Informe a data que o cliente disse (data, AAAA-MM-DD) ou um período de até ' +
    `${MAX_DIAS_CONSULTA} dias (data_inicio e data_fim). Sem data, quando o cliente pergunta se a casa tem algo ("tem open wine?", ` +
    `"tem happy hour?"), informe só o assunto: ela procura nos próximos ${DIAS_BUSCA_ASSUNTO} dias e diz quando acontece. ` +
    'Não serve para horário, vaga, dia fechado ou reserva: isso é do sistema de reservas.',
  promptHint: 'O que acontece num dia, valores que mudam por data e o que a casa oferece em certos dias vêm de consultar_agenda. Nunca responda de memória.',
  parameters: [
    { key: 'data', type: 'date', description: 'O dia que o cliente disse (AAAA-MM-DD)', required: false },
    { key: 'data_inicio', type: 'date', description: `Início de um período (até ${MAX_DIAS_CONSULTA} dias)`, required: false },
    { key: 'data_fim', type: 'date', description: 'Fim do período', required: false },
    {
      key: 'assunto',
      type: 'string',
      description: 'Sem data: o que o cliente perguntou se a casa tem, em poucas palavras (ex.: "open wine", "happy hour", "música ao vivo")',
      required: false,
    },
  ],
  // O n8n segue com a definicao da v1.95 (periodo de ate 7 dias). NAO edite para acompanhar a de cima.
  n8n: {
    description:
      'Consulta a Agenda da casa: o que vale numa data (valor de entrada ou de rodízio, atração, DJ, banda, observação do dia). ' +
      'Informe a data que o cliente disse (data, AAAA-MM-DD) ou um período de até 7 dias (data_inicio e data_fim). ' +
      'Não serve para horário, vaga, dia fechado ou reserva: isso é do sistema de reservas.',
    parameters: [
      { key: 'data', type: 'date', description: 'O dia que o cliente disse (AAAA-MM-DD)', required: false },
      { key: 'data_inicio', type: 'date', description: 'Início de um período (até 7 dias)', required: false },
      { key: 'data_fim', type: 'date', description: 'Fim do período', required: false },
    ],
  },
  isWrite: false,
  async run(ctx, args) {
    // O n8n recebe o texto congelado da v1.77; o Maestro, o atual, e (v1.99) com
    // os dias fechados do calendario do Reserve Maya deste restaurante.
    const r = ctx.n8n
      ? await consultarAgendaParaIA(ctx.empresa.id, args, new Date(), 'n8n')
      : await consultarAgendaParaIA(ctx.empresa.id, args, new Date(), 'maestro', ctx.inbox?.restaurant_id || null)
    return { ok: r.ok, result: r.result, ...(r.error ? { error: r.error } : {}) }
  },
}
