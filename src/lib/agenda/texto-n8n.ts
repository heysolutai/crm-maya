import type { DiaDaAgenda } from './regras'

/**
 * Textos da Agenda CONGELADOS para o n8n: exatamente os da v1.77 (resposta de
 * consultar_agenda e bloco da confirmacao de reserva). So entram nas chamadas
 * do n8n (POST /api/ai-tools/{nome}); o Maestro usa os de regras.ts.
 *
 * Por que: o motor n8n precisa ficar intacto enquanto os restaurantes migram
 * para o Maestro. NAO edite para acompanhar regras.ts.
 */

const primeiraMaiuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Nomes das categorias padrao na v1.77: o n8n segue com eles, mesmo que a tela
 * mude o nome ("Valor de Entrada") ou o restaurante troque o nome do assunto
 * (v1.104). So o texto continua igual; as proprias seguem com o nome delas.
 */
const NOMES_V177: Record<string, string> = { entrada: 'Entrada', rodizio: 'Rodízio', atracao: 'Atração / DJ', observacao: 'Observação' }
const nomeDaCategoria = (i: DiaDaAgenda['itens'][number]) => NOMES_V177[i.categoria] ?? i.nomeCategoria

function frasesDoDia(dia: DiaDaAgenda): string {
  return dia.itens.map((i) => (i.categoria === 'observacao' ? i.texto : `${nomeDaCategoria(i)}: ${i.texto}`)).join('; ')
}

function notasDoDia(dia: DiaDaAgenda): string[] {
  return dia.itens.map((i) => i.notaInterna?.trim()).filter((n): n is string => !!n)
}

const SEM_PROGRAMACAO =
  'Não invente atração nem valor. Para preços fixos da casa, use os dados do restaurante ou a base de conhecimento.'

export function respostaDaConsultaN8n(dias: DiaDaAgenda[]): string {
  const comAlgo = dias.filter((d) => d.itens.length)
  const instrucao = comAlgo.length
    ? [
        ...dias.map((d) =>
          d.itens.length ? `${primeiraMaiuscula(d.rotulo)}: ${frasesDoDia(d)}.` : `${primeiraMaiuscula(d.rotulo)}: sem programação especial cadastrada.`
        ),
        'Informe ao cliente exatamente assim.',
        comAlgo.length < dias.length ? `Nos dias sem programação: ${SEM_PROGRAMACAO.charAt(0).toLowerCase()}${SEM_PROGRAMACAO.slice(1)}` : null,
        'Nunca diga ao cliente o que vier em nota interna.',
      ]
        .filter(Boolean)
        .join(' ')
    : `Sem programação especial cadastrada para ${dias.length === 1 ? 'esta data' : 'estas datas'}. ${SEM_PROGRAMACAO}`
  return JSON.stringify({
    dias: dias.map((d) => ({
      date: d.data,
      date_label: d.rotulo,
      programacao: d.itens.map((i) => ({ categoria: nomeDaCategoria(i), texto: i.texto })),
      ...(notasDoDia(d).length ? { nota_interna_NAO_DIZER_AO_CLIENTE: notasDoDia(d) } : {}),
    })),
    instruction: instrucao,
  })
}

export function blocoDaReservaN8n(dia: DiaDaAgenda): string | null {
  if (!dia.itens.length) return null
  const notas = notasDoDia(dia)
  return [
    `\n\nProgramação de ${dia.rotulo} (Agenda da casa): ${frasesDoDia(dia)}.`,
    'Depois de enviar a confirmação acima, conte isso ao cliente uma única vez, numa frase curta. Se a programação desse dia já foi dita nesta conversa, não repita.',
    notas.length ? `Nota interna (NÃO diga ao cliente): ${notas.join(' | ')}` : null,
  ]
    .filter(Boolean)
    .join(' ')
}
