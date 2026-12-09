/**
 * Roteiro de ferramentas do prompt da IA: QUANDO e COMO usar cada ferramenta
 * ligada pro restaurante, em passos. Montado sozinho a partir das ferramentas
 * ligadas (o restaurante nao escreve nada disso): so entra a parte de reservas
 * se ha ferramenta de reserva, a de eventos se ha a de eventos, etc.
 *
 * As ferramentas externas sao reconhecidas pelo PAPEL (verificar vaga, criar,
 * consultar, alterar, cancelar, informacoes da casa, eventos especiais), seja
 * a integracao HTTP do catalogo ("verificar_disponibilidade") ou o servidor MCP
 * do Reserve Maya ("check_availability", que no CRM vira
 * "reservemaya_check_availability"). O texto cita o nome real que a IA recebe.
 *
 * Fronteiras fixas (nao dependem do texto das regras, que o restaurante edita):
 *   - evento ESPECIAL da casa (programacao, reserva paga) e reserva; evento
 *     PERSONALIZADO (o cliente monta o proprio) vai para encaminhar_para_eventos;
 *   - grupo grande que so quer mesa tenta a reserva antes de virar evento;
 *   - alterar/consultar/cancelar reserva nao e motivo para transferir;
 *   - informacoes de reserva (turnos, antecedencia) vem do sistema de reservas;
 *     o resto da casa, da base de conhecimento; uma completa a outra.
 *
 * Funcao pura (sem banco): o Maestro e o "Testar a IA" recebem exatamente o
 * mesmo texto. O n8n (GET /api/ai-tools) recebe o roteiro congelado da v1.77
 * (roteiro-n8n.ts): mudancas aqui nao chegam nele.
 *
 * Onde fica cada valor (v1.78): valor ou regra GERAL da casa (rolha, couvert,
 * taxa, consumacao, entrada de sempre) = base de conhecimento; o que muda numa
 * data = Agenda da casa (consultar_agenda), que vale para aquela data.
 *
 * Comercial (v1.83): montarRoteiro(..., { tipo: 'comercial' }) usa o roteiro
 * proprio (src/lib/comercial/roteiro.ts). Restaurante: nada aqui muda.
 */

import type { TipoNegocio } from '@/lib/tipoNegocio'
import { montarRoteiroComercial } from '@/lib/comercial/roteiro'
import { MAX_DIAS_CONSULTA } from '@/lib/agenda/regras'

export interface FerramentaDoRoteiro {
  name: string
  label: string
  promptHint: string | null
  isWrite: boolean
  /** native = acao do CRM; integration = catalogo HTTP ou servidor MCP. */
  source?: 'native' | 'integration'
  /** Linhas proprias da secao desta ferramenta (ex.: regras de encaminhamento do restaurante). */
  roteiro?: string[]
  /** Ferramenta de servidor MCP: o nome dela no servidor (o CRM prefixa o nome que a IA ve). */
  mcp?: { toolName: string }
}

/** O que a ferramenta externa faz, independente do nome que ela tem. */
export type Papel = 'disponibilidade' | 'criar' | 'consultar' | 'alterar' | 'cancelar' | 'info_casa' | 'eventos_especiais'

/** Nomes conhecidos: integracao HTTP do catalogo e servidor MCP do Reserve Maya. */
const PAPEL_POR_NOME: Record<string, Papel> = {
  verificar_disponibilidade: 'disponibilidade',
  check_availability: 'disponibilidade',
  criar_reserva: 'criar',
  create_reservation: 'criar',
  consultar_reserva: 'consultar',
  get_my_reservations: 'consultar',
  alterar_reserva: 'alterar',
  update_my_reservation: 'alterar',
  cancelar_reserva: 'cancelar',
  cancel_my_reservation: 'cancelar',
  get_restaurant_info: 'info_casa',
}

/** Nativas que o roteiro explica pelo nome (o resto vai em "Outras"). */
const NATIVAS_EXPLICADAS = new Set([
  'registrar_reserva',
  'consultar_agenda',
  'encaminhar_para_eventos',
  // Explicada nos passos de cada regra de evento (roteiroEventos).
  'apresentar_evento_personalizado',
  'buscar_conhecimento',
  'transferir_para_humano',
])

/**
 * Papel de uma ferramenta externa. Nativa nunca tem papel (as nativas de
 * eventos tem "evento" no nome e nao sao do sistema de reservas).
 */
export function papelDe(f: Pick<FerramentaDoRoteiro, 'name' | 'source' | 'mcp'>): Papel | null {
  if (f.source === 'native' || NATIVAS_EXPLICADAS.has(f.name)) return null
  const nome = (f.mcp?.toolName ?? f.name).toLowerCase()
  const conhecido = PAPEL_POR_NOME[nome]
  if (conhecido) return conhecido
  if (/event|evento/.test(nome)) return 'eventos_especiais'
  if (/restaurant_info|info_restaurante|info_da_casa|informacoes_da_casa/.test(nome)) return 'info_casa'
  return null
}

type Nomes = Partial<Record<Papel, string[]>>

/** "a" | "a ou b" para citar as ferramentas de um papel. */
function citar(nomes: string[] | undefined): string | null {
  if (!nomes?.length) return null
  return nomes.length === 1 ? nomes[0] : `${nomes.slice(0, -1).join(', ')} ou ${nomes[nomes.length - 1]}`
}

function temReservaExterna(p: Nomes): boolean {
  return !!(p.disponibilidade || p.criar || p.consultar || p.alterar || p.cancelar)
}

function secaoReservas(p: Nomes, tem: (n: string) => boolean): string[] {
  const disp = citar(p.disponibilidade)
  const criar = citar(p.criar)
  const consultar = citar(p.consultar)
  const alterar = citar(p.alterar)
  const cancelar = citar(p.cancelar)
  const registrar = tem('registrar_reserva') && !criar
  if (!temReservaExterna(p) && !registrar) return []

  const linhas = ['### Reservas']
  // Antes dos passos: os dois erros que mais apareceram nos testes (consultar um
  // dia que o cliente nao disse; pedir o nome antes de saber se ha vaga).
  linhas.push(
    `- Nunca ${disp ? 'consulte disponibilidade nem ' : ''}ofereça horários para uma data que o cliente não disse nesta conversa. Se ele ainda não disse o dia (falou só "brunch", "almoço", "jantar", o nome ou o número de pessoas), pergunte o dia antes de qualquer consulta.`
  )
  if (disp && criar) {
    linhas.push('- Consulte a disponibilidade antes de pedir o nome. Peça o nome só depois que a ferramenta confirmar que o horário está livre.')
  }
  let n = 1
  // Data so do que o cliente disse: o calendario converte, nunca escolhe por ele.
  const converter =
    'Converta "hoje", "amanhã", "sábado", "sexta que vem" para a data AAAA-MM-DD pelo calendário abaixo; ele serve só para converter o que o cliente disse, nunca escolha uma data por ele.'
  if (disp) {
    linhas.push(
      `${n++}. Para consultar, chame ${disp} com a data e o número de pessoas que o cliente disse nesta conversa e, se ele disse, o horário (HH:MM, 24h, ex.: 20:00). Se faltar data ou pessoas, pergunte o que falta numa mensagem só. ${converter} "Noite", "almoço", "brunch" ou "uma mesa" não são horário: consulte sem horário.`,
      // O sistema de reservas (MCP do Reserve Maya) devolve o texto pronto de cada caso: ele manda.
      `${n++}. Siga sempre a instrução (instruction) que a ferramenta devolver, em toda consulta, criação, alteração e cancelamento: ela já diz o que responder e o próximo passo. Sem instrução, ofereça só os horários que ${disp} devolver livres; sem vaga, ofereça as alternativas que ela trouxer ou pergunte outro horário ou dia. Nunca ofereça nem prometa horário sem consultar.`
    )
  } else {
    linhas.push(
      `${n++}. Junte a data, o horário e o número de pessoas que o cliente disse nesta conversa. Pergunte o que faltar numa mensagem só. ${converter} Horário em HH:MM (24h, ex.: 20:00).`
    )
  }
  if (criar) {
    linhas.push(
      `${n++}. O nome da reserva é o que o cliente escreveu nesta conversa, nunca o nome do perfil do WhatsApp; se ele ainda não disse, peça o nome completo. Com data, horário, número de pessoas e nome, chame ${criar} direto, sem pedir outra confirmação (o telefone do cliente vai sozinho; não peça).`,
      `${n++}. Chame ${criar} uma única vez por reserva: se ela já confirmou nesta conversa, não chame de novo. Mande ao cliente a confirmação, o link, o código ou o Pix que a ferramenta devolveu, exatamente como vieram.`
    )
  } else if (registrar) {
    linhas.push(
      `${n++}. Confirme com o cliente data, horário, número de pessoas e nome. Só depois do "sim", chame registrar_reserva e avise que a reserva foi anotada.`
    )
  }
  if (consultar) {
    linhas.push(`- Para consultar uma reserva: chame ${consultar} (se ela pedir o código, peça ao cliente). Informe os dados exatamente como vierem.`)
  }
  if (alterar) {
    linhas.push(
      `- Para alterar: ${consultar ? `identifique a reserva com ${consultar}, ` : ''}${disp ? `confira a vaga do novo horário com ${disp}, ` : ''}repita os dados novos, espere um "sim" claro e só então chame ${alterar}.`
    )
  }
  if (cancelar) {
    linhas.push(
      `- Para cancelar: ${consultar ? `identifique a reserva com ${consultar}, ` : ''}repita os dados da reserva, espere um "sim" claro e só então chame ${cancelar}.`
    )
  }
  const acoes = citar([consultar && 'consultar', alterar && 'alterar', cancelar && 'cancelar'].filter((a): a is string => !!a))
  if (acoes && tem('transferir_para_humano')) {
    linhas.push(
      `- ${acoes.charAt(0).toUpperCase()}${acoes.slice(1)} uma reserva não é motivo para transferir: use as ferramentas acima. Transfira só se a ferramenta falhar duas vezes, se o cliente pedir uma pessoa, ou num problema que elas não resolvem (cobrança, reembolso, reserva que não aparece).`
    )
  }
  linhas.push('- Nunca diga que a reserva está feita, alterada, confirmada ou cancelada sem a ferramenta ter confirmado nesta conversa.')
  return linhas
}

function secaoEventos(p: Nomes, tem: (n: string) => boolean, proprio: (n: string) => string[] | undefined): string[] {
  const especiais = citar(p.eventos_especiais)
  const personalizado = tem('encaminhar_para_eventos')
  const agenda = tem('consultar_agenda')
  if (!personalizado && !especiais) return []
  const linhas = ['### Eventos']

  // Fronteira: os dois tipos tem "evento" no nome e nao se misturam.
  if (personalizado) {
    const criar = citar(p.criar)
    const sistema = citar([...(p.info_casa ?? []), ...(p.criar ?? [])])
    const fonte = tem('buscar_conhecimento') ? 'buscar_conhecimento' : null
    const atracao = agenda ? 'atração e DJ, de consultar_agenda' : null
    const como = especiais
      ? `Use ${especiais}${criar ? ` (ou ${criar} para reservar)` : ''}${atracao ? `; ${atracao}` : ''}.`
      : sistema
        ? `Valor e reserva vêm do sistema de reservas (${sistema})${atracao ? `; ${atracao}` : ''}.`
        : fonte
          ? `Informações com ${fonte}${atracao ? `; ${atracao}` : ''}.`
          : atracao
            ? 'Atração e DJ vêm de consultar_agenda; o resto, só com o que a casa informou.'
            : 'Responda só com o que a casa informou.'
    const ehReserva = especiais || criar ? 'Isso é RESERVA, não evento personalizado' : 'Isso não é evento personalizado'
    linhas.push(
      '- Há dois tipos de evento, e eles não se misturam:',
      `  • Evento ESPECIAL da casa: uma data da programação do restaurante (show, réveillon, Dia das Mães, data comemorativa), em geral com reserva paga. ${ehReserva}. ${como} Nunca use encaminhar_para_eventos para ele.`,
      '  • Evento PERSONALIZADO: o cliente quer montar o próprio evento (cardápio fechado, corporativo, casamento, fechar o espaço). Não é reserva: siga as regras abaixo.',
      '- Se não der para saber qual dos dois, pergunte se ele quer participar de um evento da programação da casa ou montar um evento só dele.'
    )
    if (temReservaExterna(p)) {
      linhas.push(
        `- Grupo grande que só quer mesa (sem cardápio fechado nem espaço exclusivo): tente a reserva normal primeiro${citar(p.disponibilidade) ? ` com ${citar(p.disponibilidade)}` : ''}. Encaminhe para eventos só se o sistema de reservas recusar pelo tamanho do grupo ou disser que o pedido deve ir para a equipe de eventos.`
      )
    }
  } else if (especiais) {
    linhas.push(
      agenda
        ? `- Eventos especiais da casa com reserva (show, réveillon, data comemorativa): use ${especiais}. Repita datas, valores e links exatamente como vierem. Atração e DJ de um dia comum vêm de consultar_agenda.`
        : `- Programação e eventos especiais da casa (show, réveillon, data comemorativa): use ${especiais}. Repita datas, valores e links exatamente como vierem.`
    )
  }

  if (personalizado) {
    const regras = proprio('encaminhar_para_eventos')
    if (regras?.length) linhas.push(...regras)
    else {
      linhas.push(
        '- Evento personalizado (aniversário com cardápio fechado, confraternização, corporativo, fechar o espaço): pegue tipo, data e número de pessoas e chame encaminhar_para_eventos com um resumo. Avise que a equipe de eventos vai entrar em contato.'
      )
    }
  }
  return linhas
}

function secaoDuvidas(p: Nomes, tem: (n: string) => boolean): string[] {
  const faq = tem('buscar_conhecimento')
  const info = citar(p.info_casa)
  if (!faq && !info) return []
  const agenda = tem('consultar_agenda')
  const linhas = ['### Dúvidas sobre a casa']
  if (agenda) {
    linhas.push(
      '- Atração, DJ, banda ou o que acontece num dia: chame consultar_agenda com a data (veja "Qual ferramenta usar").',
      // v1.113: "tem open wine?" sem data -> agenda pelo assunto, junto com a base.
      `- O cliente pergunta se a casa tem algo, sem dizer o dia (ex.: "tem happy hour?", "tem open wine?", "tem música ao vivo?"): ${faq ? 'chame buscar_conhecimento e consultar_agenda com o assunto, na mesma resposta' : 'chame consultar_agenda com o assunto'}. Antes de dizer que vai confirmar com a equipe, confira a agenda pelo assunto.`
    )
  }
  const comData = agenda ? ' Se houver uma data na conversa, confira também consultar_agenda; a agenda vale para aquela data.' : ''
  // Restaurante que ainda tem preco no texto do agente (campo Precos antigo): continua valendo depois da base.
  const valoresGerais =
    `- Valores e regras gerais da casa (rolha, couvert, taxa de serviço, consumação mínima, entrada): chame buscar_conhecimento.${comData}` +
    ' Se a base não trouxer, use os dados do restaurante no texto do agente, acima, se houver. Preço de prato e bebida: buscar_conhecimento ou o link do cardápio.'

  if (faq && info) {
    linhas.push(
      `- Horários e turnos de funcionamento, antecedência e regras de reserva: chame ${info} (sistema de reservas). Neste assunto ele vale mais que a base de conhecimento.`,
      // Muitos restaurantes ainda nao tem o endereco no sistema de reservas:
      // ele vale primeiro, e o restaurante completa aqui.
      `- Endereço: chame ${info} primeiro e, se vier, use o que veio. Se não vier, use o que estiver no texto do agente, acima, ou chame buscar_conhecimento.`,
      // Precos da casa ficam na plataforma; o sistema de reservas so informa
      // os valores de eventos especiais (secao Eventos).
      `${valoresGerais} Valor de evento com reserva paga: só o sistema de reservas. Se nada trouxer, diga que vai confirmar com a equipe.`,
      '- Cardápio, pratos, preços, opções vegetarianas, bebidas, formas de pagamento, estacionamento, pet, crianças, acessibilidade e as demais regras da casa: chame buscar_conhecimento com a pergunta do cliente ANTES de responder, mesmo que pareça simples.',
      `- Se a primeira consulta não trouxer a resposta, consulte a outra (${info} ou buscar_conhecimento) antes de dizer que vai verificar.`,
      '- Responda só com o que vier. Se nenhuma das duas trouxer a resposta, diga que vai confirmar com a equipe; não complete com suposição.'
    )
  } else if (faq) {
    if (agenda) linhas.push(`${valoresGerais} Se nada trouxer, diga que vai confirmar com a equipe.`)
    linhas.push(
      '- Cardápio, pratos, preços, opções vegetarianas, bebidas, formas de pagamento, estacionamento, pet, crianças, acessibilidade e qualquer regra da casa: chame buscar_conhecimento com a pergunta do cliente ANTES de responder, mesmo que pareça simples.',
      '- Responda só com o que vier. Se não vier a resposta, diga que vai confirmar com a equipe; não complete com suposição.'
    )
  } else {
    linhas.push(
      `- Horários, turnos, regras de reserva e informações da casa: chame ${info} ANTES de responder.`,
      `- Endereço: se ${info} não trouxer, use o que estiver no texto do agente, acima.`,
      `- Valores e regras gerais da casa (rolha, couvert, taxa de serviço, consumação mínima, entrada): use os dados do restaurante no texto do agente, acima.${comData} Valor de evento com reserva paga: só o sistema de reservas.`,
      '- Responda só com o que vier. Se não vier a resposta, diga que vai confirmar com a equipe; não complete com suposição.'
    )
  }
  return linhas
}

/**
 * Qual ferramenta usar entre sistema de reservas, Agenda da casa e evento
 * personalizado (so quando consultar_agenda esta ligada). Fecha o ciclo das
 * tres frentes: combinacoes, conflitos e datas.
 */
function secaoQualFerramenta(p: Nomes, tem: (n: string) => boolean, proprio: (n: string) => string[] | undefined): string[] {
  if (!tem('consultar_agenda')) return []
  const reservas = temReservaExterna(p)
  const disp = citar(p.disponibilidade)
  const criar = citar(p.criar)
  const nomesReservas = citar([...new Set([...(p.disponibilidade ?? []), ...(p.criar ?? []), ...(p.eventos_especiais ?? [])])])
  const personalizado = tem('encaminhar_para_eventos')
  const linhas = ['### Qual ferramenta usar']
  if (reservas) {
    linhas.push(
      `- Sistema de reservas${nomesReservas ? ` (${nomesReservas})` : ''}: vaga, horários de funcionamento e de reserva, dia fechado, evento especial da programação com reserva paga, e criar, alterar ou cancelar reserva.`
    )
  }
  linhas.push(
    '- consultar_agenda: o que muda numa data (atração, DJ, banda, promoções e valores especiais daquele dia) e, sem data, se a casa tem algo e quando (ex.: "tem happy hour?", "tem open wine?"): aí informe só o assunto.',
    // v1.113: os assuntos que a casa tem na agenda (só os nomes; o conteúdo vem da ferramenta).
    ...(proprio('consultar_agenda') ?? [])
  )
  if (personalizado) {
    linhas.push(
      '- encaminhar_para_eventos (evento personalizado): o cliente quer montar o próprio evento (cardápio fechado, corporativo, casamento, fechar o espaço). Siga a regra de evento personalizado.'
    )
  }
  linhas.push('Combinações:')
  if (reservas && disp) {
    linhas.push(
      `- Programação + reserva (ex.: "quem toca sexta? quero reservar pra 4"): chame consultar_agenda e ${disp} com a mesma data, na mesma resposta. Responda primeiro a programação, numa frase, e siga o roteiro de reservas.`
    )
  }
  if (reservas && criar) {
    linhas.push(
      `- Só reserva: quando ${criar} confirmar, a programação do dia já vem junto no resultado. Conte uma única vez, numa frase curta; se já foi dita nesta conversa, não repita. Não chame consultar_agenda só para isso.`
    )
  }
  if (personalizado) {
    linhas.push(
      '- Programação + evento personalizado (ex.: "quero fechar o espaço sexta, quem toca?"): pode informar a programação se o cliente perguntou, mas não prometa nada sobre o evento. Siga a regra de evento personalizado.'
    )
  }
  // Valor com data: agenda (se trouxer o assunto) > base. Sem data: base; valor que muda por dia sem base -> pergunte o dia.
  const valorComData = tem('buscar_conhecimento')
    ? '- Valor ou regra da casa com data (o cliente disse o dia, ou a conversa já tem uma reserva com data): chame consultar_agenda para a data e buscar_conhecimento, na mesma resposta. Se a agenda trouxer o assunto para a data, vale a agenda; se não, vale a base. Sem data: use a base e, se a pergunta for sobre algo que a casa oferece em certos dias (promoção, happy hour, open wine, música), consulte também a agenda pelo assunto; se o valor puder mudar por dia (entrada, rodízio), pergunte o dia.'
    : '- Valor ou regra da casa com data (o cliente disse o dia, ou a conversa já tem uma reserva com data): chame consultar_agenda para a data. Se a agenda trouxer o assunto para a data, vale a agenda; se não, use os dados do restaurante no texto do agente. Sem data: use os dados do restaurante; se não tiver e o valor puder mudar por dia (entrada, rodízio), pergunte o dia.'
  if (reservas) {
    linhas.push(
      '- Evento da programação com reserva paga (ex.: réveillon): é reserva, não evento personalizado. Valor e reserva vêm do sistema de reservas; atração e DJ, de consultar_agenda.',
      'Conflitos:',
      '- Se o sistema de reservas disser fechado ou sem vaga, isso vale. Informe a programação se o cliente perguntou, mas não prometa lugar.',
      '- Valor de evento com reserva paga vem só do sistema de reservas.',
      valorComData
    )
  } else {
    linhas.push('Conflitos:', valorComData)
  }
  linhas.push(
    'Datas:',
    `- Consulte a data que o cliente disse, convertida pelo calendário. Período ("fim de semana", "essa semana", "esse mês"): até ${MAX_DIAS_CONSULTA} dias. Sem data: para saber o que vale num dia, pergunte o dia; para saber se a casa tem algo, consulte pelo assunto.`,
    '- Nunca use informação de outra data nem responda de memória. Nunca diga ao cliente o que vier marcado como nota interna.'
  )
  return linhas
}

function secaoAtendente(tem: (n: string) => boolean, proprio: (n: string) => string[] | undefined): string[] {
  if (!tem('transferir_para_humano')) return []
  const regras = proprio('transferir_para_humano')
  if (regras?.length) return ['### Quando chamar um atendente', ...regras]
  return [
    '### Quando chamar um atendente',
    '- Chame transferir_para_humano quando: o cliente pedir para falar com uma pessoa; houver reclamação ou um problema com pedido/reserva que as ferramentas não resolvem; o pedido for algo que você não consegue fazer com as ferramentas; ou uma ferramenta falhar duas vezes.',
    '- Avise o cliente que um atendente vai continuar e não responda mais nada depois disso.',
  ]
}

function secaoOutras(ferramentas: FerramentaDoRoteiro[]): string[] {
  const outras = ferramentas.filter((f) => !NATIVAS_EXPLICADAS.has(f.name) && !papelDe(f))
  if (!outras.length) return []
  return [
    '### Outras ferramentas',
    ...outras.map((f) => {
      const dica = f.promptHint?.trim() ? `: ${f.promptHint.trim()}` : ''
      const confirma = f.isWrite ? ' (muda dados: confirme com o cliente antes de chamar)' : ''
      return `- ${f.name} (${f.label})${dica}${confirma}`
    }),
  ]
}

export function montarRoteiro(ferramentas: FerramentaDoRoteiro[], opcoes: { tipo?: TipoNegocio } = {}): string {
  // Comercial (SDR): roteiro proprio, sem reservas, eventos nem "casa". As
  // ferramentas externas nao sao reconhecidas pelo nome (uma
  // "verificar_disponibilidade" do cliente nao vira reserva de restaurante).
  if (opcoes.tipo === 'comercial') return montarRoteiroComercial(ferramentas)
  if (!ferramentas.length) return ''
  const nomes = new Set(ferramentas.map((f) => f.name))
  const tem = (n: string) => nomes.has(n)
  const proprio = (n: string) => ferramentas.find((f) => f.name === n)?.roteiro
  const porPapel: Nomes = {}
  for (const f of ferramentas) {
    const papel = papelDe(f)
    if (papel) (porPapel[papel] ??= []).push(f.name)
  }

  const blocos = [
    secaoQualFerramenta(porPapel, tem, proprio),
    secaoReservas(porPapel, tem),
    secaoEventos(porPapel, tem, proprio),
    secaoDuvidas(porPapel, tem),
    secaoAtendente(tem, proprio),
    secaoOutras(ferramentas),
  ].filter((b) => b.length)

  return [
    '## Ferramentas: quando e como usar',
    'Regra de ouro: horário livre, reserva, evento, cardápio, preço e regra da casa vêm SEMPRE de uma ferramenta chamada nesta conversa. Consulte antes de responder; nunca responda de memória nem invente.',
    '- Quando e como usar cada ferramenta, encaminhar ou transferir: siga este roteiro, mesmo que alguma instrução acima diga diferente.',
    '- Chame a ferramenta assim que tiver os dados que ela pede. Não avise "vou verificar" sem chamar: chame e já responda com o resultado.',
    '- Se a resposta da ferramenta pedir um dado, pergunte ao cliente. Se disser que não conseguiu, peça desculpas, não diga que a ação foi feita e ofereça um atendente.',
    '- Repita datas, horários, valores, links e códigos exatamente como a ferramenta devolveu: a frase de abertura pode ser sua; o conteúdo, nunca.',
    ...blocos.map((b) => `\n${b.join('\n')}`),
  ].join('\n')
}
