import type { FerramentaDoRoteiro } from '@/lib/ai-tools/roteiro'
import type { RegraNoRoteiro } from '@/lib/solicitacoes/roteiro-regras'
import { mensagemPedindoDados } from '@/lib/solicitacoes/perguntas'
import type { QualificacaoComercial } from './qualificacao'

/**
 * Roteiro das ferramentas no modo Comercial (SDR). Substitui o roteiro de
 * restaurante (src/lib/ai-tools/roteiro.ts) quando a empresa e Comercial: sem
 * reservas, cardapio ou "casa". Funcao pura: o Maestro, o "Testar a IA" e o
 * "Ver o que a IA recebe" recebem o mesmo texto.
 *
 * A divisao de papeis: o texto do agente (prompt avancado) cuida do JEITO de
 * conversar (tom, argumentos, como perguntar); este roteiro cuida de QUANDO
 * registrar, qualificar, desqualificar, encaminhar e transferir. A trava de
 * verdade (perguntas obrigatorias) esta na ferramenta de encaminhar, nao aqui.
 */

/** As ferramentas do funil de oportunidades (ligadas juntas: "Qualificar e encaminhar leads"). */
export const FERRAMENTAS_DO_FUNIL = [
  'registrar_interesse',
  'atualizar_qualificacao',
  'encaminhar_para_especialista',
  'marcar_fora_do_perfil',
] as const

/** Nativas que o roteiro comercial explica pelo nome (o resto vai em "Outras ferramentas"). */
const EXPLICADAS = new Set<string>([...FERRAMENTAS_DO_FUNIL, 'apresentar_oferta', 'buscar_conhecimento', 'transferir_para_humano'])

const SEM_INVENTAR =
  'Nunca preencha um dado que o lead não disse nesta conversa: se faltar, pergunte. No resumo, nas respostas e nos dados, use só o que ele falou.'

/** Texto escrito na tela como frase fechada (sem ponto no fim, ganha um). */
function frase(s: string): string {
  const t = s.trim().replace(/\s*\n+\s*/g, ' ')
  return /[.!?…]$/.test(t) ? t : `${t}.`
}

function exemplos(r: RegraNoRoteiro): string | null {
  const ex = r.examples.filter((e) => e.trim()).slice(0, 4)
  return ex.length ? `    Frases típicas: "${ex.join('", "')}".` : null
}

function pedidoDeDados(r: RegraNoRoteiro, passo: number): string | null {
  if (!r.collectFields.length) return null
  const pedido = mensagemPedindoDados(r.collectFields, r.askMessage)
    .split('\n')
    .map((l) => `       ${l}`)
    .join('\n')
  return [
    `    ${passo}. Só agora, com o lead qualificado e de acordo, peça os dados para o especialista numa ÚNICA mensagem, exatamente com este texto (tire da lista o que ele já disse e renumere):`,
    '       """',
    pedido,
    '       """',
    '       Se ele responder só uma parte, peça numa mensagem curta apenas o que faltou.',
  ].join('\n')
}

function blocoDoEspecialista(r: RegraNoRoteiro): string[] {
  const linhas = [`  - ${r.name} (categoria "${r.key}")`, `    QUANDO USAR: ${r.trigger.trim()}`]
  if (r.notWhen.trim()) linhas.push(`    NÃO USE QUANDO: ${r.notWhen.trim()}`)
  const ex = exemplos(r)
  if (ex) linhas.push(ex)
  linhas.push('    Passos depois do "sim" do lead:')
  let passo = 1
  const p = pedidoDeDados(r, passo)
  if (p) {
    linhas.push(p)
    passo++
  }
  linhas.push(
    `    ${passo}. Chame encaminhar_para_especialista com categoria "${r.key}", um resumo curto do que o lead procura (palavras dele), as respostas da qualificação que ainda não registrou e os dados que ele informou. Depois, responda como a ferramenta indicar.`
  )
  return linhas
}

/**
 * Linhas da secao "Qualificacao e encaminhamento" (vao no `roteiro` da
 * ferramenta encaminhar_para_especialista). `especialistas`: regras ligadas do
 * funil de oportunidades. `comApresentacao`: as que mandam apresentacao.
 */
export function roteiroOportunidades(
  q: QualificacaoComercial,
  especialistas: RegraNoRoteiro[],
  opcoes: { temBase: boolean; temForaDoPerfil: boolean }
): string[] {
  const obrigatorias = q.perguntas.filter((p) => p.obrigatoria)
  const desejaveis = q.perguntas.filter((p) => !p.obrigatoria)
  const comApresentacao = especialistas.filter((r) => r.flowMode === 'apresentar')
  const comoPergunta = (p: { rotulo: string; pergunta: string }) =>
    `     - ${p.rotulo}${p.pergunta.trim() ? `: "${p.pergunta.trim()}"` : ''}`

  const linhas: string[] = [
    `- O lead vira oportunidade quando: ${q.interesse.trim() ? frase(q.interesse) : 'demonstra interesse real no que a empresa oferece.'}`,
  ]
  if (q.naoInteresse.trim()) linhas.push(`- Não é oportunidade: ${frase(q.naoInteresse)}`)
  linhas.push('Ordem da conversa:')

  let n = 1
  linhas.push(
    `${n++}. A dúvida do lead vem primeiro: responda${opcoes.temBase ? ' (buscar_conhecimento)' : ''} e só depois volte para a qualificação. Nunca deixe uma pergunta dele sem resposta para seguir o roteiro.`
  )
  linhas.push(
    `${n++}. No primeiro sinal de interesse, chame registrar_interesse com um resumo curto do que ele procura (uma vez por conversa). Não comente isso com o lead.` +
      (comApresentacao.length
        ? ` Se o interesse combinar com um especialista que tem apresentação (${comApresentacao.map((r) => `"${r.key}"`).join(', ')}), chame apresentar_oferta com a categoria dele logo depois, uma vez por conversa, e não escreva sua própria apresentação.`
        : '')
  )
  if (q.perguntas.length) {
    linhas.push(`${n++}. Qualifique com estas perguntas, uma por mensagem, no tom do texto do agente. Pule o que o lead já contou e nunca repita o que ele já respondeu.`)
    if (obrigatorias.length) linhas.push('   Obrigatórias (sem elas não dá para encaminhar):', ...obrigatorias.map(comoPergunta))
    if (desejaveis.length) linhas.push('   Desejáveis (pergunte se a conversa permitir, sem forçar):', ...desejaveis.map(comoPergunta))
  } else {
    linhas.push(`${n++}. Entenda o que o lead procura com perguntas curtas, uma por mensagem.`)
  }
  linhas.push(
    `${n++}. A cada resposta de qualificação, chame atualizar_qualificacao com o que o lead disse em "respostas", no formato "Campo: valor"${q.perguntas.length ? ', usando exatamente os nomes acima' : ''}.` +
      ` Dúvida que ${opcoes.temBase ? 'a base de conhecimento não respondeu' : 'você não sabe responder'}: chame atualizar_qualificacao com ela em "duvidas", diga ao lead que o especialista vai responder e siga a conversa (não transfira por causa disso).`
  )
  if (opcoes.temForaDoPerfil && q.foraDoPerfil.trim()) {
    linhas.push(
      `${n++}. Fora do perfil quando: ${frase(q.foraDoPerfil)} Nesse caso, chame marcar_fora_do_perfil com o motivo e responda como a ferramenta indicar. Não encaminhe. Na dúvida, pergunte antes de desqualificar.`
    )
  }
  linhas.push(
    `${n++}. Com ${obrigatorias.length ? 'as obrigatórias respondidas' : 'o que o lead procura entendido'}, pergunte se ficou alguma dúvida e responda. Depois, pergunte se pode passar o contato para o especialista.`,
    `${n++}. Com o "sim", siga os passos do especialista certo (abaixo) e chame encaminhar_para_especialista.`,
    '- Se o lead pedir para falar com um especialista ou vendedor antes de terminar, não insista na qualificação: siga os passos do especialista e chame encaminhar_para_especialista com pedido_do_lead verdadeiro.',
    '- Se encaminhar_para_especialista disser que falta qualificar, faça a pergunta que faltou (uma por vez) e chame de novo.'
  )
  if (especialistas.length) {
    linhas.push('Especialistas (escolha a categoria pelo QUANDO USAR de cada um):', ...especialistas.flatMap(blocoDoEspecialista))
  } else {
    linhas.push(
      'Especialista: chame encaminhar_para_especialista com um resumo curto do que o lead procura e os dados que ele informou. Depois, responda como a ferramenta indicar.'
    )
  }
  linhas.push(`- ${SEM_INVENTAR}`)
  return linhas
}

function blocoDeAtendimento(r: RegraNoRoteiro): string[] {
  const linhas = [`  - ${r.name} (categoria "${r.key}")`, `    QUANDO USAR: ${r.trigger.trim()}`]
  if (r.notWhen.trim()) linhas.push(`    NÃO USE QUANDO: ${r.notWhen.trim()}`)
  const ex = exemplos(r)
  if (ex) linhas.push(ex)
  if (r.collectFields.length) {
    const pedido = mensagemPedindoDados(r.collectFields, r.askMessage)
      .split('\n')
      .map((l) => `       ${l}`)
      .join('\n')
    linhas.push(
      '    Passos:',
      '    1. Peça os dados numa ÚNICA mensagem, exatamente com este texto (tire da lista o que ele já disse e renumere):',
      '       """',
      pedido,
      '       """',
      `    2. Com as respostas, chame transferir_para_humano com categoria "${r.key}", o motivo e os dados. Depois, responda como a ferramenta indicar.`
    )
  } else {
    linhas.push(`    Passos: chame transferir_para_humano com categoria "${r.key}" e o motivo. Depois, responda como a ferramenta indicar.`)
  }
  return linhas
}

/** Linhas da secao "Quando chamar um atendente" no Comercial (vao no `roteiro` de transferir_para_humano). */
export function roteiroAtendimentoComercial(regras: RegraNoRoteiro[]): string[] {
  return [
    '- Passe para a equipe (transferir_para_humano) só numa destas situações; leia o QUANDO USAR e o NÃO USE QUANDO de cada uma:',
    ...regras.flatMap(blocoDeAtendimento),
    '- Lead que quer comprar, contratar ou falar com um vendedor ou especialista sobre isso não é caso de transferir: siga a qualificação e use encaminhar_para_especialista.',
    `- ${SEM_INVENTAR}`,
    '- Em "motivo", escreva em uma frase o que o lead pediu ou perguntou; em "dados", o que ele informou.',
    '- Se a ferramenta disser para não responder mais, não responda.',
  ]
}

export function montarRoteiroComercial(ferramentas: FerramentaDoRoteiro[]): string {
  if (!ferramentas.length) return ''
  const nomes = new Set(ferramentas.map((f) => f.name))
  const tem = (n: string) => nomes.has(n)
  const proprio = (n: string) => ferramentas.find((f) => f.name === n)?.roteiro
  const temFunil = tem('encaminhar_para_especialista')

  const blocos: string[][] = []

  if (tem('buscar_conhecimento')) {
    blocos.push([
      '### Dúvidas sobre a empresa',
      '- Produtos, serviços, planos, preços, condições, prazos, formas de pagamento, políticas e qualquer outra dúvida sobre a empresa: chame buscar_conhecimento com a pergunta do lead ANTES de responder, mesmo que pareça simples.',
      temFunil
        ? '- Responda só com o que vier, sem completar com suposição. Se não vier a resposta, siga o passo da dúvida pendente (em "Qualificação e encaminhamento").'
        : '- Responda só com o que vier, sem completar com suposição. Se não vier a resposta, diga que vai confirmar com a equipe.',
    ])
  }

  if (temFunil) {
    blocos.push(['### Qualificação e encaminhamento ao especialista', ...(proprio('encaminhar_para_especialista') ?? [])])
  }

  if (tem('transferir_para_humano')) {
    const regras = proprio('transferir_para_humano')
    blocos.push(
      regras?.length
        ? ['### Quando chamar um atendente', ...regras]
        : [
            '### Quando chamar um atendente',
            '- Chame transferir_para_humano quando: o lead pedir para falar com uma pessoa sobre algo que não é a compra; for um cliente atual com um problema; houver reclamação; ou uma ferramenta falhar duas vezes.',
            '- Lead que quer comprar ou falar com um especialista sobre isso: use encaminhar_para_especialista, não transfira.',
            '- Avise o lead que um atendente vai continuar e não responda mais nada depois disso.',
          ]
    )
  }

  const outras = ferramentas.filter((f) => !EXPLICADAS.has(f.name))
  if (outras.length) {
    blocos.push([
      '### Outras ferramentas',
      ...outras.map((f) => {
        const dica = f.promptHint?.trim() ? `: ${f.promptHint.trim()}` : ''
        const confirma = f.isWrite ? ' (muda dados: confirme com o lead antes de chamar)' : ''
        return `- ${f.name} (${f.label})${dica}${confirma}`
      }),
    ])
  }

  return [
    '## Ferramentas: quando e como usar',
    'Regra de ouro: preço, condição, prazo, disponibilidade e política vêm SEMPRE da base de conhecimento ou de uma ferramenta chamada nesta conversa. Consulte antes de responder; nunca responda de memória nem invente.',
    '- Quando e como usar cada ferramenta, registrar, qualificar, encaminhar ou transferir: siga este roteiro, mesmo que alguma instrução acima diga diferente. O jeito de conversar (tom, argumentos, como perguntar) vem do texto do agente, acima.',
    '- Chame a ferramenta assim que tiver os dados que ela pede. Não avise "vou verificar" sem chamar: chame e já responda com o resultado.',
    '- Se a resposta da ferramenta pedir um dado, pergunte ao lead. Se disser que não conseguiu, peça desculpas, não diga que a ação foi feita e ofereça um atendente.',
    '- Repita valores, links, prazos e códigos exatamente como a ferramenta devolveu: a frase de abertura pode ser sua; o conteúdo, nunca.',
    ...blocos.map((b) => `\n${b.join('\n')}`),
  ].join('\n')
}
