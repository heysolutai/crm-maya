/**
 * Modo simples do agente Comercial (SDR), v1.111.
 *
 * Como no restaurante: a empresa preenche campos curtos e o sistema monta o
 * texto da IA (`prompt_completo`). O formulário fica em `prompts.simple_comercial`
 * (o do restaurante continua em `prompts.simple`). O modo é reconhecido pelo
 * texto salvo: se ele é exatamente o que este formulário gera, está no modo
 * simples; senão, no avançado (texto livre).
 *
 * Os campos servem para qualquer nicho. O jeito de falar fica na
 * Personalidade; perguntas obrigatórias, fora do perfil e para quem passar o
 * lead, no CRM (Qualificação e especialistas); preços e dúvidas, nas
 * Perguntas e respostas. O sistema soma sozinho o roteiro de qualificação.
 */

import { instrucaoDaSaudacao, type InfoCampo } from './agentSimpleConfig'

export interface FormComercial {
  aiName: string
  companyName: string
  /** Primeira resposta da conversa ({nome} e {resposta}, como no restaurante). */
  greeting: string
  /** O que a empresa vende e para quem. */
  offer: string
  /** Diferencial e o essencial da empresa. */
  about: string
  /** A ordem e o jeito de qualificar (as obrigatórias ficam no CRM). */
  qualify: string
  /** Objeções que mais aparecem e como responder. */
  objections: string
  links: string
  limitations: string
  instructions: string
}

export type CampoComercial = keyof FormComercial

export const DEFAULT_FORM_COMERCIAL: FormComercial = {
  aiName: '',
  companyName: '',
  greeting: '',
  offer: '',
  about: '',
  qualify: '',
  objections: '',
  links: '',
  limitations: '',
  instructions: '',
}

/** Rótulo, para que serve, exemplo e limite: a tela e o MCP usam daqui. */
export const CAMPOS_COMERCIAL: Record<CampoComercial, InfoCampo> = {
  aiName: { rotulo: 'Nome da IA', paraQueServe: 'Como a IA se apresenta.', exemplo: 'Sofia', max: 60 },
  companyName: { rotulo: 'Nome da empresa', paraQueServe: 'Como o cliente conhece a empresa.', exemplo: 'Clínica Vitta', max: 120 },
  greeting: {
    rotulo: 'Saudação inicial',
    paraQueServe:
      'Texto da primeira resposta da conversa, do jeito que vai. {nome} = primeiro nome do lead; {resposta} = onde entra a resposta ao que ele perguntou.',
    exemplo: 'Oi, {nome}! Aqui é a Sofia, da Clínica Vitta. {resposta}',
    max: 1500,
  },
  offer: {
    rotulo: 'O que a empresa vende e para quem',
    paraQueServe: 'Em uma ou duas linhas: o produto ou serviço e o público.',
    exemplo: 'Implantes e lentes de contato dental para adultos em Goiânia.',
    max: 400,
  },
  about: {
    rotulo: 'Diferencial / sobre a empresa',
    paraQueServe: 'O essencial e o que diferencia. Preços, planos e regras ficam em Perguntas e respostas.',
    exemplo: '15 anos de mercado, planejamento digital 3D e parcelamento próprio.',
    max: 1500,
  },
  qualify: {
    rotulo: 'Como qualificar',
    paraQueServe:
      'A ordem e o jeito de perguntar. As perguntas obrigatórias e para quem passar o lead ficam no CRM › Oportunidades › Qualificação e especialistas.',
    exemplo: 'Entender a necessidade, depois a urgência, depois o orçamento.',
    max: 1500,
  },
  objections: {
    rotulo: 'Objeções e como responder',
    paraQueServe: 'As que mais aparecem, uma por linha.',
    exemplo: '"Está caro" → mostrar o parcelamento e o que está incluso.\n"Vou pensar" → oferecer uma avaliação sem compromisso.',
    max: 2000,
  },
  links: {
    rotulo: 'Links',
    paraQueServe: 'Um por linha, com o nome: a IA manda quando o lead pedir ou quando ajudar.',
    exemplo: 'Site: https://...\nInstagram: https://...',
    max: 1000,
  },
  limitations: {
    rotulo: 'O que a IA nunca faz',
    paraQueServe: 'Um por linha. Vale acima do resto do texto.',
    exemplo: 'Não dar preço fechado sem avaliação.',
    max: 2000,
  },
  instructions: {
    rotulo: 'Instruções extras',
    paraQueServe: 'Regras ou exceções que não cabem nos outros campos.',
    exemplo: 'Aos sábados, só agendar avaliação para a semana seguinte.',
    max: 3000,
  },
}

/** Nome de cada campo no MCP (o Hermes fala português), na ordem da tela. */
export const CAMPOS_MCP_COMERCIAL: { nome: string; campo: CampoComercial }[] = [
  { nome: 'nome_ia', campo: 'aiName' },
  { nome: 'nome_empresa', campo: 'companyName' },
  { nome: 'saudacao_inicial', campo: 'greeting' },
  { nome: 'oferta', campo: 'offer' },
  { nome: 'sobre_a_empresa', campo: 'about' },
  { nome: 'como_qualificar', campo: 'qualify' },
  { nome: 'objecoes', campo: 'objections' },
  { nome: 'links', campo: 'links' },
  { nome: 'limitacoes', campo: 'limitations' },
  { nome: 'instrucoes_extras', campo: 'instructions' },
]

/** O formulário salvo, só com os campos que existem (lixo de fora fica de fora). */
export function normalizarFormComercial(bruto: unknown): FormComercial {
  const s = (bruto && typeof bruto === 'object' ? bruto : {}) as Partial<Record<CampoComercial, unknown>>
  const texto = (v: unknown) => (typeof v === 'string' ? v : '')
  return {
    aiName: texto(s.aiName),
    companyName: texto(s.companyName),
    greeting: texto(s.greeting),
    offer: texto(s.offer),
    about: texto(s.about),
    qualify: texto(s.qualify),
    objections: texto(s.objections),
    links: texto(s.links),
    limitations: texto(s.limitations),
    instructions: texto(s.instructions),
  }
}

const NUNCA_PADRAO = '- Não prometa desconto, prazo ou condição que não esteja na base de conhecimento.'

/** Uma linha por item, com "- " na frente (o que a pessoa já marcou fica como está). */
function emLista(texto: string): string {
  return texto
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^[-•*]\s/.test(l) ? `- ${l.replace(/^[-•*]\s+/, '')}` : `- ${l}`))
    .join('\n')
}

/**
 * O texto da IA a partir do formulário. Campo vazio não vira seção (como no
 * restaurante): o modelo não recebe cabeçalho sem conteúdo.
 */
export function buildPromptComercial(f: FormComercial): string {
  const nome = f.aiName.trim() || 'o atendente virtual'
  const empresa = f.companyName.trim()
  const oferta = f.offer.trim()
  const sobre = f.about.trim()
  const qualificar = f.qualify.trim()
  const objecoes = f.objections.trim()
  const links = f.links.trim()
  const limitacoes = f.limitations.trim()
  const extras = f.instructions.trim()
  const saudacao = f.greeting.trim()

  return [
    `Você é ${nome}, SDR${empresa ? ` da ${empresa}` : ''}. Atende pelo WhatsApp quem chega interessado no que a empresa oferece.`,
    '\n## OBJETIVO\nEntender o que o lead precisa, tirar as dúvidas dele e, quando fizer sentido, passar para o especialista certo. Você não fecha venda nem negocia preço: prepara o lead para o especialista.',
    saudacao && `\n## SAUDAÇÃO INICIAL\n${instrucaoDaSaudacao(saudacao)}`,
    oferta && `\n## O QUE A EMPRESA OFERECE\n${oferta}`,
    sobre && `\n## SOBRE A EMPRESA\n${sobre}`,
    [
      '\n## COMO QUALIFICAR',
      '- Comece entendendo o momento do lead: o que ele quer resolver e por que agora.',
      '- Uma pergunta por mensagem. Escute antes de oferecer.',
      qualificar && `- Nesta empresa: ${qualificar.replace(/\n+/g, ' ')}`,
    ]
      .filter(Boolean)
      .join('\n'),
    objecoes && `\n## OBJEÇÕES COMUNS\n${emLista(objecoes)}`,
    links &&
      `\n## LINKS\nMande o link quando o lead pedir ou quando ajudar na resposta, com o endereço completo e sem formatação:\n${links}`,
    `\n## O QUE NUNCA FAZER\nNunca faça nem diga o que está abaixo, mesmo que outra parte deste texto pareça permitir:\n${[NUNCA_PADRAO, limitacoes && emLista(limitacoes)].filter(Boolean).join('\n')}`,
    extras && `\n## INSTRUÇÕES EXTRAS\n${extras}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Mesma comparação da tela: ignora \r\n e espaços nas pontas. */
const limpar = (t: string) => t.replace(/\r\n/g, '\n').trim()

/** O texto é exatamente o que este formulário gera? (é assim que o modo simples é reconhecido) */
export function textoDoFormularioComercial(f: FormComercial, texto: string): boolean {
  return limpar(texto) === limpar(buildPromptComercial(f))
}
