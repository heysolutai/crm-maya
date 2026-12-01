import { prisma } from '@/lib/db'
import { avaliacaoAtrasadaDaConversa } from '@/lib/avaliacao/ciclo'
import { sentimentoDaNota } from '@/lib/avaliacao/regras'
import type { NativeTool } from './native'

/**
 * Nota atrasada da avaliacao: o cliente responde a pesquisa (do n8n) depois que
 * ela ja acabou, e quem atende e o Maestro. A ferramenta so aparece para a IA
 * nessas conversas (src/lib/maestro/engine.ts) e salva a nota em Avaliacoes,
 * como o fluxo salvaria. Fica fora da lista de nativas: nao se liga na tela.
 */
export const registrarAvaliacaoAtrasada: NativeTool = {
  name: 'registrar_avaliacao',
  label: 'Registrar avaliação atrasada',
  help: 'Salva em Avaliações a nota que o cliente deu depois que a pesquisa acabou.',
  description:
    'Registra a nota (1 a 5) e o comentário que o cliente deu à pesquisa de avaliação da visita, quando ele responde depois que ela acabou. Use só se o cliente estiver respondendo à pesquisa, uma vez.',
  promptHint: 'Só para a resposta atrasada à pesquisa de avaliação (veja o contexto).',
  parameters: [
    { key: 'nota', type: 'integer', description: 'Nota de 1 a 5 que o cliente deu. Nunca estime: se ele não disse, pergunte antes', required: true },
    { key: 'comentario', type: 'string', description: 'O que o cliente disse sobre a visita, com as palavras dele', required: false },
  ],
  isWrite: true,
  async run(ctx, args) {
    if (ctx.n8n || !ctx.conversa.id) return { ok: false, result: 'Ferramenta indisponível aqui.', error: 'fora do Maestro' }
    const pendente = await avaliacaoAtrasadaDaConversa(ctx.empresa.id, ctx.conversa.id)
    if (!pendente) {
      return {
        ok: false,
        result: 'Não há pesquisa de avaliação pendente nesta conversa. Não registre nota: siga o atendimento normalmente.',
        error: 'sem avaliacao pendente',
      }
    }
    const nota = Math.round(Number(args.nota))
    if (!Number.isFinite(nota) || nota < 1 || nota > 5) {
      return { ok: false, result: 'A nota precisa ser de 1 a 5. Pergunte ao cliente a nota dele.', error: 'nota invalida' }
    }
    const comentario = typeof args.comentario === 'string' ? args.comentario.trim().slice(0, 2000) : ''

    await prisma.review.create({
      data: {
        companyId: ctx.empresa.id,
        rating: nota,
        sentiment: sentimentoDaNota(nota),
        comment: comentario || null,
        customerName: ctx.cliente.nome || null,
        source: 'ai',
        clientId: ctx.cliente.id,
        conversationId: ctx.conversa.id,
        metadata: { tardia: true, via: 'maestro', pesquisa_enviada_em: pendente.enviadaEm.toISOString() },
      },
    })
    // Como na rota de avaliacoes: respondeu a pesquisa, nada de follow-up pendente.
    await prisma.followUpJob.updateMany({
      where: { conversationId: ctx.conversa.id, companyId: ctx.empresa.id, status: 'pending' },
      data: { status: 'cancelled' },
    })

    const link = pendente.linkGoogle || pendente.linkTripadvisor
    const partes = [`Avaliação registrada (nota ${nota}). Agradeça ao cliente em uma frase curta.`]
    if (nota >= 4 && link) {
      partes.push(`Como a nota foi boa, convide-o a deixar a avaliação também na internet, com este link exatamente: ${link}`)
    } else if (nota <= 2) {
      partes.push('Como a nota foi baixa, peça desculpas em uma frase e diga que a equipe vai olhar com atenção.')
    }
    partes.push('Não comece outra pesquisa.')
    return { ok: true, result: partes.join(' ') }
  },
}
