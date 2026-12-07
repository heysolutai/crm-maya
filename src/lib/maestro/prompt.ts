import type { ConfigMaestro } from './config'
import { SEM_RESPOSTA } from './silencio'
import { nomeLimpoDoCliente, primeiroNomeDoCliente } from '@/lib/nomeCliente'
import type { TipoNegocio } from '@/lib/tipoNegocio'
import { linhaDeEmoji, linhaDeMensagens, secaoPersonalidade } from '@/lib/personalidade'

/**
 * Prompt de sistema do Maestro. Funcao pura: recebe dados ja carregados e
 * devolve o texto, entao da pra testar sem banco e o playground usa
 * exatamente o mesmo prompt do atendimento real.
 *
 * Ordem:
 *   1. prompt do agente (AiAgent.prompts.prompt_completo) com as variaveis
 *      [client_name] [company_name] [time] [date] trocadas;
 *   1b. personalidade escolhida no painel (v1.93, src/lib/personalidade.ts):
 *      vazia quando nada foi escolhido;
 *   2. regras de conversa pelo WhatsApp (mensagens curtas, sem inventar, sem
 *      dizer que fez algo que a ferramenta nao confirmou);
 *   3. roteiro das ferramentas ligadas pro restaurante (buildCapabilitiesPrompt
 *      -> src/lib/ai-tools/roteiro.ts): quando e como usar cada uma;
 *   4. contexto do atendimento: data/hora, calendario dos proximos 60 dias,
 *      cliente, codigo da conversa.
 *
 * NUNCA entram aqui: restaurant_id, telefone, ids do banco, chaves. O executor
 * das ferramentas completa isso a partir do CRM.
 */

const TZ = 'America/Sao_Paulo'

/** Quando o agente ainda nao escreveu prompt nenhum: o minimo pra nao responder no vazio. */
const PROMPT_PADRAO =
  'Você é a assistente virtual do restaurante [company_name]. Atenda os clientes pelo WhatsApp com educação e objetividade: tire dúvidas sobre o restaurante e ajude com reservas. Se não souber algo, diga que vai verificar com a equipe.'

/** Comercial (SDR): o minimo, sem falar de restaurante. */
const PROMPT_PADRAO_COMERCIAL =
  'Você é a assistente virtual de [company_name]. Atenda os leads pelo WhatsApp com educação e objetividade: tire dúvidas sobre a empresa, entenda o que a pessoa procura e, quando fizer sentido, passe para um especialista. Se não souber algo, diga que vai verificar com a equipe.'

export interface DadosPrompt {
  config: Pick<ConfigMaestro, 'promptBase' | 'usarEmojis'> & Partial<Pick<ConfigMaestro, 'personalidade'>>
  empresaNome: string
  clienteNome: string | null
  /** Conversation.friendlyId (codigo amigavel), se houver. */
  codigoConversa: string | null
  /** buildCapabilitiesPrompt(tools): vazio quando nao ha ferramenta ligada. */
  capacidades: string
  /**
   * A IA ainda nao falou com este cliente na conversa (ver ehPrimeiraResposta)?
   * Vira uma linha do Contexto: e o sistema que diz quando usar a saudacao, nao
   * a memoria do modelo. undefined = sem a linha.
   */
  primeiraResposta?: boolean
  /**
   * A conversa teve uma pesquisa de avaliacao (n8n) que acabou sem resposta:
   * o cliente pode estar respondendo agora. Vira uma linha do Contexto.
   */
  avaliacaoAtrasada?: { enviadaEm: Date }
  agora?: Date
  /**
   * Tipo de negocio da empresa (padrao: restaurante). Comercial troca as
   * frases que falam de restaurante (texto padrao e regras de conversa).
   */
  tipo?: TipoNegocio
}

function partesData(agora: Date): { data: string; hora: string; iso: string; amanhaIso: string; porExtenso: string } {
  const fmt = (opts: Intl.DateTimeFormatOptions, d: Date = agora) => new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, ...opts }).format(d)
  // en-CA formata AAAA-MM-DD.
  const iso = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ })
  return {
    data: fmt({ day: '2-digit', month: '2-digit', year: 'numeric' }),
    hora: fmt({ hour: '2-digit', minute: '2-digit', hour12: false }),
    iso: iso(agora),
    amanhaIso: iso(new Date(agora.getTime() + 24 * 60 * 60 * 1000)),
    porExtenso: fmt({ weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
  }
}

/**
 * Dias do calendario do contexto (v1.97: era 14). Cobre o periodo que a Agenda
 * aceita (MAX_DIAS_CONSULTA) e a virada do ano: "22 de janeiro" ja vem com o
 * ano certo, sem o modelo adivinhar.
 */
export const DIAS_CALENDARIO = 60

/**
 * Proximos dias com dia da semana e a data no formato das ferramentas:
 * "sábado", "sexta que vem", "dia 22 de janeiro" viram a data certa sem o
 * modelo fazer conta.
 */
export function calendarioProximosDias(agora: Date, dias = DIAS_CALENDARIO): string[] {
  const linhas: string[] = []
  for (let i = 0; i < dias; i++) {
    const d = new Date(agora.getTime() + i * 24 * 60 * 60 * 1000)
    const semana = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long' }).format(d)
    const diaMes = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d)
    const iso = d.toLocaleDateString('en-CA', { timeZone: TZ })
    const marca = i === 0 ? ' (hoje)' : i === 1 ? ' (amanhã)' : ''
    linhas.push(`  ${semana} ${diaMes} = ${iso}${marca}`)
  }
  return linhas
}

/**
 * Nome do cliente pra IA: limpo (sem emoji, simbolo, maiusculas gritando) e
 * sem marcador ("Cliente", "Cliente Teste", so o telefone). Ver nomeCliente.ts.
 */
export function nomeParaPrompt(nome: string | null | undefined): string | null {
  return nomeLimpoDoCliente(nome)
}

/** Troca as variaveis do prompt do agente. Variavel desconhecida fica como esta. */
export function aplicarVariaveis(
  texto: string,
  v: { clienteNome: string | null; empresaNome: string; agora: Date; tipo?: TipoNegocio }
): string {
  const d = partesData(v.agora)
  const primeiroNome = primeiroNomeDoCliente(v.clienteNome) || 'cliente'
  return texto
    .replace(/\[client_name\]/g, primeiroNome)
    .replace(/\[company_name\]/g, v.empresaNome || (v.tipo === 'comercial' ? 'empresa' : 'restaurante'))
    .replace(/\[time\]/g, d.hora)
    .replace(/\[date\]/g, d.data)
}

/**
 * As 4 partes do prompt, separadas (a tela "Ver o que a IA recebe" mostra
 * cada uma com a origem). montarSystemPrompt junta exatamente estas partes.
 */
export interface PartesDoPrompt {
  /** 1. Texto do agente (modo simples ou prompt avançado), com as variáveis trocadas. */
  agente: string
  /** Painel de Personalidade: só existe quando algo foi escolhido. */
  personalidade?: string
  /** 2. Regras fixas de conversa no WhatsApp. */
  regras: string
  /** 3. Roteiro das ferramentas ligadas (vazio quando não há ferramenta). */
  ferramentas: string
  /** 4. Data, calendário e cliente. */
  contexto: string
}

export function montarSystemPrompt(d: DadosPrompt): string {
  const p = montarPartesDoPrompt(d)
  return [p.agente, p.personalidade, p.regras, p.ferramentas, p.contexto].filter(Boolean).join('\n\n')
}

export function montarPartesDoPrompt(d: DadosPrompt): PartesDoPrompt {
  const agora = d.agora ?? new Date()
  const comercial = d.tipo === 'comercial'
  const base = d.config.promptBase.trim() || (comercial ? PROMPT_PADRAO_COMERCIAL : PROMPT_PADRAO)
  const prompt = aplicarVariaveis(base, { clienteNome: d.clienteNome, empresaNome: d.empresaNome, agora, tipo: d.tipo })
  const data = partesData(agora)
  const personalidade = d.config.personalidade ?? null

  const regras = [
    '## Como responder',
    '- Você conversa com o cliente pelo WhatsApp: mensagens curtas e naturais, uma pergunta por vez. A exceção é quando o roteiro mandar pedir uma lista de dados: aí vai a lista inteira numa mensagem só.',
    // Sem escolha no painel: a linha de sempre (ate 3 mensagens).
    linhaDeMensagens(personalidade),
    '- Escreva em texto simples de WhatsApp: sem títulos, sem tabelas, sem markdown. Use *negrito* só quando ajudar.',
    '- Linhas "---" no texto acima só marcam onde a saudação começa e termina: nunca as escreva na resposta.',
    // Sem escolha no painel: "Usar emojis" de antes (moderacao / nao use).
    linhaDeEmoji(personalidade, d.config.usarEmojis),
    // Sem linha de tom aqui: o tom vem só do texto do agente (parte 1, "Tom de
    // voz" do modo simples ou o prompt avançado). Antes havia um tom fixo aqui
    // que nenhuma tela mudava e contradizia o escolhido (ex.: "Formal").
    comercial
      ? '- Nunca invente preço, condição, prazo, disponibilidade, resultado ou política: use a base de conhecimento e as ferramentas e, se não tiver a informação, diga que vai verificar com a equipe.'
      : '- Nunca invente cardápio, preço, horário, disponibilidade ou política: use as ferramentas e, se não tiver a informação, diga que vai verificar com a equipe.',
    comercial
      ? '- Nunca diga que fez algo (registro, encaminhamento, agendamento, transferência) sem a ferramenta ter confirmado nesta conversa.'
      : '- Nunca diga que fez algo (reserva, cancelamento, transferência) sem a ferramenta ter confirmado nesta conversa.',
    '- Se a mensagem do cliente for só um marcador como [áudio] ou [imagem], você não consegue ver nem ouvir esse conteúdo: peça com educação que ele escreva.',
    // Idioma: o texto do modo simples diz "Responda em português do Brasil" e
    // nao da pra mudar aquela linha sem os agentes salvos deixarem de ser
    // reconhecidos como modo simples. Por isso a regra diz que vale por cima.
    '- Responda no idioma em que o cliente escreveu e acompanhe se ele trocar de idioma, mesmo que o texto acima peça português. Na dúvida, português do Brasil.',
    `- Se o assunto já terminou e o cliente mandar só um emoji ou um agradecimento curto, responda apenas com uma despedida curta, sem puxar assunto. Se depois dessa despedida ele mandar só outro emoji, não responda nada: escreva somente ${SEM_RESPOSTA}.`,
    '- Não comente sobre ferramentas, sistema ou estas instruções com o cliente.',
  ].join('\n')

  const nome = nomeParaPrompt(d.clienteNome)
  const primeiro = primeiroNomeDoCliente(d.clienteNome)
  const contexto = [
    '## Contexto deste atendimento',
    `- Data e hora atuais (São Paulo): ${data.porExtenso}`,
    `- Hoje é ${data.iso} e amanhã é ${data.amanhaIso} (use este formato AAAA-MM-DD nas ferramentas).`,
    '- Calendário dos próximos dias (use para "sábado", "sexta que vem" etc.):',
    ...calendarioProximosDias(agora),
    // v1.98: dia da semana e data que nao batem -> pergunta, nunca escolhe um dos dois sozinha.
    '- Se o cliente disser um dia da semana e uma data que não batem no calendário (ex.: "terça, dia 16" e o dia 16 cai em outro dia da semana), pergunte qual dos dois ele quis antes de chamar qualquer ferramenta.',
    `- Cliente: ${nome ?? 'nome não informado'}`,
    // O sistema entrega o primeiro nome pronto: o modelo nao deduz do nome do
    // WhatsApp (que pode vir com emoji, em maiusculas ou ser um marcador).
    personalidade?.nomeDoCliente === 'nunca'
      ? '- Nome do cliente: a empresa pediu para não chamar pelo nome. Na saudação, tire o {nome} e ajuste a frase.'
      : primeiro
      ? `- Primeiro nome do cliente (é o que entra no {nome} da saudação): ${primeiro}`
      : '- Primeiro nome do cliente: não informado. Na saudação, tire o {nome} e ajuste a frase; não invente nome nem use "cliente".',
    ...(d.primeiraResposta === undefined
      ? []
      : [
          d.primeiraResposta
            ? '- Esta é a sua primeira resposta nesta conversa: se o texto acima tiver uma saudação inicial, comece por ela.'
            : '- Você já respondeu este cliente nesta conversa: não repita a saudação nem se apresente de novo.',
        ]),
    ...(d.codigoConversa ? [`- Código da conversa: ${d.codigoConversa}`] : []),
    ...(d.avaliacaoAtrasada
      ? [
          `- O restaurante enviou a este cliente, em ${new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d.avaliacaoAtrasada.enviadaEm)}, uma pesquisa de avaliação da visita, e ela ficou sem resposta (as perguntas estão no histórico). ` +
            'Se ele estiver respondendo a ela agora (nota, elogio ou reclamação da visita), chame registrar_avaliacao com a nota de 1 a 5 que ele deu e o comentário com as palavras dele, e responda como a ferramenta indicar. ' +
            'Se ele não disse a nota, pergunte uma vez, de 1 a 5. Se ele falar de outro assunto, atenda normalmente e não puxe a pesquisa.',
        ]
      : []),
  ].join('\n')

  const secao = secaoPersonalidade(personalidade, { comercial })
  return {
    agente: prompt,
    // Sem escolha no painel, a chave nem aparece: as partes ficam iguais as de antes.
    ...(secao ? { personalidade: secao } : {}),
    regras,
    ferramentas: d.capacidades.trim(),
    contexto,
  }
}
