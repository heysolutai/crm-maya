import { prisma } from '@/lib/db'
import { buildCapabilitiesPrompt, listCompanyTools, toFunctions, type ResolvedTool } from '@/lib/ai-tools/registry'
import { executeTool } from '@/lib/ai-tools/executor'
import { buildTestContext } from '@/lib/ai-tools/context'
import { validateArgs } from '@/lib/ai-tools/params'
import { collectPaths } from '@/lib/ai-tools/template'
import { papelDe } from '@/lib/ai-tools/roteiro'
import { comProgramacaoDoDia } from '@/lib/agenda/reserva'
import { explicarFalhaFerramenta, type FalhaFerramentaExplicada } from '@/lib/erros/ferramentas'
import { resolverChave } from './agente'
import { comoRecord, lerConfigMaestro, motivoModeloForaDoMaestro, type ConfigMaestro } from './config'
import {
  calculateCost,
  dataDoModeloBR,
  FORNECEDORES,
  getModelByValue,
  getModelLabel,
  situacaoDoModelo,
  type NivelRaciocinio,
} from '@/lib/aiConfig'
import { primeiroNomeDoCliente } from '@/lib/nomeCliente'
import { historicoSimulado, type MensagemChat } from './historico'
import { quebrarResposta, semLinhasDeMarcador } from './enviar'
import { argsComoObjeto, conversar, ErroModelo, type ChamadaTool, type ResultadoFerramenta } from './llm'
import { montarSystemPrompt } from './prompt'
import { lerSilencio } from './silencio'
import { proximoPassoDaColeta } from '@/lib/ai-tools/native'
import { regrasDaIA, respostaParaIA } from '@/lib/solicitacoes/servico'
import { REGRA_ATENDIMENTO_PADRAO, REGRA_ESPECIALISTA_PADRAO, REGRA_EVENTO_PADRAO } from '@/lib/solicitacoes/regras-padrao'
import { tipoNegocio, type TipoNegocio } from '@/lib/tipoNegocio'
import { tipoDaEmpresa } from '@/lib/tipoNegocio.server'
import { revisarResposta } from './revisao'
import { expandirPartes, expandirRespostas, respostasOficiais } from './resposta-oficial'
import { modoRespostaFaq } from '@/lib/ai-tools/base-conhecimento'
import { aplicarEmojis } from '@/lib/personalidade'
import { lerQualificacao } from '@/lib/comercial/qualificacao'
import { preencherResposta } from '@/lib/solicitacoes/funis'

/**
 * Playground do Maestro ("Testar a IA"): o MESMO prompt, modelo e ferramentas
 * do atendimento real, sem precisar de um numero de WhatsApp. Nao cria
 * conversa, mensagem nem AiTurn, e nada e enviado por WhatsApp.
 *
 *   - historico vem da tela, nao do banco;
 *   - as ferramentas do restaurante rodam DE VERDADE (pedido do restaurante:
 *     ver o dado real): consultar e reservar/cancelar no sistema externo,
 *     inscrever em evento. Usam o WhatsApp escolhido (ID do restaurante) e o
 *     "cliente do teste" (nome/telefone digitados na tela);
 *   - so e SIMULADO o que depende de uma conversa de verdade (transferir pra
 *     atendente, encaminhar pra eventos, anotar reserva no CRM);
 *   - falha de ferramenta volta explicada (src/lib/erros/ferramentas.ts).
 */

/** Ferramentas que so existem dentro de uma conversa real: no teste, simuladas. */
export const SO_EM_CONVERSA = new Set([
  'transferir_para_humano',
  'encaminhar_para_eventos',
  'apresentar_evento_personalizado',
  'registrar_reserva',
  // Comercial (SDR): o card do lead so existe numa conversa de verdade.
  'registrar_interesse',
  'atualizar_qualificacao',
  'encaminhar_para_especialista',
  'marcar_fora_do_perfil',
  'apresentar_oferta',
])

/**
 * Comercial: o que as ferramentas do funil devolvem no teste. Sem card de
 * verdade, a trava das perguntas obrigatorias nao roda aqui (roda na conversa
 * real); o resto e o mesmo texto que a IA receberia.
 */
async function simularFunilComercial(
  companyId: string,
  tool: Pick<ResolvedTool, 'name' | 'label'>,
  args: Record<string, string | number | boolean>,
  cliente: ClienteDoTeste | null,
  empresa: { nome: string; settings: unknown }
): Promise<{ texto: string; encerra: boolean } | null> {
  const nome = primeiroNomeDoCliente(cliente?.nome) ?? ''
  const categoria = typeof args.categoria === 'string' ? args.categoria : ''
  switch (tool.name) {
    case 'registrar_interesse':
      return {
        texto: 'Interesse registrado. Siga a conversa normalmente, com a qualificação do roteiro; não comente isso com o lead.',
        encerra: false,
      }
    case 'atualizar_qualificacao': {
      const duvida = typeof args.duvidas === 'string' && args.duvidas.trim()
      return {
        texto: [
          'Gravado no card.',
          duvida ? 'Diga ao lead que o especialista vai responder essa dúvida e siga a conversa (não transfira por isso).' : null,
          'Siga a qualificação do roteiro; com as obrigatórias respondidas, pergunte se ficou alguma dúvida e se pode passar o contato para o especialista.',
        ]
          .filter(Boolean)
          .join(' '),
        encerra: false,
      }
    }
    case 'marcar_fora_do_perfil': {
      const q = lerQualificacao(empresa.settings)
      const mensagem = preencherResposta(q.mensagemForaDoPerfil, { nome, empresa: empresa.nome, restaurante: empresa.nome })
      return {
        texto: mensagem
          ? `Lead marcado como fora do perfil. Despeça-se com base nesta mensagem, adaptando ao contexto sem mudar o sentido: "${mensagem}". Se ele continuar com dúvidas sobre a empresa, responda normalmente; não reabra a qualificação.`
          : 'Lead marcado como fora do perfil. Despeça-se com educação.',
        encerra: false,
      }
    }
    case 'apresentar_oferta': {
      const regras = (await regrasDaIA(companyId)).filter((r) => r.funnel === 'eventos' && r.flowMode === 'apresentar')
      const regra = regras.find((r) => r.key === categoria) ?? regras[0]
      if (!regra?.introMessage.trim()) return null
      const fotos = regra.introImages.length
      return {
        texto: `A apresentação foi enviada ao lead${fotos ? ` com ${fotos === 1 ? '1 foto' : `${fotos} fotos`}` : ''}: "${regra.introMessage.trim()}". Não repita a apresentação. Siga com a qualificação do roteiro.`,
        encerra: false,
      }
    }
    case 'encaminhar_para_especialista': {
      const especialistas = (await regrasDaIA(companyId)).filter((r) => r.funnel === 'eventos')
      const regra =
        especialistas.find((r) => r.key === categoria) ??
        especialistas.find((r) => r.key === REGRA_ESPECIALISTA_PADRAO) ??
        especialistas[0]
      if (!regra) return null
      const resumo = typeof args.resumo === 'string' ? args.resumo : null
      return { texto: respostaParaIA(regra, { nome, resumo, restaurante: empresa.nome }, 'comercial'), encerra: regra.pauseAi }
    }
  }
  return null
}

/**
 * Simulação fiel às regras de encaminhamento do restaurante: a IA do teste
 * recebe a MESMA instrução de resposta que receberia de verdade (mensagem da
 * regra, pausa ou não), e a apresentação mostra o texto cadastrado. Nada é
 * gravado e nenhuma mensagem sai.
 */
async function simularEncaminhamento(
  companyId: string,
  tool: Pick<ResolvedTool, 'name' | 'label'>,
  args: Record<string, string | number | boolean>,
  cliente: ClienteDoTeste | null
): Promise<{ texto: string; encerra: boolean }> {
  const categoria = typeof args.categoria === 'string' ? args.categoria : ''
  try {
    const dadosEmpresa = await prisma.company.findUnique({ where: { id: companyId }, select: { name: true, tradeName: true, settings: true } })
    const tipo: TipoNegocio = tipoNegocio(dadosEmpresa?.settings)
    if (tipo === 'comercial') {
      const sim = await simularFunilComercial(companyId, tool, args, cliente, {
        nome: dadosEmpresa?.tradeName || dadosEmpresa?.name || '',
        settings: dadosEmpresa?.settings ?? null,
      })
      if (sim) return sim
    }
    const regras = await regrasDaIA(companyId)
    if (tool.name === 'apresentar_evento_personalizado') {
      const comApresentacao = regras.filter((r) => r.funnel === 'eventos' && r.flowMode === 'apresentar')
      const regra = comApresentacao.find((r) => r.key === categoria) ?? comApresentacao[0]
      if (regra?.introMessage.trim()) {
        const fotos = regra.introImages.length
        return {
          texto: `A apresentação foi enviada ao cliente${fotos ? ` com ${fotos === 1 ? '1 foto' : `${fotos} fotos`}` : ''}: "${regra.introMessage.trim()}". Não repita a apresentação. ${proximoPassoDaColeta(regra)}`,
          encerra: false,
        }
      }
    }
    const funil = tool.name === 'transferir_para_humano' ? 'atendimento' : tool.name === 'encaminhar_para_eventos' ? 'eventos' : null
    if (funil) {
      const doFunil = regras.filter((r) => r.funnel === funil)
      const padrao = funil === 'atendimento' ? REGRA_ATENDIMENTO_PADRAO : REGRA_EVENTO_PADRAO
      const regra = doFunil.find((r) => r.key === categoria) ?? doFunil.find((r) => r.key === padrao) ?? doFunil[0]
      if (regra) {
        const resumo = typeof args.resumo === 'string' ? args.resumo : typeof args.motivo === 'string' ? args.motivo : null
        const nome = primeiroNomeDoCliente(cliente?.nome)
        return {
          texto: `${respostaParaIA(regra, { nome, resumo, restaurante: dadosEmpresa?.tradeName || dadosEmpresa?.name || null }, tipo)}`,
          encerra: regra.pauseAi,
        }
      }
    }
  } catch (err) {
    console.error('[playground] falha ao simular com as regras:', (err as Error)?.message)
  }
  return { texto: textoSimulado(tool), encerra: tool.name === 'transferir_para_humano' }
}

export interface ClienteDoTeste {
  nome?: string | null
  telefone?: string | null
}

export class ErroPlayground extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'ErroPlayground'
  }
}

export interface FerramentaUsada {
  name: string
  label?: string
  args: Record<string, unknown>
  ok: boolean
  result: string
  simulated: boolean
  /** Tempo da ferramenta (ms). */
  ms: number
  /** Falha em palavras simples (null quando deu certo). */
  explicacao: FalhaFerramentaExplicada | null
  /** Texto tecnico da falha: so pro super-admin. */
  erro?: string | null
}

export interface ResultadoPlayground {
  reply: string
  /** A resposta em balões, exatamente como sai no WhatsApp (quebrarResposta). */
  partes: string[]
  /** A IA ficou quieta de propósito (cliente só mandou emoji depois da despedida): nada sairia no WhatsApp. */
  silencio?: boolean
  /** A conversa foi para a equipe (transferiu ou encaminhou com pausa): a IA para de responder. */
  encerrou?: boolean
  tools: FerramentaUsada[]
  model: string
  ms: number
  /** Tokens da resposta (todas as voltas do modelo) e custo estimado em US$. */
  uso: { entrada: number; saida: number }
  custoUsd: number
  /** O modelo recusou este nivel de raciocinio: a resposta saiu sem raciocinio. */
  raciocinioRecusado?: string
  /** A resposta foi revisada antes de sair (./revisao): o que foi refeito. */
  revisao?: string
}

/**
 * Respostas de mentira para o que o teste NAO executa. A IA le isto como se
 * fosse real: por isso nunca aparece "simulação" aqui (o modelo diria ao
 * cliente que nada foi feito). Quem marca "não executada" e o relatorio
 * (simulada: true), nao o texto.
 */
export function textoSimulado(tool: Pick<ResolvedTool, 'name' | 'label'>): string {
  switch (tool.name) {
    case 'transferir_para_humano':
      return 'Conversa transferida para a equipe. Avise o cliente, com educação, que um atendente vai continuar o atendimento em breve. Não responda mais nada depois disso.'
    case 'encaminhar_para_eventos':
      return 'Pedido de evento registrado. Avise o cliente que a equipe de eventos vai entrar em contato.'
    case 'registrar_reserva':
      return 'Reserva registrada. Avise o cliente que a reserva foi anotada.'
  }
  return `A ação "${tool.label}" foi concluída com sucesso. Confirme ao cliente.`
}

/** Codigo e link de mentira da reserva simulada (dominio de exemplo, nunca um real). */
const CODIGO_DE_TESTE = 'TESTE-4821'
const LINK_DE_TESTE = 'https://exemplo.com/reserva/TESTE-4821'

/** Primeiro argumento cujo nome casa com o padrao (os nomes variam por sistema). */
function argumento(args: Record<string, unknown>, padrao: RegExp): string | null {
  const chave = Object.keys(args).find((k) => padrao.test(k))
  const v = chave ? args[chave] : null
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null
}

/** "2026-11-29" -> "29/11"; outro formato fica como veio. */
function dataCurta(v: string | null): string | null {
  const m = v?.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[3]}/${m[2]}` : v
}

/**
 * Sucesso de mentira de criar, alterar ou cancelar reserva, no formato do
 * sistema de reservas (MCP do Reserve Maya: case, instruction e o texto pronto
 * para o cliente), com os dados que a IA mandou. null = nao e de reserva.
 */
function reservaSimulada(tool: Pick<ResolvedTool, 'name' | 'source'> & { mcp?: { toolName: string } | null }, args: Record<string, unknown>): string | null {
  const papel = papelDe({ name: tool.name, source: tool.source, mcp: tool.mcp ? { toolName: tool.mcp.toolName } : undefined })
  if (papel !== 'criar' && papel !== 'alterar' && papel !== 'cancelar') return null
  const nome = argumento(args, /name|nome/i)
  const pessoas = argumento(args, /people|party|guests|pessoas/i)
  const data = dataCurta(argumento(args, /date|data/i))
  const hora = argumento(args, /time|hora/i)
  const quando = data && hora ? `${data} às ${hora}` : data ?? hora
  const resumo = [nome, pessoas && `${pessoas} pessoas`, quando].filter(Boolean).join(', ')
  const dados = resumo ? ` ${resumo}.` : ''
  if (papel === 'cancelar') {
    return JSON.stringify({
      success: true,
      case: 'reservation_cancelled',
      confirmation_text: `Reserva cancelada.${dados} Código: ${CODIGO_DE_TESTE}.`,
      instruction: 'O cancelamento está confirmado. Envie ao cliente o confirmation_text exatamente como está.',
    })
  }
  const criou = papel === 'criar'
  return JSON.stringify({
    success: true,
    case: criou ? 'reservation_created' : 'reservation_updated',
    reservation_code: CODIGO_DE_TESTE,
    confirmation_text: `Reserva ${criou ? 'confirmada' : 'alterada'}!${dados} Código: ${CODIGO_DE_TESTE}. Para alterar ou cancelar: ${LINK_DE_TESTE}`,
    instruction: `A reserva está ${criou ? 'confirmada' : 'alterada'}. Envie ao cliente o confirmation_text exatamente como está. Não chame ${tool.name} de novo para esta reserva.`,
  })
}

/**
 * Nome com cara de consulta (so le): o MESMO criterio do mcp-sync, mais os
 * nomes em portugues do catalogo. Na simulacao sem acoes, so roda de verdade o
 * que e marcado como leitura E tem nome de leitura: uma ferramenta de escrita
 * marcada errado nunca executa por engano.
 */
const NOME_DE_CONSULTA =
  /^(get|list|read|search|find|fetch|check|lookup|query|ask|show|view|describe|consultar|listar|buscar|ver|verificar|obter|pesquisar)/i

/** A ferramenta so consulta (pode rodar de verdade na simulacao sem acoes)? */
export function ehConsulta(tool: Pick<ResolvedTool, 'name' | 'isWrite' | 'source'> & { mcp?: { toolName?: string } | null }): boolean {
  if (tool.isWrite) return false
  const nome = tool.mcp?.toolName || tool.name
  return tool.source === 'native' || NOME_DE_CONSULTA.test(nome)
}

/** Resposta de uma acao que a simulacao NAO executou: igual a de sucesso real (o modelo segue a conversa). */
function textoAcaoSimulada(
  tool: Pick<ResolvedTool, 'name' | 'label' | 'source'> & { mcp?: { toolName: string } | null },
  args: Record<string, unknown>
): string {
  return reservaSimulada(tool, args) ?? textoSimulado(tool)
}

/** Resultado pro modelo + o erro tecnico (pra explicar na tela). */
interface Execucao {
  r: ResultadoFerramenta
  erro: string | null
  httpStatus: number | null
  sistema: string | null
  label: string
}

async function executarNoPlayground(
  c: ChamadaTool,
  ctx: {
    companyId: string
    tools: ResolvedTool[]
    inboxId: string | null
    knowledge: string | null
    /** Como a IA usa as respostas do FAQ (o mesmo do atendimento real). */
    faqResposta?: 'exata' | 'adaptar'
    cliente: ClienteDoTeste | null
    /**
     * false = simulacao sem acoes (MCP simular_conversa): consultas rodam de
     * verdade; reservar, alterar, cancelar e qualquer outra acao NAO executam.
     * true (padrao, tela "Testar a IA") = acoes do sistema externo rodam.
     */
    acoesReais?: boolean
  }
): Promise<Execucao> {
  const tool = ctx.tools.find((t) => t.name === c.nome)
  if (!tool) {
    return {
      r: {
        ok: false,
        texto: `A ferramenta "${c.nome}" não está disponível. Siga sem ela ou ofereça transferir para um atendente.`,
      },
      erro: 'ferramenta inexistente ou desligada',
      httpStatus: null,
      sistema: null,
      label: c.nome,
    }
  }
  const base = { sistema: tool.integration?.name ?? null, label: tool.label }

  // Mesma validacao do executor real: o ensaio tem que errar onde o real erraria.
  // Ferramenta MCP tem schema do servidor: quem valida e o executor.
  const validacao = tool.mcp
    ? ({ ok: true, args: {} } as const)
    : validateArgs(tool.parameters, argsComoObjeto(c.argsBrutos))
  if (!validacao.ok) {
    return {
      r: {
        ok: false,
        texto: `Não executei "${tool.label}": ${validacao.problems.join('; ')}. Pergunte ao cliente o que falta (ou corrija o formato) e tente de novo.`,
      },
      erro: `argumentos invalidos: ${validacao.problems.join('; ')}`,
      httpStatus: null,
      ...base,
    }
  }

  // So existe numa conversa de verdade (transferir, encaminhar, anotar no CRM).
  if (SO_EM_CONVERSA.has(tool.name)) {
    const sim = await simularEncaminhamento(ctx.companyId, tool, validacao.args, ctx.cliente)
    return {
      r: { ok: true, texto: sim.texto, simulada: true, encerra: sim.encerra },
      erro: null,
      httpStatus: null,
      ...base,
    }
  }

  // Simulacao sem acoes: o que nao e consulta nao executa (mostra o que seria feito).
  if (ctx.acoesReais === false && !ehConsulta(tool)) {
    return {
      // Igual ao real: reserva confirmada ganha a programacao do dia (Agenda da casa).
      r: {
        ok: true,
        texto: (await comProgramacaoDoDia(ctx.companyId, tool, validacao.args, { ok: true, result: textoAcaoSimulada(tool, validacao.args) })).result,
        simulada: true,
      },
      erro: null,
      httpStatus: null,
      ...base,
    }
  }

  // Nativa (base de conhecimento, eventos, inscricao): o executor em modo teste
  // so devolve um aviso, entao roda a ferramenta direto com o contexto de teste.
  if (tool.source === 'native' && tool.native) {
    const testCtx = await buildTestContext(ctx.companyId, {}, ctx.inboxId, ctx.cliente)
    const r = await tool.native.run(
      { ...testCtx, knowledge: ctx.knowledge ?? testCtx.knowledge, faqResposta: ctx.faqResposta },
      validacao.args
    )
    return { r: { ok: r.ok, texto: r.result }, erro: r.ok ? null : r.error ?? null, httpStatus: null, ...base }
  }

  // Integracao (Reserve Maya...): roda de verdade no sistema externo, inclusive
  // reservar/cancelar. As acoes no CRM depois (anotar reserva) ficam de fora:
  // nao ha conversa.
  const r = await executeTool({
    companyId: ctx.companyId,
    conversationId: null,
    name: tool.name,
    rawArgs: c.argsBrutos,
    test: { tool, inboxId: ctx.inboxId, cliente: ctx.cliente },
  })
  return {
    r: { ok: r.ok, texto: r.result },
    erro: r.ok ? null : r.error ?? null,
    httpStatus: r.httpStatus ?? null,
    ...base,
  }
}

// ─── Agente e WhatsApp do teste ─────────────────────────────────────────────

const SELECT_AGENTE = {
  id: true,
  companyId: true,
  name: true,
  engine: true,
  isActive: true,
  prompts: true,
  behaviorSettings: true,
  apiKeys: true,
  knowledge: true,
} as const

async function carregarAgente(companyId: string, agentId: string) {
  // IDOR: o agente precisa ser desta empresa.
  const agente = await prisma.aiAgent.findFirst({ where: { id: agentId, companyId }, select: SELECT_AGENTE })
  if (!agente) throw new ErroPlayground('Este WhatsApp ainda não tem agente de IA. Abra a aba "Agente de IA" e salve as instruções.', 404)
  return agente
}

/**
 * WhatsApp usado no teste (ID do restaurante das ferramentas): o pedido pela
 * tela (validado no restaurante) ou o primeiro do agente com ID de restaurante.
 */
async function escolherInbox(companyId: string, agentId: string, inboxId: string | null | undefined) {
  if (inboxId) {
    const inbox = await prisma.inbox.findFirst({
      where: { id: inboxId, companyId },
      select: { id: true, channelConfig: true },
    })
    if (!inbox) throw new ErroPlayground('WhatsApp não encontrado.', 404)
    return inbox
  }
  const doAgente = await prisma.inbox.findMany({
    where: { companyId, aiAgentId: agentId, isActive: true },
    select: { id: true, channelConfig: true },
    orderBy: { createdAt: 'asc' },
  })
  return doAgente.find((i) => !!idDoRestaurante(i.channelConfig)) ?? doAgente[0] ?? null
}

function idDoRestaurante(channelConfig: unknown): string | null {
  const id = comoRecord(channelConfig).restaurantId
  return typeof id === 'string' && id.trim() ? id.trim() : null
}

// ─── Pronto pra testar? ─────────────────────────────────────────────────────

export interface ProntidaoPlayground {
  pronto: boolean
  /** O que impede o teste (null = pode testar). */
  bloqueio: { titulo: string; oQueFazer: string } | null
  /** Avisos que nao impedem (ex: falta o ID do restaurante pras reservas). */
  avisos: string[]
  modelo: string
  /** simulada = so numa conversa real; altera = muda dado (reserva, inscricao...). */
  ferramentas: { nome: string; label: string; simulada: boolean; altera: boolean }[]
  /** Motor que atende os clientes deste WhatsApp hoje ('n8n' | 'maestro'). */
  motor: string
  /** Prompt completo que a IA recebe (so pro super-admin conferir). */
  prompt?: string
}

/**
 * Config do teste: a salva, ou com o modelo escolhido para o teste (Hermes).
 * Modelo escolhido que nao pode rodar (sem chave, desligado) e erro, nao troca
 * em silencio: o teste seria de outro modelo.
 */
export function configDoTeste(
  agente: { prompts: unknown; behaviorSettings: unknown; apiKeys?: unknown },
  modelo?: string | null,
  raciocinio?: NivelRaciocinio | null
): ConfigMaestro {
  if (!modelo) return lerConfigMaestro(agente)
  const motivo = motivoModeloForaDoMaestro(modelo, { apiKeys: agente.apiKeys, escolhaDireta: true })
  if (motivo) throw new ErroPlayground(`O modelo ${getModelLabel(modelo)} ${motivo} (Agente de IA > Provedores).`, 422)
  return lerConfigMaestro(agente, { modelo, raciocinio: raciocinio ?? undefined })
}

export async function prontidaoPlayground(p: {
  companyId: string
  agentId: string
  inboxId?: string | null
  superAdmin?: boolean
  /** Modelo so para este teste (Hermes); ausente = o salvo no agente. */
  modelo?: string | null
}): Promise<ProntidaoPlayground> {
  const agente = await carregarAgente(p.companyId, p.agentId)
  const config = configDoTeste(agente, p.modelo)
  const [chave, inbox, tools, empresa, tipo] = await Promise.all([
    resolverChave(agente, p.companyId, config.fornecedor),
    escolherInbox(p.companyId, agente.id, p.inboxId),
    listCompanyTools(p.companyId, { agentId: agente.id }),
    p.superAdmin
      ? prisma.company.findFirst({ where: { id: p.companyId }, select: { name: true, tradeName: true } })
      : Promise.resolve(null),
    tipoDaEmpresa(p.companyId),
  ])

  const avisos: string[] = []
  if (!agente.isActive) {
    avisos.push('A IA está desligada para os clientes deste WhatsApp. O teste funciona mesmo assim; para ela atender, ligue "IA atendendo" na aba "Agente de IA".')
  }
  // Modelo salvo que o Maestro nao usa (desligado, sem a chave do fornecedor,
  // escolha antiga): diz qual roda no lugar, em vez de trocar em silencio.
  const b = comoRecord(agente.behaviorSettings)
  const escolhido = String(b.preferred_model ?? '').trim()
  const foraDoMaestro =
    !p.modelo && escolhido
      ? motivoModeloForaDoMaestro(escolhido, { apiKeys: agente.apiKeys, fornecedorSalvo: b.model_provider })
      : null
  if (foraDoMaestro) {
    avisos.push(`O modelo escolhido (${getModelLabel(escolhido)}) ${foraDoMaestro}: a IA usa o ${getModelLabel(config.modelo)} no lugar.`)
  }
  const emUso = getModelByValue(config.modelo)
  if (situacaoDoModelo(emUso) === 'sai' && emUso?.desligaEm) {
    avisos.push(
      `O ${emUso.label} será desligado pela ${FORNECEDORES[emUso.provider].label} em ${dataDoModeloBR(emUso.desligaEm)}: troque o modelo antes disso, em "Provedores".`
    )
  }
  const caminhos = new Set<string>()
  for (const t of tools) {
    if (t.source !== 'integration' || !t.http) continue
    collectPaths(t.http.path, caminhos)
    collectPaths(t.http.bodyTemplate, caminhos)
  }
  if (caminhos.has('inbox.restaurant_id') && !idDoRestaurante(inbox?.channelConfig)) {
    avisos.push(
      'Este WhatsApp está sem o ID do restaurante: no teste, a IA não vai conseguir consultar horários. Preencha em "Agente de IA" > "Ferramentas".'
    )
  }

  return {
    pronto: !!chave,
    bloqueio: chave
      ? null
      : {
          titulo: 'A IA ainda não tem acesso liberado',
          oQueFazer: `Falta a chave da ${FORNECEDORES[config.fornecedor].label}. Cadastre em "Agente de IA" > "Provedores" ou peça ao suporte para liberar.`,
        },
    avisos,
    modelo: config.modelo,
    ferramentas: tools.map((t) => ({ nome: t.name, label: t.label, simulada: SO_EM_CONVERSA.has(t.name), altera: t.isWrite })),
    motor: agente.engine,
    ...(p.superAdmin
      ? {
          prompt: montarSystemPrompt({
            config,
            empresaNome: empresa?.tradeName || empresa?.name || '',
            clienteNome: 'Cliente Teste',
            codigoConversa: null,
            capacidades: buildCapabilitiesPrompt(tools, { tipo }),
            primeiraResposta: true,
            tipo,
          }),
        }
      : {}),
  }
}

// ─── Uma rodada do teste ────────────────────────────────────────────────────

export async function simularTurno(p: {
  companyId: string
  agentId: string
  inboxId?: string | null
  messages: { role: 'user' | 'assistant'; content: string }[]
  superAdmin?: boolean
  cliente?: ClienteDoTeste | null
  /** false = consultas reais, acoes simuladas (MCP simular_conversa). Padrao: true. */
  acoesReais?: boolean
  /** Modelo so para este teste (Hermes); ausente = o salvo no agente. */
  modelo?: string | null
  raciocinio?: NivelRaciocinio | null
}): Promise<ResultadoPlayground> {
  const inicio = Date.now()
  const agente = await carregarAgente(p.companyId, p.agentId)

  const historico: MensagemChat[] = historicoSimulado(p.messages)
  if (historico.length === 0 || historico[historico.length - 1].role !== 'user') {
    throw new ErroPlayground('A conversa de teste precisa terminar com uma mensagem do cliente.', 400)
  }

  const config = configDoTeste(agente, p.modelo, p.raciocinio)
  const apiKey = await resolverChave(agente, p.companyId, config.fornecedor)
  if (!apiKey) {
    throw new ErroPlayground(
      `A IA ainda não tem acesso liberado: falta a chave da ${FORNECEDORES[config.fornecedor].label}. Cadastre em "Agente de IA" > "Provedores" ou peça ao suporte.`,
      422
    )
  }

  const [empresa, inbox, tools] = await Promise.all([
    prisma.company.findFirst({ where: { id: p.companyId }, select: { name: true, tradeName: true, settings: true } }),
    escolherInbox(p.companyId, agente.id, p.inboxId),
    listCompanyTools(p.companyId, { agentId: agente.id }),
  ])
  const inboxId = inbox?.id ?? null
  const tipo = tipoNegocio(empresa?.settings)

  const system = montarSystemPrompt({
    config,
    empresaNome: empresa?.tradeName || empresa?.name || '',
    // Sem nome (ou o marcador "Cliente Teste" da tela): a IA trata como cliente
    // sem nome, igual a um WhatsApp sem nome no perfil (ver nomeCliente.ts).
    clienteNome: p.cliente?.nome?.trim() || null,
    codigoConversa: null,
    capacidades: buildCapabilitiesPrompt(tools, { tipo }),
    // Mesma regra do atendimento real: a saudação só na primeira resposta.
    primeiraResposta: !historico.some((m) => m.role === 'assistant'),
    tipo,
  })

  // Uma entrada por chamada, na ordem em que o modelo pede (o llm executa uma
  // de cada vez e registra na mesma ordem): e assim que a explicacao casa.
  const execucoes: (Execucao | null)[] = []
  const conversarNoTeste = (notaExtra?: string) => conversar({
    apiKey,
    modelo: config.modelo,
    fornecedor: config.fornecedor,
    formato: config.formato,
    temperatura: config.temperatura,
    raciocinio: config.raciocinio,
    system: notaExtra ? `${system}\n\n${notaExtra}` : system,
    historico,
    tools: toFunctions(tools),
    executar: async (c) => {
      let e: Execucao | null = null
      try {
        e = await executarNoPlayground(c, {
          companyId: p.companyId,
          tools,
          inboxId,
          knowledge: agente.knowledge,
          faqResposta: modoRespostaFaq(agente.behaviorSettings, tipo),
          cliente: p.cliente ?? null,
          acoesReais: p.acoesReais !== false,
        })
        return e.r
      } finally {
        execucoes.push(e)
      }
    },
  })
  // Mesma revisao do atendimento real (./revisao): o teste mostra o que seria refeito.
  const revisao = await revisarResposta({
    conversa: await conversarNoTeste(),
    contexto: {
      comercial: tipo === 'comercial',
      jaEncaminhada: false,
      textoDoCliente: historico[historico.length - 1]?.content ?? '',
      proibidas: config.personalidade?.proibidas,
    },
    refazer: (nota) => conversarNoTeste(nota),
  })
  const conversa = revisao.conversa

  const rotulos = new Map(tools.map((t) => [t.name, t.label]))
  // Mesma leitura do atendimento real (./silencio): só emoji depois da despedida = quieta.
  const lida = lerSilencio(conversa.texto, historico[historico.length - 1].content)
  const silencio = lida.silencio && !conversa.encerrou
  // Sem as linhas "---" (como no WhatsApp): o historico do teste tambem fica limpo.
  const comCodigos = silencio
    ? ''
    : aplicarEmojis(semLinhasDeMarcador(lida.texto).trim(), config.personalidade) || (conversa.encerrou ? config.mensagemErro : '')
  // Resposta oficial do FAQ: igual ao atendimento real (o historico do teste
  // guarda o texto que o cliente leria, nao o codigo).
  const oficiais = respostasOficiais(conversa.chamadas)
  const reply = expandirRespostas(comCodigos, oficiais).texto
  if (!reply && !silencio) throw new ErroPlayground('A IA não gerou resposta. Tente escrever a mensagem de outro jeito.', 502)

  const partes = silencio ? [] : expandirPartes(quebrarResposta(comCodigos, config.personalidade?.mensagens), oficiais)
  return {
    reply,
    partes: silencio ? [] : partes.length ? partes : [reply],
    ...(silencio ? { silencio: true } : {}),
    ...(conversa.encerrou ? { encerrou: true } : {}),
    tools: conversa.chamadas.map((c, i) => {
      const e = execucoes[i] ?? null
      const label = rotulos.get(c.nome) ?? e?.label
      const erro = c.ok ? null : e?.erro ?? 'erro desconhecido'
      return {
        name: c.nome,
        label,
        args: c.args,
        ok: c.ok,
        result: c.resultado,
        simulated: c.simulada,
        ms: c.ms,
        explicacao: c.ok
          ? null
          : explicarFalhaFerramenta({ error: erro, httpStatus: e?.httpStatus, sistema: e?.sistema, ferramenta: label }),
        ...(p.superAdmin ? { erro } : {}),
      }
    }),
    model: config.modelo,
    ms: Date.now() - inicio,
    uso: conversa.uso,
    custoUsd: calculateCost(config.modelo, conversa.uso.entrada, conversa.uso.saida).totalCost,
    ...(conversa.raciocinioRecusado ? { raciocinioRecusado: conversa.raciocinioRecusado } : {}),
    ...(revisao.motivo ? { revisao: revisao.motivo } : {}),
  }
}

// ─── Conversa simulada inteira (MCP simular_conversa) ──────────────────────

/** Teto de mensagens do cliente numa simulacao: cada uma e uma chamada ao modelo. */
export const MAX_MENSAGENS_SIMULACAO = 12
/** Teto de repeticoes da mesma conversa (rodam em paralelo). */
export const MAX_REPETICOES_SIMULACAO = 5

export interface TurnoSimulado {
  cliente: string
  /** Balões da IA, como sairiam no WhatsApp (vazio quando ficou quieta ou nao respondeu). */
  partes: string[]
  silencio: boolean
  ferramentas: FerramentaUsada[]
  ms: number
  /** Por que a IA nao respondeu esta mensagem (ja tinha passado para a equipe, erro). */
  semResposta?: string
  /** Tokens desta resposta e custo estimado em US$ (0 quando nao chamou o modelo). */
  uso: { entrada: number; saida: number }
  custoUsd: number
  /** A resposta foi revisada antes de sair (./revisao). */
  revisao?: string
}

export interface ResultadoSimulacao {
  modelo: string
  avisos: string[]
  /** Primeiro nome que o sistema tirou do nome enviado (o que vai no {nome}); null = sem nome. */
  primeiroNome: string | null
  turnos: TurnoSimulado[]
  /** Em que mensagem a conversa foi para a equipe (1, 2...), se foi. */
  foiParaEquipeNa: number | null
  /** Soma da conversa: tokens e custo estimado em US$. */
  uso: { entrada: number; saida: number }
  custoUsd: number
}

/**
 * Roda uma conversa inteira no motor do Maestro, mensagem a mensagem, como
 * no atendimento real (mesmo prompt, modelo, base, roteiro e regras), SEM
 * executar acoes: consultas (disponibilidade, informacoes da casa, base de
 * conhecimento) sao reais; reservar, alterar, cancelar, transferir e
 * encaminhar so mostram o que seria feito. Nada sai no WhatsApp e nada fica
 * no CRM; funciona com a IA desligada. Quando a conversa vai para a equipe,
 * as mensagens seguintes ficam sem resposta, como no WhatsApp.
 */
export async function simularConversa(p: {
  companyId: string
  agentId: string
  inboxId?: string | null
  cliente?: ClienteDoTeste | null
  mensagens: string[]
  /** Modelo so para esta simulacao (Hermes); ausente = o salvo no agente. */
  modelo?: string | null
  raciocinio?: NivelRaciocinio | null
}): Promise<ResultadoSimulacao> {
  const pronta = await prontidaoPlayground({ companyId: p.companyId, agentId: p.agentId, inboxId: p.inboxId, modelo: p.modelo })
  if (!pronta.pronto) {
    throw new ErroPlayground(`${pronta.bloqueio?.titulo ?? 'A IA não está pronta'}. ${pronta.bloqueio?.oQueFazer ?? ''}`.trim(), 422)
  }

  const historico: { role: 'user' | 'assistant'; content: string }[] = []
  const turnos: TurnoSimulado[] = []
  let foiParaEquipeNa: number | null = null
  let modelo = pronta.modelo
  // Raciocinio pedido que o modelo recusou (a resposta saiu sem): vira aviso da simulacao.
  let raciocinioRecusado: string | null = null

  for (const [i, mensagem] of p.mensagens.slice(0, MAX_MENSAGENS_SIMULACAO).entries()) {
    historico.push({ role: 'user', content: mensagem })
    if (foiParaEquipeNa !== null) {
      turnos.push({
        cliente: mensagem,
        partes: [],
        silencio: false,
        ferramentas: [],
        ms: 0,
        semResposta: 'a conversa já estava com a equipe: a IA não responde',
        uso: { entrada: 0, saida: 0 },
        custoUsd: 0,
      })
      continue
    }
    try {
      const r = await simularTurno({
        companyId: p.companyId,
        agentId: p.agentId,
        inboxId: p.inboxId,
        messages: historico,
        superAdmin: true,
        cliente: p.cliente ?? null,
        acoesReais: false,
        modelo: p.modelo,
        raciocinio: p.raciocinio,
      })
      modelo = r.model
      if (r.raciocinioRecusado) raciocinioRecusado = r.raciocinioRecusado
      turnos.push({
        cliente: mensagem,
        partes: r.partes,
        silencio: !!r.silencio,
        ferramentas: r.tools,
        ms: r.ms,
        uso: r.uso,
        custoUsd: r.custoUsd,
        ...(r.revisao ? { revisao: r.revisao } : {}),
      })
      if (!r.silencio && r.reply) historico.push({ role: 'assistant', content: r.reply })
      if (r.encerrou) foiParaEquipeNa = i + 1
    } catch (err) {
      // Uma mensagem que falhou nao derruba o resto: fica registrada e a conversa segue.
      // Erro do modelo vai com o codigo curto (status/tipo, sem dado sensivel): e o que o teste quer ver.
      const motivo =
        err instanceof ErroPlayground
          ? err.message
          : err instanceof ErroModelo
            ? `o modelo falhou (${err.message.replace(/^modelo: /, '')})`
            : 'erro interno ao simular'
      if (!(err instanceof ErroPlayground)) console.error('[simulacao] falha no turno:', (err as Error)?.message)
      turnos.push({
        cliente: mensagem,
        partes: [],
        silencio: false,
        ferramentas: [],
        ms: 0,
        semResposta: motivo,
        uso: { entrada: 0, saida: 0 },
        custoUsd: 0,
      })
    }
  }

  const uso = turnos.reduce((t, x) => ({ entrada: t.entrada + x.uso.entrada, saida: t.saida + x.uso.saida }), { entrada: 0, saida: 0 })
  const custoUsd = Number(turnos.reduce((t, x) => t + x.custoUsd, 0).toFixed(6))
  const avisos = raciocinioRecusado
    ? [
        ...pronta.avisos,
        `O modelo ${modelo} recusou o raciocínio "${raciocinioRecusado}": as respostas saíram sem raciocínio (no atendimento real é igual, sem chamar a equipe).`,
      ]
    : pronta.avisos
  return { modelo, avisos, primeiroNome: primeiroNomeDoCliente(p.cliente?.nome), turnos, foiParaEquipeNa, uso, custoUsd }
}

/**
 * A mesma conversa N vezes em paralelo (1 a 5): mostra se a IA responde
 * sempre igual ou varia. Cada repeticao e independente (gasta tokens N vezes).
 */
export async function simularConversaRepetida(
  p: Parameters<typeof simularConversa>[0] & { repeticoes?: number }
): Promise<ResultadoSimulacao[]> {
  const n = Math.min(MAX_REPETICOES_SIMULACAO, Math.max(1, Math.floor(p.repeticoes ?? 1)))
  return Promise.all(Array.from({ length: n }, () => simularConversa(p)))
}
