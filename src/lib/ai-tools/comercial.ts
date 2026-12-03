import { prisma } from '@/lib/db'
import { abrirSolicitacao, regrasDaIA, respostaParaIA, type DadosSolicitacao } from '@/lib/solicitacoes/servico'
import { REGRA_ESPECIALISTA_PADRAO } from '@/lib/solicitacoes/regras-padrao'
import { preencherResposta } from '@/lib/solicitacoes/funis'
import { primeiroNomeDoCliente } from '@/lib/nomeCliente'
import {
  CAMPO_QUALIFICACAO,
  QUALIFICACAO_INCOMPLETA,
  comRotulosDasPerguntas,
  faltaQualificar,
  lerQualificacao,
} from '@/lib/comercial/qualificacao'
import { dadosDaOportunidade, marcarForaDoPerfil, registrarOportunidade } from '@/lib/comercial/oportunidades'
import { enviarImagensDaIA } from './enviar-midia'
import type { NativeTool } from './native'
import type { ToolContext } from './types'

/**
 * Ferramentas do funil de oportunidades (modo Comercial / SDR). So existem
 * para empresa Comercial (registry): restaurante nunca as recebe nem consegue
 * executa-las.
 *
 * Quem mexe no card (o sistema garante, nao o prompt):
 *   registrar_interesse          -> abre o card em "Em qualificacao" (sem aviso)
 *   atualizar_qualificacao       -> grava respostas e duvidas pendentes (sem mudar a etapa)
 *   encaminhar_para_especialista -> o MESMO card vai para "Encaminhado" (aviso + pausa),
 *                                   so com as perguntas obrigatorias respondidas
 *   marcar_fora_do_perfil        -> "Fora do perfil" (so a partir de "Em qualificacao")
 * Dali em diante o card e do especialista.
 */

function texto(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
}

/** "Porte: 20 pessoas; Prazo: março" -> { Porte: '20 pessoas', Prazo: 'março' }. Ate 12 campos curtos. */
function lerDados(v: unknown): DadosSolicitacao {
  if (typeof v !== 'string' || !v.trim()) return {}
  const dados: DadosSolicitacao = {}
  for (const parte of v.split(/[;\n]+/).slice(0, 12)) {
    const i = parte.indexOf(':')
    if (i <= 0) continue
    const campo = parte.slice(0, i).trim().slice(0, 60)
    const valor = parte.slice(i + 1).trim().slice(0, 300)
    if (campo && valor) dados[campo] = valor
  }
  return dados
}

function semConversa(acao: string) {
  return { ok: false, result: `Sem conversa para ${acao}.`, error: 'sem conversa' }
}

async function settingsDaEmpresa(companyId: string): Promise<unknown> {
  const c = await prisma.company.findUnique({ where: { id: companyId }, select: { settings: true } })
  return c?.settings ?? null
}

/** Especialista pela categoria (ou o padrao, ou o primeiro ligado). Null = nenhum especialista ligado. */
async function especialista(companyId: string, categoria: string) {
  const regras = (await regrasDaIA(companyId)).filter((r) => r.funnel === 'eventos')
  return (
    regras.find((r) => r.key === categoria) ?? regras.find((r) => r.key === REGRA_ESPECIALISTA_PADRAO) ?? regras[0] ?? null
  )
}

function dadosDoLead(ctx: ToolContext) {
  return {
    companyId: ctx.empresa.id,
    clientId: ctx.cliente.id,
    clienteNome: ctx.cliente.nome || null,
    clienteTelefone: ctx.cliente.telefone || null,
  }
}

export const registrarInteresse: NativeTool = {
  name: 'registrar_interesse',
  label: 'Registrar interesse do lead',
  help: 'No primeiro sinal de interesse, a IA abre o card do lead em Oportunidades › Em qualificação.',
  description:
    'Abre (ou atualiza) o card do lead em Oportunidades, na etapa Em qualificação. Use uma vez por conversa, no primeiro sinal de interesse (veja no roteiro o que conta como interesse). Não avisa a equipe e não muda nada para o lead.',
  promptHint: 'No primeiro sinal de interesse, chame registrar_interesse uma vez (veja o roteiro).',
  parameters: [
    { key: 'resumo', type: 'string', description: 'O que o lead procura, em uma frase, com as palavras dele', required: true },
    { key: 'categoria', type: 'string', description: 'Especialista provável, se já der para saber (veja o roteiro)', required: false },
  ],
  isWrite: true,
  async run(ctx, args) {
    if (!ctx.conversa.id) return semConversa('registrar o interesse')
    const regra = texto(args.categoria) ? await especialista(ctx.empresa.id, texto(args.categoria)) : null
    const r = await registrarOportunidade({
      ...dadosDoLead(ctx),
      conversationId: ctx.conversa.id,
      regra,
      resumo: texto(args.resumo) || null,
    })
    return {
      ok: true,
      result:
        r.stage !== 'interesse'
          ? 'Este lead já está com um especialista. Siga a conversa normalmente.'
          : r.nova
            ? 'Interesse registrado. Siga a conversa normalmente, com a qualificação do roteiro; não comente isso com o lead.'
            : // Ja existia (o card so foi atualizado): o modelo chamava quase toda mensagem (v1.89).
              'O interesse deste lead já estava registrado (o card foi atualizado). Não chame registrar_interesse de novo nesta conversa: siga a qualificação do roteiro; não comente isso com o lead.',
    }
  },
}

export const atualizarQualificacao: NativeTool = {
  name: 'atualizar_qualificacao',
  label: 'Atualizar a qualificação',
  help: 'A IA grava no card as respostas da qualificação e as dúvidas que a base não respondeu.',
  description:
    'Grava no card do lead as respostas das perguntas de qualificação e as dúvidas que a base de conhecimento não respondeu. Use a cada resposta de qualificação ou dúvida sem resposta. Não encaminha nem muda a etapa.',
  promptHint: 'A cada resposta de qualificação ou dúvida sem resposta, chame atualizar_qualificacao.',
  parameters: [
    {
      key: 'respostas',
      type: 'string',
      description: 'Respostas da qualificação, no formato "Campo: valor; Campo: valor", com os nomes do roteiro. Só o que o lead disse',
      required: false,
    },
    { key: 'duvidas', type: 'string', description: 'Dúvida que a base não respondeu, com as palavras do lead', required: false },
    { key: 'resumo', type: 'string', description: 'Resumo atualizado do que o lead procura, se mudou', required: false },
  ],
  isWrite: true,
  async run(ctx, args) {
    if (!ctx.conversa.id) return semConversa('atualizar a qualificação')
    const q = lerQualificacao(await settingsDaEmpresa(ctx.empresa.id))
    const respostas = comRotulosDasPerguntas(q, lerDados(args.respostas))
    const duvidas = texto(args.duvidas)
    if (!Object.keys(respostas).length && !duvidas && !texto(args.resumo)) {
      return { ok: true, result: 'Nada para gravar: mande as respostas no formato "Campo: valor" ou a dúvida. Siga a conversa.' }
    }
    const r = await registrarOportunidade({
      ...dadosDoLead(ctx),
      conversationId: ctx.conversa.id,
      regra: null,
      resumo: texto(args.resumo) || null,
      respostas,
      duvidas,
    })
    const todos = await dadosDaOportunidade(ctx.empresa.id, ctx.conversa.id, ctx.cliente.id)
    const falta = faltaQualificar(q, todos)
    const proximo = falta.length
      ? `Ainda falta qualificar: ${falta.join(', ')}. Pergunte uma de cada vez, no momento certo da conversa.`
      : 'As perguntas obrigatórias estão respondidas: pergunte se ficou alguma dúvida e se pode passar o contato para o especialista.'
    return {
      ok: true,
      result: [
        'Gravado no card.',
        duvidas ? 'Diga ao lead que o especialista vai responder essa dúvida e siga a conversa (não transfira por isso).' : null,
        r.stage === 'interesse' ? proximo : 'Este lead já está com um especialista.',
      ]
        .filter(Boolean)
        .join(' '),
    }
  },
}

export const encaminharParaEspecialista: NativeTool = {
  name: 'encaminhar_para_especialista',
  label: 'Encaminhar para o especialista',
  help: 'Lead qualificado: a IA passa o mesmo card para Encaminhado, avisa o especialista e para de responder.',
  description:
    'Passa o lead qualificado para o especialista: o card vai para Oportunidades › Encaminhado, a equipe é avisada e, conforme a regra, você para de responder. Use só depois das perguntas obrigatórias respondidas e do "sim" do lead, ou quando ele pedir para falar com um especialista ou vendedor.',
  promptHint: 'Lead qualificado e de acordo: siga os passos do especialista e chame encaminhar_para_especialista.',
  parameters: [
    { key: 'categoria', type: 'string', description: 'Especialista (veja o roteiro)', required: false },
    { key: 'resumo', type: 'string', description: 'O que o lead procura, em poucas frases, com as palavras dele', required: true },
    {
      key: 'respostas',
      type: 'string',
      description: 'Respostas da qualificação que ainda não foram gravadas, no formato "Campo: valor; Campo: valor"',
      required: false,
    },
    {
      key: 'dados',
      type: 'string',
      description: 'Dados para o especialista que o lead informou nesta conversa, no formato "Campo: valor; Campo: valor". Nunca invente',
      required: false,
    },
    {
      key: 'pedido_do_lead',
      type: 'boolean',
      description: 'Verdadeiro só quando o próprio lead pediu para falar com um especialista ou vendedor antes de terminar a qualificação',
      required: false,
    },
  ],
  isWrite: true,
  async run(ctx, args) {
    if (!ctx.conversa.id) return semConversa('encaminhar')
    const regra = await especialista(ctx.empresa.id, texto(args.categoria))
    if (!regra) {
      return {
        ok: false,
        result: 'Nenhum especialista está configurado agora. Peça desculpas e ofereça um atendente (transferir_para_humano).',
        error: 'sem especialista',
      }
    }
    const q = lerQualificacao(await settingsDaEmpresa(ctx.empresa.id))
    const respostas = comRotulosDasPerguntas(q, lerDados(args.respostas))
    const dadosNovos = lerDados(args.dados)
    const noCard = await dadosDaOportunidade(ctx.empresa.id, ctx.conversa.id, ctx.cliente.id)
    const falta = faltaQualificar(q, { ...noCard, ...respostas, ...dadosNovos })
    const pedido = args.pedido_do_lead === true

    // A trava: sem as obrigatorias, nao encaminha (a nao ser que o lead peca).
    if (falta.length && !pedido) {
      if (Object.keys(respostas).length) {
        await registrarOportunidade({ ...dadosDoLead(ctx), conversationId: ctx.conversa.id, regra, respostas })
      }
      return {
        ok: true,
        result: `Ainda não dá para encaminhar: falta qualificar ${falta.join(', ')}. Pergunte ao lead, uma pergunta por vez, grave com atualizar_qualificacao e chame encaminhar_para_especialista de novo. Se ele pedir para falar logo com o especialista, chame com pedido_do_lead verdadeiro.`,
      }
    }

    const resumo = texto(args.resumo) || null
    await abrirSolicitacao({
      ...dadosDoLead(ctx),
      regra,
      conversationId: ctx.conversa.id,
      resumo,
      dados: { ...respostas, ...dadosNovos, ...(falta.length ? { [CAMPO_QUALIFICACAO]: QUALIFICACAO_INCOMPLETA } : {}) },
      origem: 'ia',
      actor: 'ai',
      tipo: 'comercial',
    })
    return {
      ok: true,
      result: respostaParaIA(regra, { nome: primeiroNomeDoCliente(ctx.cliente.nome) ?? '', resumo, restaurante: ctx.empresa.nome }, 'comercial'),
    }
  },
}

export const marcarForaDoPerfilTool: NativeTool = {
  name: 'marcar_fora_do_perfil',
  label: 'Marcar fora do perfil',
  help: 'O lead não é o perfil atendido: a IA leva o card para Fora do perfil e se despede com educação.',
  description:
    'Marca o lead como fora do perfil (card em Oportunidades › Fora do perfil) quando ele cai num critério de desqualificação do roteiro. Não use se houver dúvida: pergunte antes. Não avisa a equipe.',
  promptHint: 'Lead fora do perfil (veja o roteiro): chame marcar_fora_do_perfil com o motivo.',
  parameters: [{ key: 'motivo', type: 'string', description: 'Por que está fora do perfil, com base no que o lead disse', required: true }],
  isWrite: true,
  async run(ctx, args) {
    if (!ctx.conversa.id) return semConversa('marcar o lead')
    const r = await marcarForaDoPerfil({ ...dadosDoLead(ctx), conversationId: ctx.conversa.id, motivo: texto(args.motivo) })
    if (r === 'com_especialista') {
      return { ok: true, result: 'Este lead já está com um especialista: não marque fora do perfil. Siga a conversa normalmente.' }
    }
    const q = lerQualificacao(await settingsDaEmpresa(ctx.empresa.id))
    const mensagem = preencherResposta(q.mensagemForaDoPerfil, {
      nome: primeiroNomeDoCliente(ctx.cliente.nome) ?? '',
      empresa: ctx.empresa.nome,
      restaurante: ctx.empresa.nome,
    })
    return {
      ok: true,
      result: mensagem
        ? `Lead marcado como fora do perfil. Despeça-se com base nesta mensagem, adaptando ao contexto sem mudar o sentido: "${mensagem}". Se ele continuar com dúvidas sobre a empresa, responda normalmente; não reabra a qualificação.`
        : 'Lead marcado como fora do perfil. Despeça-se com educação. Se ele continuar com dúvidas sobre a empresa, responda normalmente; não reabra a qualificação.',
    }
  },
}

/**
 * Apresentacao da oferta (regra de especialista no modo 'apresentar'): manda o
 * texto EXATAMENTE como foi escrito e as fotos, e o card nasce em "Em
 * qualificacao". Nao aparece na aba Ferramentas: vem junto com o funil quando
 * algum especialista usa apresentacao.
 */
export const apresentarOferta: NativeTool = {
  name: 'apresentar_oferta',
  label: 'Apresentar a oferta',
  help: 'Envia a apresentação (texto e fotos) do especialista logo depois do interesse.',
  description:
    'Envia ao lead a apresentação da oferta (texto e fotos cadastrados pela empresa). Use logo depois do primeiro sinal de interesse, só para os especialistas que têm apresentação, uma vez por conversa.',
  promptHint: 'Use só para os especialistas com apresentação, uma vez por conversa (veja o roteiro).',
  parameters: [{ key: 'categoria', type: 'string', description: 'Especialista com apresentação (veja o roteiro)', required: true }],
  isWrite: true,
  async run(ctx, args) {
    if (!ctx.conversa.id) return semConversa('apresentar')
    const regras = (await regrasDaIA(ctx.empresa.id)).filter((r) => r.funnel === 'eventos' && r.flowMode === 'apresentar')
    const regra = regras.find((r) => r.key === texto(args.categoria)) ?? regras[0]
    if (!regra || !regra.introMessage.trim()) {
      return { ok: false, result: 'Este especialista não tem apresentação cadastrada. Siga com a qualificação.', error: 'sem apresentacao' }
    }
    await registrarOportunidade({ ...dadosDoLead(ctx), conversationId: ctx.conversa.id, regra })
    const depois = 'Siga com a qualificação do roteiro.'
    if (regra.introImages.length) {
      const r = await enviarImagensDaIA({
        companyId: ctx.empresa.id,
        conversationId: ctx.conversa.id,
        urls: regra.introImages,
        legendaPrimeira: regra.introMessage.trim(),
      })
      if (r.enviadas > 0) {
        return { ok: true, result: `A apresentação e ${r.enviadas === 1 ? 'a foto foram enviadas' : `as ${r.enviadas} fotos foram enviadas`} ao lead. Não repita a apresentação. ${depois}` }
      }
      return {
        ok: true,
        result: `Não consegui enviar as fotos. Envie ao lead exatamente esta apresentação: "${regra.introMessage.trim()}". ${depois}`,
        error: `fotos nao enviadas: ${r.motivo ?? 'motivo desconhecido'}`,
      }
    }
    return { ok: true, result: `Envie ao lead exatamente esta apresentação, sem mudar nada: "${regra.introMessage.trim()}". ${depois}` }
  },
}

/** Ferramentas do funil, na ordem do roteiro (apresentar_oferta vem a parte). */
export const FERRAMENTAS_COMERCIAIS: NativeTool[] = [
  registrarInteresse,
  atualizarQualificacao,
  encaminharParaEspecialista,
  marcarForaDoPerfilTool,
]
