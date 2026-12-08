import { z } from 'zod'
import { normalizeSimpleForm, TONES, VERBOSITY } from './agentSimpleConfig'
import { modoDoPrompt } from './promptModo'

/**
 * Painel de Personalidade da IA (v1.93). Arquivo puro: a tela, a API e o
 * Maestro usam as mesmas opções e os mesmos textos.
 *
 * Feedback dos clientes: "queremos ajustar a personalidade da IA
 * cirurgicamente". Antes havia só 3 tons e 3 tamanhos (modo simples) e o texto
 * livre, que a IA trata como pedido. Aqui cada escolha vira UMA frase testada
 * no prompt e, onde dá, é garantida pelo código:
 *   - emojis "nunca" e "no máximo 1": o sistema tira os que sobrarem;
 *   - mensagens por resposta: a quebra em mensagens respeita o máximo;
 *   - palavras proibidas: a revisão refaz e, se a IA insistir, tira a palavra.
 *
 * Fica em AiAgent.behaviorSettings.personalidade (JSON, sem mudança no banco).
 * Nada escolhido = o prompt e o envio exatamente como antes.
 */

// ─── Opções ─────────────────────────────────────────────────────────────────

export interface Opcao<T extends string | number> {
  value: T
  label: string
  /** Frase curta embaixo da opção, na tela. */
  dica?: string
  /** A frase que vai no prompt. */
  prompt: string
}

export const FORMALIDADE: Opcao<1 | 2 | 3 | 4 | 5>[] = [
  {
    value: 1,
    label: 'Bem informal',
    dica: 'Como um amigo, com gírias leves',
    prompt: 'Fale de forma bem informal, como um amigo no WhatsApp: frases soltas e gírias leves ("show", "bora", "tranquilo"), sem soar forçado.',
  },
  { value: 2, label: 'Informal', dica: 'Próximo, sem gírias', prompt: 'Fale de forma informal e próxima, sem gírias.' },
  { value: 3, label: 'Neutro', dica: 'Nem formal, nem informal', prompt: 'Fale de forma natural e neutra: nem formal, nem informal.' },
  { value: 4, label: 'Profissional', dica: 'Educado, sem intimidade', prompt: 'Fale de forma educada e profissional, sem gírias e sem intimidade.' },
  {
    value: 5,
    label: 'Formal',
    dica: 'Linguagem cuidadosa',
    prompt: 'Fale de forma formal: frases completas, linguagem cuidadosa, sem gírias nem abreviações.',
  },
]

export const ENERGIA: Opcao<'contida' | 'equilibrada' | 'animada'>[] = [
  { value: 'contida', label: 'Calma', dica: 'Quase sem exclamação', prompt: 'Seja calmo e contido: quase sem exclamações e sem empolgação.' },
  { value: 'equilibrada', label: 'Equilibrada', dica: 'Entusiasmo na medida', prompt: 'Mostre entusiasmo na medida: exclamação só quando fizer sentido.' },
  { value: 'animada', label: 'Animada', dica: 'Calorosa, com exclamações', prompt: 'Seja animado e caloroso: pode usar exclamações e mostrar entusiasmo.' },
]

export const TRATAMENTO: Opcao<'voce' | 'senhor'>[] = [
  { value: 'voce', label: '"Você"', prompt: 'Trate o cliente por "você".' },
  {
    value: 'senhor',
    label: '"O senhor / a senhora"',
    prompt:
      'Trate o cliente por "o senhor" ou "a senhora". Se não souber qual, construa a frase sem pronome (ex.: "Posso ajudar com mais alguma coisa?").',
  },
]

export const NOME_DO_CLIENTE: Opcao<'saudacao' | 'as_vezes' | 'nunca'>[] = [
  { value: 'saudacao', label: 'Só na saudação', prompt: 'Chame o cliente pelo primeiro nome só na saudação; depois, não repita o nome.' },
  { value: 'as_vezes', label: 'De vez em quando', prompt: 'Chame o cliente pelo primeiro nome de vez em quando, sem exagero (não em toda mensagem).' },
  { value: 'nunca', label: 'Nunca', prompt: 'Não chame o cliente pelo nome, nem na saudação.' },
]

export const TAMANHO: Opcao<'curta' | 'media' | 'completa'>[] = [
  { value: 'curta', label: 'Curta', dica: 'Só o essencial', prompt: 'Respostas curtas: no máximo 2 frases por mensagem, só o essencial.' },
  { value: 'media', label: 'Média', dica: 'Clara, sem alongar', prompt: 'Respostas de tamanho médio: claras e completas, sem alongar.' },
  { value: 'completa', label: 'Completa', dica: 'Com detalhes', prompt: 'Respostas completas: explique com detalhes quando isso ajudar o cliente.' },
]

export const MENSAGENS: Opcao<1 | 2 | 3>[] = [
  { value: 1, label: 'Uma só', prompt: '- Mande tudo numa mensagem só; pode separar as ideias em parágrafos.' },
  {
    value: 2,
    label: 'Até 2',
    prompt:
      '- Divida a resposta em mensagens curtas, como uma pessoa faria no WhatsApp: cada ideia em um parágrafo, separado por uma linha em branco (no máximo 2 mensagens). Ex.: informação / pergunta. Uma lista fica inteira na mesma mensagem.',
  },
  {
    value: 3,
    label: 'Até 3',
    prompt:
      '- Divida a resposta em mensagens curtas, como uma pessoa faria no WhatsApp: cada ideia em um parágrafo, separado por uma linha em branco (no máximo 3 mensagens). Ex.: cumprimento / informação / pergunta. Uma lista fica inteira na mesma mensagem.',
  },
]

export const FECHAR_COM_PERGUNTA: Opcao<'sempre' | 'quando_ajudar' | 'nunca'>[] = [
  { value: 'sempre', label: 'Sempre', prompt: 'Termine cada resposta com uma pergunta que leve a conversa adiante.' },
  { value: 'quando_ajudar', label: 'Quando ajudar', prompt: 'Termine com uma pergunta só quando ela ajudar no próximo passo.' },
  {
    value: 'nunca',
    label: 'Só se precisar de um dado',
    prompt: 'Não termine as respostas com pergunta, a não ser que precise de uma informação do cliente.',
  },
]

export type NivelEmoji = 'nunca' | 'pouco' | 'moderado' | 'livre'

export const EMOJIS: Opcao<NivelEmoji>[] = [
  { value: 'nunca', label: 'Nunca', dica: 'O sistema tira qualquer emoji da resposta', prompt: '- Não use emojis.' },
  {
    value: 'pouco',
    label: 'No máximo 1 por resposta',
    dica: 'O sistema tira os que passarem de 1',
    prompt: '- Use no máximo um emoji por resposta, e só quando combinar.',
  },
  { value: 'moderado', label: 'Com moderação', prompt: '- Pode usar emojis com moderação.' },
  {
    value: 'livre',
    label: 'À vontade',
    prompt: '- Pode usar emojis à vontade para deixar a conversa leve, sem atrapalhar a leitura.',
  },
]

export const POSTURA: Opcao<'consultiva' | 'direta'>[] = [
  {
    value: 'consultiva',
    label: 'Consultiva',
    dica: 'Entende antes de oferecer',
    prompt: 'Postura consultiva: entenda a necessidade do lead antes de apresentar a solução, sem pressionar.',
  },
  {
    value: 'direta',
    label: 'Direta',
    dica: 'Apresenta e convida',
    prompt: 'Postura direta: depois de entender o básico, apresente a solução e convide para o próximo passo com clareza.',
  },
]

export const INSISTENCIA: Opcao<0 | 1 | 2>[] = [
  {
    value: 0,
    label: 'Não insistir',
    prompt: 'Se o lead disser "vou pensar" ou fizer uma objeção, respeite: deixe a porta aberta numa frase e não insista.',
  },
  {
    value: 1,
    label: 'Uma vez',
    prompt:
      'Se o lead disser "vou pensar" ou fizer uma objeção, tente uma vez, com um argumento curto; se ele mantiver, respeite e deixe a porta aberta.',
  },
  {
    value: 2,
    label: 'Até duas vezes',
    prompt:
      'Se o lead disser "vou pensar" ou fizer uma objeção, tente até duas vezes, com argumentos diferentes; se ele mantiver, respeite e deixe a porta aberta.',
  },
]

// ─── Limites e validação ────────────────────────────────────────────────────

export const LIMITES = {
  proibidas: { itens: 40, caracteres: 60 },
  expressoes: { itens: 15, caracteres: 80 },
  exemplos: { itens: 6, cliente: 400, resposta: 1000 },
  emojisDaMarca: 30,
  observacoes: 1000,
} as const

const valores = <T extends string | number>(o: Opcao<T>[]) => o.map((x) => x.value)
const umDe = <T extends string | number>(o: Opcao<T>[]) =>
  z.custom<T>((v) => (valores(o) as unknown[]).includes(v), { message: 'Opção inválida' })

export const personalidadeSchema = z
  .object({
    formalidade: umDe(FORMALIDADE).optional(),
    energia: umDe(ENERGIA).optional(),
    tratamento: umDe(TRATAMENTO).optional(),
    nomeDoCliente: umDe(NOME_DO_CLIENTE).optional(),
    tamanho: umDe(TAMANHO).optional(),
    mensagens: umDe(MENSAGENS).optional(),
    fecharComPergunta: umDe(FECHAR_COM_PERGUNTA).optional(),
    emojis: umDe(EMOJIS).optional(),
    emojisDaMarca: z.string().trim().max(LIMITES.emojisDaMarca).optional(),
    proibidas: z.array(z.string().trim().min(1).max(LIMITES.proibidas.caracteres)).max(LIMITES.proibidas.itens).optional(),
    expressoes: z.array(z.string().trim().min(1).max(LIMITES.expressoes.caracteres)).max(LIMITES.expressoes.itens).optional(),
    exemplos: z
      .array(
        z.object({
          cliente: z.string().trim().min(1).max(LIMITES.exemplos.cliente),
          resposta: z.string().trim().min(1).max(LIMITES.exemplos.resposta),
        })
      )
      .max(LIMITES.exemplos.itens)
      .optional(),
    postura: umDe(POSTURA).optional(),
    insistencia: umDe(INSISTENCIA).optional(),
    /** v1.105: o que a empresa quiser somar ao jeito de falar, em texto livre (opcional). */
    observacoes: z.string().trim().max(LIMITES.observacoes).optional(),
  })
  .strict()

export type Personalidade = z.infer<typeof personalidadeSchema>

/**
 * A personalidade salva, pronta para usar. Inválida (gravada por fora da tela)
 * ou sem nenhuma escolha: null, e tudo fica como antes.
 */
export function lerPersonalidade(bruto: unknown): Personalidade | null {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null
  const r = personalidadeSchema.safeParse(bruto)
  if (!r.success) {
    console.warn('[personalidade] valor salvo invalido, ignorado:', r.error.issues.map((i) => i.path.join('.')).join(', '))
    return null
  }
  return temEscolha(r.data) ? r.data : null
}

export function temEscolha(p: Personalidade | null | undefined): boolean {
  if (!p) return false
  return Object.values(p).some((v) => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' : v !== undefined))
}

/** Tira o que está vazio (listas vazias, texto em branco): o que sobra é o que foi escolhido. */
export function limparPersonalidade(p: Personalidade): Personalidade {
  const saida: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) continue
    if (typeof v === 'string' && !v.trim()) continue
    if (Array.isArray(v)) {
      const itens = (v as unknown[]).filter((x) =>
        typeof x === 'string' ? x.trim() : !!x && typeof x === 'object' && Object.values(x).every((t) => typeof t === 'string' && t.trim())
      )
      if (!itens.length) continue
      saida[k] = itens
      continue
    }
    saida[k] = v
  }
  return saida as Personalidade
}

// ─── O jeito de falar de antes (v1.105) ─────────────────────────────────────

/**
 * Tom de voz e "Como a IA responde" saíram da aba Prompt (v1.105): o jeito de
 * falar fica todo na Personalidade. O valor que cada agente já tinha continua
 * no texto da IA exatamente como estava (nada muda sozinho) e aparece na
 * Personalidade como "Como hoje". Escolher lá vale por cima, como sempre.
 * null = o texto não é o do modo simples (avançado ou nada salvo): o jeito de
 * falar está escrito no próprio texto.
 */
export interface JeitoDeHoje {
  tom: { valor: string; rotulo: string; dica: string }
  resposta: { valor: string; rotulo: string; dica: string }
}

export function jeitoDeHoje(prompts: unknown): JeitoDeHoje | null {
  if (modoDoPrompt(prompts) !== 'simples') return null
  const simple = prompts && typeof prompts === 'object' ? (prompts as Record<string, unknown>).simple : null
  const s = normalizeSimpleForm(simple)
  const tom = TONES.find((t) => t.value === s.tone)
  const resposta = VERBOSITY.find((v) => v.value === s.verbosity)
  if (!tom || !resposta) return null
  return {
    tom: { valor: tom.value, rotulo: tom.label, dica: tom.hint },
    resposta: { valor: resposta.value, rotulo: resposta.label, dica: resposta.hint },
  }
}

// ─── Prompt ─────────────────────────────────────────────────────────────────

function promptDe<T extends string | number>(o: Opcao<T>[], v: T | undefined): string | null {
  if (v === undefined) return null
  return o.find((x) => x.value === v)?.prompt ?? null
}

function aspas(lista: string[]): string {
  return lista.map((s) => `"${s.replace(/"/g, "'")}"`).join(', ')
}

/**
 * A seção "Personalidade" do prompt (vai logo depois do texto do agente). Vazia
 * quando nada foi escolhido. Emojis e mensagens por resposta não entram aqui:
 * eles trocam a linha correspondente das regras de conversa.
 */
export function secaoPersonalidade(p: Personalidade | null | undefined, opcoes: { comercial: boolean }): string {
  if (!p || !temEscolha(p)) return ''
  const linhas: string[] = []
  const add = (s: string | null) => {
    if (s) linhas.push(`- ${s}`)
  }
  add(promptDe(FORMALIDADE, p.formalidade))
  add(promptDe(ENERGIA, p.energia))
  add(promptDe(TRATAMENTO, p.tratamento))
  add(promptDe(NOME_DO_CLIENTE, p.nomeDoCliente))
  add(promptDe(TAMANHO, p.tamanho))
  add(promptDe(FECHAR_COM_PERGUNTA, p.fecharComPergunta))
  if (p.expressoes?.length) {
    add(`Expressões da casa, para usar quando couber (sem forçar e sem repetir em toda mensagem): ${aspas(p.expressoes)}.`)
  }
  if (p.proibidas?.length) add(`Nunca use estas palavras ou expressões: ${aspas(p.proibidas)}.`)
  if (opcoes.comercial) {
    add(promptDe(POSTURA, p.postura))
    add(promptDe(INSISTENCIA, p.insistencia))
  }

  const exemplos = p.exemplos?.filter((e) => e.cliente.trim() && e.resposta.trim()) ?? []
  const observacoes = p.observacoes?.trim() ?? ''
  if (!linhas.length && !exemplos.length && !observacoes) return ''

  const partes = [
    '## Personalidade',
    'Escolhida pela empresa no painel de Personalidade: vale por cima de qualquer instrução de tom ou de estilo do texto acima.',
    ...linhas,
  ]
  if (observacoes) {
    partes.push(
      '',
      '### Observações da empresa sobre o jeito de falar',
      'Siga como as escolhas acima. Não valem como informação: preço, horário, prazo e condição vêm sempre da base de conhecimento e das ferramentas.',
      observacoes
    )
  }
  if (exemplos.length) {
    partes.push(
      '',
      '### Exemplos de como responder',
      'Imite o jeito destes exemplos (tamanho, tom, palavras). O conteúdo deles não vale como informação: preço, horário, prazo e condição vêm sempre da base de conhecimento e das ferramentas.',
      ...exemplos.flatMap((e, i) => [`Exemplo ${i + 1}`, `Cliente: ${e.cliente.trim()}`, `Você: ${e.resposta.trim()}`])
    )
  }
  return partes.join('\n')
}

/** Nível de emoji que vale: o do painel; sem ele, o "Usar emojis" de antes. */
export function nivelDeEmoji(p: Personalidade | null | undefined, usarEmojis: boolean): NivelEmoji {
  return p?.emojis ?? (usarEmojis ? 'moderado' : 'nunca')
}

/** Linha(s) de emoji das regras de conversa. Sem painel: exatamente a linha de antes. */
export function linhaDeEmoji(p: Personalidade | null | undefined, usarEmojis: boolean): string {
  const nivel = nivelDeEmoji(p, usarEmojis)
  const linha = promptDe(EMOJIS, nivel) as string
  const marca = p?.emojisDaMarca?.trim()
  return marca && nivel !== 'nunca' ? `${linha}\n- Quando usar emoji, prefira estes: ${marca}` : linha
}

/** Linha de "como dividir em mensagens". Sem escolha: a de 3 mensagens (a de antes). */
export function linhaDeMensagens(p: Personalidade | null | undefined): string {
  return promptDe(MENSAGENS, p?.mensagens ?? 3) as string
}

// ─── Garantias no código ────────────────────────────────────────────────────

const EMOJI = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*|[\u{1F1E6}-\u{1F1FF}]{2}/gu

function limparEspacos(texto: string): string {
  return texto
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([?.!,;:])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Emojis escolhidos no painel, garantidos: "nunca" tira todos; "no máximo 1"
 * deixa só o primeiro. Só quando o painel escolheu: sem escolha, nada muda.
 * Vale para o texto que a IA escreveu (a resposta oficial do FAQ é da empresa
 * e entra depois).
 */
export function aplicarEmojis(texto: string, p: Personalidade | null | undefined): string {
  const nivel = p?.emojis
  if (nivel !== 'nunca' && nivel !== 'pouco') return texto
  let vistos = 0
  const trocado = texto.replace(EMOJI, (m) => {
    vistos++
    return nivel === 'pouco' && vistos === 1 ? m : ''
  })
  if (vistos <= (nivel === 'pouco' ? 1 : 0)) return texto
  // Resposta que era só emoji: fica como está (melhor do que o cliente sem resposta).
  const limpo = limparEspacos(trocado)
  return limpo ? limpo : texto
}

/** Sem acento e minúscula, letra por letra (o tamanho do texto não muda: as posições continuam valendo). */
function dobrar(texto: string): string {
  let saida = ''
  for (const c of texto) {
    const b = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    saida += b.length === c.length ? b : c
  }
  return saida
}

function escaparRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function trechosProibidos(texto: string, proibidas: string[]): { inicio: number; fim: number; palavra: string }[] {
  const dobrado = dobrar(texto)
  const achados: { inicio: number; fim: number; palavra: string }[] = []
  for (const palavra of proibidas) {
    const alvo = dobrar(palavra.trim())
    if (!alvo) continue
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaparRegex(alvo).replace(/\s+/g, '\\s+')})(?=$|[^\\p{L}\\p{N}])`, 'gu')
    let m: RegExpExecArray | null
    while ((m = re.exec(dobrado)) !== null) {
      const inicio = m.index + m[1].length
      achados.push({ inicio, fim: inicio + m[2].length, palavra: palavra.trim() })
      if (m[0].length === 0) re.lastIndex++
    }
  }
  return achados
}

/** Palavras proibidas que aparecem no texto (sem diferença de acento e maiúscula; palavra inteira). */
export function palavrasProibidasNoTexto(texto: string, proibidas: string[] | undefined): string[] {
  if (!proibidas?.length || !texto.trim()) return []
  return [...new Set(trechosProibidos(texto, proibidas).map((t) => t.palavra))]
}

/** Último recurso da revisão: tira as palavras proibidas do texto e arruma os espaços. */
export function tirarPalavrasProibidas(texto: string, proibidas: string[] | undefined): string {
  if (!proibidas?.length) return texto
  const trechos = trechosProibidos(texto, proibidas).sort((a, b) => b.inicio - a.inicio)
  if (!trechos.length) return texto
  let saida = texto
  for (const t of trechos) saida = saida.slice(0, t.inicio) + saida.slice(t.fim)
  return limparEspacos(saida)
}
