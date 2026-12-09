/**
 * Ferramentas do MCP do CRM Maya, servidas pelo proprio app em POST /api/mcp
 * (src/app/api/mcp/route.ts). Hermes, Claude Code e claude.ai conectam na URL
 * do CRM com a chave de API do restaurante: nao ha servico nem imagem a parte.
 *
 * Nao fala com o banco: conversa com a API do proprio CRM usando `x-api-key`,
 * do mesmo jeito que o n8n. Isso mantem TODA a regra de isolamento por
 * restaurante onde ela ja existe e e testada — a chave pertence a uma empresa,
 * e a API so devolve o que e dela. Um MCP com acesso direto ao Postgres
 * contornaria essa barreira.
 *
 * Le conversas, funil, a configuracao do agente de IA e as solicitacoes.
 * Escreve, sempre com trava:
 *   - prompt do agente, NO FORMATO DO MODO EM USO (modo simples: campos;
 *     avancado: texto). O modo so se troca na plataforma;
 *   - base de conhecimento, regras de encaminhamento e ferramentas nativas
 *     (so no modo super-admin com o token completo).
 * Toda escrita: primeiro a previa (sem `aplicar`, nada e gravado), depois a
 * mesma chamada com aplicar=true. Exige a versao lida (se alguem mexeu no
 * meio, recusa) e um motivo; fica no historico e da pra desfazer.
 *
 * Dois modos:
 *   - restaurante: chave de API de um restaurante; tudo e daquele restaurante.
 *   - super-admin (`admin`): um token pra todos os restaurantes (./admin.ts).
 *     Cada ferramenta ganha `restaurante_id`, ou descobre o restaurante pelo
 *     agente, pela conversa ou pelo telefone do cliente; e ha `buscar_telefone`
 *     e `listar_restaurantes`. Com o token de leitura, as ferramentas de
 *     escrita nem sao registradas.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { chaveTelefone } from './telefone.mjs';

/** Teto de mensagens por conversa: o suficiente pra entender, sem estourar o contexto. */
const MAX_MENSAGENS = 200;
/** Teto de conversas por listagem. */
const MAX_CONVERSAS = 100;
/** Teto de conversas por auditoria: cada uma vem inteira, junto com o prompt. */
const MAX_AUDITADAS = 15;
/** Teto da resposta da auditoria, pra caber no contexto com folga. */
const MAX_SAIDA = 100_000;
/** Mensagem gigante (cardapio colado) nao ajuda a auditar; o comeco basta. */
const MAX_TEXTO_MENSAGEM = 1500;

const QUEM = {
  client: 'CLIENTE',
  ai: 'IA',
  agent: 'ATENDENTE',
  system: 'SISTEMA',
};

/**
 * Guia geral que o cliente MCP recebe ao conectar (instructions): como alterar
 * com seguranca e onde fica cada informacao.
 */
const INSTRUCOES = `MCP do CRM Maya (Chat): conversas, configuração da IA de atendimento e solicitações de cada restaurante.

ORDEM SEGURA PARA QUALQUER ALTERAÇÃO
1. Leia antes: ver_agente (prompt), listar_base_conhecimento, listar_regras, listar_ferramentas. Cada leitura traz a "versao" que a alteração exige.
2. Chame a ferramenta de alteração SEM aplicar: ela devolve a prévia (antes → depois) e nada é gravado. Mostre a prévia para aprovação.
3. Só depois da aprovação, repita a MESMA chamada com aplicar=true. Tudo fica no histórico e dá para voltar (restaurar_prompt; desfazer_alteracao).
4. Teste com simular_conversa antes de ligar a IA: roda o atendimento de verdade (consultas reais) sem executar ações nem enviar nada.

TESTE DE MODELOS (custo-benefício)
- listar_modelos mostra o modelo ativo do agente e os que podem ser testados (com a chave do fornecedor cadastrada), com preço por milhão de tokens.
- ANTES de testar um modelo diferente do ativo, pergunte ao André qual dos modelos que podem ser testados ele quer testar. Nunca escolha sozinho.
- simular_conversa com modelo=... usa esse modelo só na simulação: não altera o agente. Trocar o modelo ativo é só na plataforma (Provedores), pelo André.
- Compare modelos com a MESMA conversa (e repeticoes para ver se a resposta varia): qualidade das respostas, ferramentas certas, tempo e custo.

PROMPT DO AGENTE
- O modo (simples ou avançado) normalmente se escolhe na plataforma; ver_agente mostra qual está em uso. Trocar de modo pelo MCP só com aprovação explícita do André: alterar_campos com trocar_modo=true passa um agente do avançado (ou sem texto) para o modo simples; restaurar_prompt com trocar_modo=true volta para uma versão do outro modo. O texto que valia vai para o histórico.
- Modo simples (restaurantes): altere campo a campo com alterar_campos. Modo avançado (outros segmentos): altere o texto com alterar_prompt. A ferramenta do outro modo é recusada.
- Regras globais (iguais para todas as empresas do tipo: regras de conversa e roteiro das ferramentas): ver_regras_globais (só no modo super-admin; só leitura). Elas ficam no código e mudam numa versão nova do sistema: proponha a mudança ao André em vez de repetir a regra no prompt de cada casa.
- Antes de escrever, veja ver_o_que_a_ia_recebe: o sistema já manda regras fixas de WhatsApp (mensagens curtas, sem markdown, não inventar, idioma do cliente, despedida), o roteiro das ferramentas, as regras de encaminhamento, data, calendário e nome do cliente. Não repita isso no prompt.

PERSONALIDADE (o jeito de falar; restaurante e Comercial)
- Todo o jeito de falar fica na Personalidade (ver_personalidade / alterar_personalidade): tom de voz (formalidade), energia, "você" ou "o senhor", chamar pelo nome, tamanho das respostas, mensagens por resposta, terminar com pergunta, emojis, palavras proibidas, expressões da casa, exemplos de resposta, observações (texto livre opcional) e, no Comercial, postura e insistência. Não escreva jeito de falar no prompt.
- "Como hoje": o tom e o tamanho escolhidos antes na aba Prompt continuam valendo como estão até a empresa escolher outra opção na Personalidade (que vale por cima). Os campos tom e como_responde de alterar_campos são recusados no Maestro.
- A Personalidade vale só na IA da plataforma (Maestro). Agente no n8n: o tom continua nos campos tom e como_responde (alterar_campos).
- Observações: só jeito de falar. Preço, horário, regras e informação da casa vão na base de conhecimento.

ONDE FICA CADA INFORMAÇÃO
- Restaurante Reserve Maya: horários, turnos, regras e limites de reserva e eventos especiais (com reserva paga) vêm SÓ do Reserve Maya, em tempo real, pelas ferramentas. Nunca escreva isso no prompt nem na base de conhecimento (esses campos ficam bloqueados).
- Valor ou regra GERAL da casa, que vale sempre (taxa de rolha, couvert, taxa de serviço, consumação mínima, faixa de preço, entrada de sempre, pet, estacionamento): base de conhecimento (alterar_base_conhecimento). O campo precos do modo simples está saindo: não aceita valor novo (só "" para limpar).
- O que MUDA numa data, dia da semana ou período (rolha diferente no Natal, entrada de sexta, rodízio de feriado) e a programação do dia (atração, DJ, banda): Agenda da casa (alterar_agenda), não o prompt nem a base. Na data em que a Agenda tem regra para o assunto, vale a Agenda; sem regra, vale a base.
- Preço de prato e bebida: cardápio (link) ou base de conhecimento. Valor de evento com reserva paga (réveillon etc.): Reserve Maya. Valor de evento personalizado: nunca pela IA (equipe de eventos).
- Endereço: o Reserve Maya vale primeiro; se lá estiver vazio, a IA usa o campo endereco do prompt ou a base de conhecimento. Preencha aqui só se o Reserve Maya ainda não tiver (confira lá antes).
- Base de conhecimento: perguntas e respostas fixas da casa (pagamento, pet, estacionamento, rolha, capacidade de eventos...). É a do Chat; o FAQ do link de reservas é outro, do Reserve Maya.
- Saudação inicial, limitações, links e o jeito da casa (sobre_a_casa): campos do modo simples. Jeito de falar: Personalidade.
- Quando encaminhar para eventos personalizados ou para um atendente, o que perguntar antes e o que responder: regras de encaminhamento (listar_regras / alterar_regra), não o prompt.
- Reservas (criar, consultar, alterar, cancelar) e o calendário oficial (dias fechados e o motivo, horários, faixas, eventos especiais) não passam por este MCP: consulte e altere no MCP do Reserve Maya. Aqui fica só o que é do Chat.

AGENDA DA CASA (o que vale em cada data)
- Guarda só informação de atendimento por data: valor de entrada, rodízio, atração/DJ/banda, observação e assuntos próprios (Happy Hour, Almoço executivo...). NUNCA horário, vaga, dia fechado, reserva ou evento com reserva paga: isso é do Reserve Maya.
- Assunto (na tela "Assunto"; nas ferramentas, o campo "categoria"): cada assunto tem UMA resposta por dia. Dois serviços diferentes no mesmo dia (Almoço executivo de segunda a sexta e Happy Hour de segunda a quarta) vão em assuntos diferentes e se somam.
- Quando vale: tipo "data" (um dia), "periodo" (início e fim) ou "semanal" (dias da semana, com vigência opcional). No mesmo dia, por assunto: data > período > semanal.
- Choque (duas regras do mesmo assunto e do mesmo tipo no mesmo dia) é recusado. Se for OUTRO assunto: crie um assunto próprio com alterar_categoria_agenda (a recusa sugere o nome) e salve a regra nele. Se for o MESMO assunto: edite ou desative a regra que já existe. Pergunte ao André quando não estiver claro.
- Mudar só num dia: regra de data no mesmo assunto. Não vale num dia: regra de data com nao_vale=true. Voltar ao normal: remover essa regra de data.
- Texto para o cliente: só o valor ou a atração ("R$ 30,00 por pessoa", "DJ Fulano a partir das 21h"), um assunto por regra (atração numa, entrada em outra). A IA abre com uma frase dela e passa o texto completo e fiel, sem o rótulo do assunto. Nota interna: a IA lê, mas não conta ao cliente (nunca coloque nada que não pode vazar).
- Assuntos de fábrica: entrada ("Valor de Entrada": quanto se paga para entrar na casa, não é prato de entrada), rodizio, atracao, observacao. Todos podem ser renomeados (a chave fica); só os próprios podem ser apagados.
- Avisos: texto que parece dia fechado, horário, vaga, reserva ou pagamento antecipado (não muda o calendário: ajuste em reservemaya.com.br/login); atração com valor em reais; "toda semana" nos 7 dias sem período (regra geral: vai na base). A prévia mostra; para gravar com aviso, mostre ao André e repita com confirmar_avisos=true. Regra de toda semana ou de período vem com as próximas datas: confira com o André se batem com o que ele quis.
- Calendário do Reserve Maya (o oficial, no MCP do Reserve Maya): dia FECHADO lá fica só para consulta na Agenda, e programação nova nessa data é recusada já na prévia (abrir o dia é no Reserve Maya). Num dia fechado a IA diz que a casa estará fechada; num dia com evento especial, a IA informa o evento junto com a Agenda (consultar_agenda mostra os dois, como a IA recebe).
- Para a IA usar, ligue consultar_agenda em ligar_ferramentas. Para migrar uma tabela do NicoChat: todas as regras numa chamada de alterar_agenda (até 50), prévia, aprovação e aplicar. Confira com consultar_agenda o que a IA recebe numa data (já com o Reserve Maya, igual à IA).

MÓDULO DE AVALIAÇÃO (pós-visita)
- É outro fluxo (n8n), separado do atendimento: uma vez por dia, na hora do envio, ele procura quem visitou a casa, pede a nota e, se o cliente gostou, convida a avaliar no Google (quem e quando avaliar é decidido pelo fluxo). O prompt do agente, a Personalidade e a base de conhecimento NÃO valem nele.
- Os textos dele: saudação inicial, prompt de feedback, prompt de critério de resposta e resposta final, mais os links do Google e do TripAdvisor (ver_avaliacao / alterar_avaliacao).
- Ligar ou desligar o módulo é do super-admin, e hora do envio, conexão, espera e e-mails do resumo mudam na plataforma: não passam por aqui.
- Antes de propor mudança, veja o resultado: listar_avaliacoes (notas, comentários, elogios e reclamações) e ler_conversa numa avaliação.
- O critério precisa dizer que o link do Google/TripAdvisor NÃO vai para quem deu nota baixa; a prévia avisa quando isso falta.

EMPRESA DO TIPO COMERCIAL (SDR)
- ver_agente e listar_agentes mostram o tipo de negócio. Tudo o que está acima sobre Reserve Maya, cardápio e Agenda da casa vale só para restaurante: no Comercial a Agenda não existe (as ferramentas de agenda são recusadas).
- Prompt: como no restaurante, modo simples ou avançado (ver_agente mostra qual está em uso; o modo só se troca na plataforma). Modo simples: alterar_campos com os campos do Comercial (nome_ia, nome_empresa, saudacao_inicial, oferta, sobre_a_empresa, como_qualificar, objecoes, links, limitacoes, instrucoes_extras). Modo avançado: o texto livre (alterar_prompt; prompt_novo para o primeiro texto). O prompt cuida de quem a IA é e do que a empresa oferece; tom, tamanho, postura e insistência ficam na Personalidade; quando registrar, qualificar, encaminhar e transferir o sistema escreve sozinho no roteiro.
- Qualificação (ver_qualificacao / alterar_qualificacao): quando o lead vira oportunidade (e o que não conta), as perguntas de qualificação (obrigatórias travam o encaminhamento) e quando ele está fora do perfil, com a mensagem de despedida.
- Especialistas: regras do funil "eventos", que no Comercial se chama Oportunidades (quem recebe o lead qualificado; dados_a_coletar são os dados para o especialista, pedidos só depois da qualificação). O funil "atendimento" é o atendimento humano (pedido de atendente, cliente atual, outros assuntos).
- Etapas das Oportunidades: Em qualificação (IA) → Encaminhado (a IA entrega, o especialista assume) → Em contato (automático na 1ª resposta) → Proposta enviada → Ganho / Perdido (especialista). Fora do perfil: a IA ou a equipe.
- Ferramentas nativas do Comercial: buscar_conhecimento, transferir_para_humano e qualificar_leads (liga as 4 do funil juntas).
- Base de conhecimento: igual ao restaurante (produtos, planos, preços, condições, políticas).`;

/**
 * Monta um servidor MCP ja com as ferramentas registradas.
 *
 * Um servidor por requisicao (a rota e sem sessao): no modo super-admin,
 * `restaurante` guarda o restaurante escolhido para a chamada em curso.
 *
 * `admin` (so no modo super-admin): { token, podeAlterar, restauranteDe,
 * ondeApareceTelefone, listarRestaurantes }, de ./admin.ts.
 *
 * @param {{ base: string, chave?: string, admin?: object }} opcoes
 */
export function criarServidor({ base, chave, admin }) {
  const BASE = (base || '').replace(/\/+$/, '');
  const KEY = chave || '';
  let restaurante = null;
/**
 * Chamada a API do CRM.
 *
 * O erro devolvido ao cliente MCP e curto e sem corpo bruto: a resposta de erro
 * da API pode trazer detalhe interno, e isso iria parar no contexto do modelo.
 * Excecao: o `error` de 400/404/409, que e frase das nossas rotas (validacao,
 * conflito de versao) e diz o que corrigir.
 */
async function api(caminho, params = {}, { metodo = 'GET', corpo } = {}) {
  const url = new URL(`${BASE}${caminho}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  // Rede de seguranca: registrar() sempre escolhe antes de chamar a ferramenta.
  if (admin && !restaurante) throw new Error('Restaurante nao escolhido: informe restaurante_id.');

  const res = await fetch(url, {
    method: metodo,
    headers: {
      ...(admin
        ? { 'x-mcp-admin': admin.token, 'x-impersonate-company': restaurante.id }
        : { 'x-api-key': KEY }),
      Accept: 'application/json',
      ...(corpo ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(corpo ? { body: JSON.stringify(corpo) } : {}),
  });

  if (!res.ok) {
    let motivo =
      res.status === 401 || res.status === 403
        ? admin
          ? 'acesso recusado — confira MCP_ADMIN_TOKEN no servidor'
          : 'chave de API recusada — confira MAYA_API_KEY'
        : `a API respondeu ${res.status}`;
    // 422: "falta a chave da OpenAI" e afins da simulacao (frase nossa).
    if ([400, 403, 404, 409, 422].includes(res.status)) {
      const erro = await res.json().then((j) => j?.error).catch(() => null);
      if (typeof erro === 'string' && erro) motivo = erro.slice(0, 600);
    }
    throw new Error(`Falha em ${caminho}: ${motivo}`);
  }

  return res.json();
}

const texto = (valor) => ({ content: [{ type: 'text', text: valor }] });

/** Data curta em pt-BR; entrada pode vir nula. */
function data(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

const corta = (s, max) => (s.length > max ? `${s.slice(0, max)}… [cortado]` : s);

/** "2026-09-01" vira o comeco (ou o fim) daquele dia em Sao Paulo; ISO completo passa como esta. */
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const inicioDoDia = (v) => (v && DIA.test(v) ? `${v}T00:00:00-03:00` : v);
const fimDoDia = (v) => (v && DIA.test(v) ? `${v}T23:59:59.999-03:00` : v);

/** Valores dos argumentos numa linha: `date=2026-11-03, people=2`. */
function argsEmLinha(args) {
  if (!args || typeof args !== 'object') return '';
  return Object.entries(args)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ');
}

/** Um valor de configuracao pra leitura: texto entre aspas, lista, sim/nao. */
function valor(v, max = 2000) {
  if (v === null || v === undefined || v === '') return '(vazio)';
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (Array.isArray(v)) {
    return v.length
      ? v.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : `"${corta(String(x), 300)}"`)).join(', ')
      : '(nenhum)';
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return `"${corta(String(v), max)}"`;
}

/**
 * Antes/depois de uma alteracao (resposta de /api/mcp-config): criar mostra
 * o que entra, apagar o que sai, editar so o que muda.
 */
function linhasDaMudanca(r) {
  const a = r.antes || null;
  const d = r.depois || null;
  if (!a && d) return Object.entries(d).map(([k, v]) => `  ${k}: ${valor(v)}`);
  if (a && !d) return Object.entries(a).map(([k, v]) => `  ${k}: ${valor(v)}`);
  if (!a || !d) return [];
  const linhas = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(d)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(d[k])) continue;
    linhas.push(`  ${k}:\n    antes:  ${valor(a[k])}\n    depois: ${valor(d[k])}`);
  }
  return linhas;
}

const ENTIDADE = {
  faq: 'Base de conhecimento',
  regra: 'Regra de encaminhamento',
  ferramentas: 'Ferramentas nativas',
  agenda: 'Agenda da casa (regra)',
  agenda_categoria: 'Agenda da casa (categoria)',
  qualificacao: 'Qualificação do lead (Comercial)',
};
const ACAO = { criar: 'criar', editar: 'editar', apagar: 'apagar', desfazer: 'voltar ao que era antes' };

/** Texto da resposta de uma alteracao (previa ou aplicada). */
function relatorioDaAlteracao(r) {
  const linhas = linhasDaMudanca(r);
  const oQue = `${ENTIDADE[r.entidade] || r.entidade}: ${ACAO[r.acao] || r.acao}${r.id ? ` (id ${r.id})` : ''}`;
  if (r.simulado) {
    return [
      `PRÉVIA — nada foi gravado. ${oQue}.`,
      linhas.length ? linhas.join('\n') : '  (sem detalhes)',
      'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
    ].join('\n');
  }
  return [
    `Aplicado. ${oQue}.`,
    linhas.length ? linhas.join('\n') : null,
    r.versao ? `Versão nova: ${r.versao}` : null,
    // Uma volta nao se desfaz (o servidor recusa): para refazer, altera de novo.
    r.alteracaoId && r.acao !== 'desfazer' ? `Para desfazer: desfazer_alteracao com alteracao_id=${r.alteracaoId}.` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Mensagens e ferramentas que a IA usou, em ordem, numa transcricao so. Pra
 * auditar o prompt as duas importam: "nunca confirme sem a ferramenta" so se
 * confere vendo a chamada (e se ela deu certo) entre as mensagens.
 */
async function transcricao(conversaId, limite) {
  const [mensagens, ferramentas] = await Promise.all([
    api('/api/messages', { conversationId: conversaId, limit: limite }),
    // CRM antigo nao tem a rota: segue so com as mensagens.
    api('/api/conversations/ai-tool-calls', { conversationId: conversaId })
      .then((r) => (Array.isArray(r?.data) ? r.data : []))
      .catch(() => null),
  ]);
  if (!Array.isArray(mensagens) || mensagens.length === 0) return null;

  // A API devolve da mais nova pra mais velha; a leitura pede o contrario.
  const emOrdem = [...mensagens].reverse();
  const cortada = mensagens.length >= limite;
  const inicio = new Date(emOrdem[0].createdAt).getTime();

  const itens = emOrdem.map((m) => {
    const autor = QUEM[m.senderType] || m.senderType?.toUpperCase() || '?';
    const nome = m.sender?.fullName ? ` (${m.sender.fullName})` : '';
    const corpo = corta(m.messageText?.trim() || `[${m.messageType || 'midia'}]`, MAX_TEXTO_MENSAGEM);
    return { em: new Date(m.createdAt).getTime(), linha: `[${data(m.createdAt)}] ${autor}${nome}: ${corpo}` };
  });

  for (const f of ferramentas || []) {
    const em = new Date(f.createdAt).getTime();
    // Chamada de antes do trecho carregado so confunde.
    if (cortada && em < inicio) continue;
    const args = argsEmLinha(f.arguments);
    const resultado = f.ok
      ? 'ok'
      : `FALHOU — ${f.explicacao?.titulo || 'erro'}${f.explicacao?.motivo ? `: ${f.explicacao.motivo}` : ''}`;
    itens.push({
      em,
      linha: `[${data(f.createdAt)}] FERRAMENTA ${f.label || f.toolName}${args ? ` (${corta(args, 300)})` : ''} → ${resultado}`,
    });
  }
  // sort estavel: mensagem e ferramenta no mesmo instante mantem a ordem acima.
  itens.sort((a, b) => a.em - b.em);

  const aiEm = emOrdem.filter((m) => m.senderType === 'ai').map((m) => new Date(m.createdAt).getTime());
  return {
    linhas: itens.map((i) => i.linha),
    total: emOrdem.length,
    cortada,
    semFerramentas: ferramentas === null,
    respostasIa: aiEm.length,
    primeiraIa: aiEm.length ? aiEm[0] : null,
    ultimaIa: aiEm.length ? aiEm[aiEm.length - 1] : null,
  };
}

/** Conversas do cliente com esse telefone, da mais recente pra mais antiga. */
async function conversasDoTelefone(telefone) {
  const chave = chaveTelefone(telefone);
  if (chave.length < 8) throw new Error('Telefone curto demais: informe com DDD, ex: 62999197953.');
  // A busca da API e "contem": os 8 ultimos digitos pegam com e sem o 9; o
  // filtro abaixo descarta outro DDD com o mesmo final.
  const achadas = await api('/api/conversations', { search: chave.slice(-8), limit: 50 });
  const semDdd = chave.length < 10;
  return (Array.isArray(achadas) ? achadas : [])
    .filter((c) => {
      const t = chaveTelefone(c.client?.phone);
      return semDdd ? t.endsWith(chave) : t === chave;
    })
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

async function listarAgentes() {
  const r = await api('/api/ai-configurations/prompt');
  return Array.isArray(r?.data) ? r.data : [];
}

/** 'comercial' ou 'restaurante' (padrao). */
async function negocioDaEmpresa() {
  const r = await api('/api/comercial/qualificacao');
  return r?.tipo === 'comercial' ? 'comercial' : 'restaurante';
}

/** Agente pelo id; sem id, o unico do restaurante. */
async function resolverAgente(agenteId) {
  const agentes = await listarAgentes();
  if (agentes.length === 0) throw new Error('Nenhum agente de IA neste restaurante.');
  if (agenteId) {
    const a = agentes.find((x) => x.id === agenteId);
    if (!a) throw new Error('agente_id nao e de nenhum agente deste restaurante. Use listar_agentes.');
    return a;
  }
  if (agentes.length === 1) return agentes[0];
  throw new Error(
    `Este restaurante tem ${agentes.length} agentes; informe agente_id:\n` +
      agentes.map((a) => `- ${a.id}: ${a.nome} (${a.conexoes.map((c) => c.nome).join(', ') || 'sem conexao'})`).join('\n')
  );
}

/**
 * Qual versao do prompt valia num instante: 0 = a atual, N = a anterior N
 * (mesma numeracao de ver_prompt). Historico vem da mais recente pra mais antiga.
 */
function versaoEm(historico, instante) {
  return historico.filter((v) => new Date(v.trocadoEm).getTime() > instante).length;
}

const ORIGEM = { tela: 'pela tela do CRM', api: 'pela API', mcp: 'pelo MCP' };

const MODO = {
  simples: 'SIMPLES (formulário da plataforma) → altere com alterar_campos',
  avancado: 'AVANÇADO (texto livre) → altere com alterar_prompt',
  nenhum: 'NENHUM (nada salvo; a IA usa um texto padrão curto) → escolha e salve o modo na plataforma antes de alterar por aqui',
};

const TIPO = { reserve_maya: 'Restaurante Reserve Maya', personalizado: 'Personalizado' };

/** Tipo de negocio da empresa, como a API devolve (negocio / negocioRotulo). */
function negocioEmLinha(a) {
  return a.negocioRotulo || (a.negocio === 'comercial' ? 'Comercial (SDR)' : 'Restaurante');
}

/** Modo do prompt na leitura: no Comercial so o texto livre vale. */
function modoEmLinha(a) {
  if (a.negocio === 'comercial') {
    return a.modo === 'nenhum'
      ? 'NENHUM texto salvo → escreva o primeiro com alterar_prompt (prompt_novo)'
      : 'TEXTO LIVRE (Comercial) → altere com alterar_prompt';
  }
  return MODO[a.modo] || a.modo;
}

/** Situacao da IA numa linha: ligada para todos, so para numeros de teste ou desligada. */
function situacaoIa(a) {
  if (!a.ativo) return 'IA DESLIGADA';
  return a.numerosDeTeste?.length ? `IA ligada só para os números de teste: ${a.numerosDeTeste.join(', ')}` : 'IA ligada para todos';
}

function conexoesEmLinha(a) {
  return (
    a.conexoes
      .map((c) => `${c.nome}${c.telefone ? ` (${c.telefone})` : ''}${c.idReserveMaya ? ` — ID Reserve Maya: ${c.idReserveMaya}` : ''}`)
      .join('; ') || 'nenhuma — não atende ninguém'
  );
}

  const server = new McpServer(
    { name: admin ? 'maya-crm-admin' : 'maya-crm', version: '1.3.0' },
    { instructions: INSTRUCOES }
  );

const nomeRestaurante = (r) => `${r.nome} (${r.id})`;

/**
 * Super-admin: de qual restaurante e esta chamada. Ordem: restaurante_id
 * explicito > dono do agente/conversa > restaurante onde o telefone e cliente.
 */
async function escolherRestaurante(args) {
  if (args.restaurante_id) {
    const r = await admin.restauranteDe({ restauranteId: args.restaurante_id });
    if (!r) throw new Error('restaurante_id nao existe. Use listar_restaurantes ou buscar_telefone.');
    return r;
  }
  const porId = await admin.restauranteDe({ agenteId: args.agente_id, conversaId: args.conversa_id });
  if (porId) return porId;
  if (args.telefone) {
    const onde = await admin.ondeApareceTelefone(args.telefone);
    const porRestaurante = new Map(onde.clientes.map((c) => [c.restaurante.id, c.restaurante]));
    if (porRestaurante.size === 1) return [...porRestaurante.values()][0];
    if (porRestaurante.size === 0) {
      throw new Error(`O telefone ${args.telefone} nao e cliente de nenhum restaurante. Use buscar_telefone pra ver onde ele aparece.`);
    }
    throw new Error(
      `O telefone ${args.telefone} e cliente de ${porRestaurante.size} restaurantes; repita com restaurante_id:\n` +
        [...porRestaurante.values()].map((r) => `- ${nomeRestaurante(r)}`).join('\n')
    );
  }
  throw new Error('Informe restaurante_id (listar_restaurantes ou buscar_telefone) ou o telefone do cliente.');
}

/**
 * registerTool com o modo super-admin: acrescenta `restaurante_id`, escolhe o
 * restaurante antes de rodar e diz qual foi no topo da resposta. Ferramenta
 * que escreve some com o token de leitura. `soAdmin`: so existe no modo
 * super-admin (a chave de API do restaurante nao altera essa configuracao).
 */
function registrar(nome, definicao, executar, { escreve = false, soAdmin = false } = {}) {
  if (!admin) {
    if (soAdmin) return;
    return server.registerTool(nome, definicao, executar);
  }
  if (escreve && !admin.podeAlterar) return;
  const inputSchema = {
    restaurante_id: z.string().uuid().optional()
      .describe('Restaurante (listar_restaurantes / buscar_telefone). Dispensavel se vier agente_id, conversa_id ou o telefone do cliente.'),
    ...definicao.inputSchema,
  };
  server.registerTool(nome, { ...definicao, inputSchema }, async (args, extra) => {
    restaurante = await escolherRestaurante(args);
    const r = await executar(args, extra);
    return {
      ...r,
      content: [{ type: 'text', text: `Restaurante: ${nomeRestaurante(restaurante)}` }, ...(r.content || [])],
    };
  });
}

/** Parametro comum das ferramentas que escrevem. */
const APLICAR = z.boolean().optional()
  .describe('false/omitido = só a prévia (nada é gravado). true = grava. Aplique só depois de mostrar a prévia e ter aprovação.');
const MOTIVO = z.string().min(3).max(300)
  .describe('Por que esta mudança (fica no histórico). Ex.: "Casa Brisa: limitações vindas do prompt do NicoChat".');

// ─── Conversas ───────────────────────────────────────────────

registrar(
  'listar_conversas',
  {
    title: 'Listar conversas',
    description:
      'Lista conversas do restaurante, da mais recente pra mais antiga. Devolve id, cliente, ' +
      'status, canal e a ultima mensagem — sem o historico completo. Use `ler_conversa` ' +
      'para abrir uma delas. Filtre por periodo para estudar uma safra especifica.',
    inputSchema: {
      status: z.enum(['active', 'pending', 'closed']).optional()
        .describe('Situacao da conversa.'),
      desde: z.string().optional()
        .describe('Data inicial (AAAA-MM-DD = desde o comeco do dia em Sao Paulo, ou ISO completo). Filtra pelo inicio da conversa.'),
      ate: z.string().optional().describe('Data final (AAAA-MM-DD = ate o fim do dia em Sao Paulo, ou ISO completo).'),
      limite: z.number().int().min(1).max(MAX_CONVERSAS).optional()
        .describe(`Quantas conversas trazer (padrao 25, maximo ${MAX_CONVERSAS}).`),
      pular: z.number().int().min(0).optional().describe('Quantas pular, para paginar.'),
      conexao_id: z.string().uuid().optional()
        .describe('So as conversas de uma conexao (WhatsApp); ids em listar_agentes.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ status, desde, ate, limite, pular, conexao_id }) => {
    const conversas = await api('/api/conversations', {
      status,
      inboxId: conexao_id,
      startDate: inicioDoDia(desde),
      endDate: fimDoDia(ate),
      limit: limite ?? 25,
      offset: pular ?? 0,
    });

    if (!Array.isArray(conversas) || conversas.length === 0) {
      return texto('Nenhuma conversa encontrada com esses filtros.');
    }

    const linhas = conversas.map((c) => {
      const cliente = [c.client?.firstName, c.client?.lastName].filter(Boolean).join(' ').trim();
      const ultima = c.messages?.[0];
      const previa = (ultima?.messageText || '').replace(/\s+/g, ' ').slice(0, 90);
      return [
        `- id: ${c.id}`,
        `  cliente: ${cliente || 'sem nome'} (${c.client?.phone || 'sem telefone'})`,
        // Conversa antiga do webhook ficou sem startedAt: a criacao e o inicio.
        `  status: ${c.status} | iniciada: ${data(c.startedAt || c.createdAt)}`,
        `  canal: ${c.inbox?.displayName || c.channel || '—'}`,
        `  departamento: ${c.department?.name || 'Triagem'}`,
        previa ? `  ultima: "${previa}"` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });

    return texto(`${conversas.length} conversa(s):\n\n${linhas.join('\n\n')}`);
  }
);

registrar(
  'ler_conversa',
  {
    title: 'Ler conversa',
    description:
      'Transcricao de uma conversa, em ordem cronologica, com quem falou cada mensagem ' +
      '(cliente, IA, atendente ou sistema) e as ferramentas que a IA usou no meio ' +
      '(reserva, consulta de horarios, transferencia...), com o resultado de cada uma. ' +
      'Aceita o id da conversa ou o telefone do cliente (traz a conversa mais recente dele). ' +
      'Pra saber onde a IA fugiu do prompt, prefira auditar_conversas com o telefone: ja traz o prompt junto.',
    inputSchema: {
      conversa_id: z.string().uuid().optional().describe('id da conversa, obtido em listar_conversas.'),
      telefone: z.string().optional()
        .describe('Telefone do cliente com DDD, ex: 62999197953 (com ou sem 55, com ou sem o 9).'),
      limite: z.number().int().min(1).max(MAX_MENSAGENS).optional()
        .describe(`Quantas mensagens trazer (padrao 80, maximo ${MAX_MENSAGENS}).`),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ conversa_id, telefone, limite }) => {
    if (!conversa_id && !telefone) throw new Error('Informe conversa_id ou telefone.');

    let id = conversa_id;
    let outras = [];
    if (!id) {
      const doCliente = await conversasDoTelefone(telefone);
      if (doCliente.length === 0) return texto(`Nenhuma conversa com o telefone ${telefone} neste restaurante.`);
      id = doCliente[0].id;
      outras = doCliente.slice(1);
    }

    const t = await transcricao(id, limite ?? 80);
    if (!t) return texto('Conversa sem mensagens (ou id inexistente neste restaurante).');

    const avisos = [
      outras.length
        ? `(Este cliente tem mais ${outras.length} conversa(s): ` +
          `${outras.map((c) => `${c.id} de ${data(c.startedAt || c.createdAt)}`).join(', ')}. Use conversa_id pra abrir.)`
        : null,
      t.cortada ? '(Atingiu o limite — ha mensagens mais antigas. Aumente `limite` para ver o resto.)' : null,
      t.semFerramentas ? '(Nao deu pra carregar as ferramentas usadas pela IA: so as mensagens.)' : null,
    ].filter(Boolean);

    return texto(
      `Conversa ${id} — ${t.total} mensagem(ns):\n\n${t.linhas.join('\n')}` +
        `${avisos.length ? `\n\n${avisos.join('\n')}` : ''}`
    );
  }
);

// ─── Funil ───────────────────────────────────────────────────

registrar(
  'listar_etapas_funil',
  {
    title: 'Listar etapas do funil',
    description:
      'Etapas do funil de vendas configuradas hoje, na ordem. Consulte antes de propor ' +
      'mudancas: o objetivo e ajustar o que existe, nao desenhar do zero por cima.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const etapas = await api('/api/funnel-stages');

    if (!Array.isArray(etapas) || etapas.length === 0) {
      return texto('Nenhuma etapa de funil configurada neste restaurante.');
    }

    const linhas = etapas.map(
      (e, i) =>
        `${i + 1}. ${e.name}${e.isDefault ? ' (entrada)' : ''}${e.isFinal ? ' (final)' : ''}` +
        `${e.description ? ` — ${e.description}` : ''}`
    );

    return texto(`${etapas.length} etapa(s):\n\n${linhas.join('\n')}`);
  }
);

registrar(
  'listar_clientes_por_etapa',
  {
    title: 'Distribuicao dos clientes no funil',
    description:
      'Quantos clientes estao em cada etapa do funil hoje. Mostra onde a base empilha — ' +
      'etapa cheia sem saida costuma ser etapa mal definida.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const [clientes, etapas] = await Promise.all([
      api('/api/clients'),
      api('/api/funnel-stages'),
    ]);

    if (!Array.isArray(clientes) || clientes.length === 0) {
      return texto('Nenhum cliente cadastrado neste restaurante.');
    }

    const nomePorId = new Map((etapas || []).map((e) => [e.id, e.name]));
    const contagem = new Map();
    for (const c of clientes) {
      // No schema o campo e `stageId` (coluna stage_id), nao `funnelStageId`.
      const chave = c.stageId ? nomePorId.get(c.stageId) || 'Etapa removida' : 'Sem etapa';
      contagem.set(chave, (contagem.get(chave) || 0) + 1);
    }

    const linhas = Array.from(contagem.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([nome, total]) => `- ${nome}: ${total}`);

    return texto(`${clientes.length} cliente(s) no total:\n\n${linhas.join('\n')}`);
  }
);

// ─── Agente de IA ────────────────────────────────────────────

registrar(
  'listar_agentes',
  {
    title: 'Listar agentes de IA',
    description:
      'Agentes de IA da empresa: id, conexoes (WhatsApp) com o ID do Reserve Maya de cada ' +
      'uma, se a IA esta ligada (para todos ou so numeros de teste), motor (maestro = motor do ' +
      'CRM, n8n = fluxo externo), tipo de negocio (Restaurante ou Comercial/SDR), tipo do agente ' +
      'e o modo do prompt em uso. Ponto de partida pra ver_agente, ver_prompt e auditar_conversas.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const agentes = await listarAgentes();
    if (agentes.length === 0) return texto('Nenhum agente de IA neste restaurante.');

    const linhas = agentes.map((a) =>
      [
        `- id: ${a.id}`,
        `  nome: ${a.nome} | motor: ${a.motor} | ${situacaoIa(a)}`,
        `  tipo de negócio: ${negocioEmLinha(a)} | tipo: ${TIPO[a.tipo] || a.tipo} | modo do prompt: ${modoEmLinha(a)}`,
        `  conexoes: ${conexoesEmLinha(a)}`,
        `  prompt: ${a.tamanho} caracteres | ${a.valeDesde ? `alterado em ${data(a.valeDesde)}` : 'sem troca registrada'}`,
      ].join('\n')
    );
    return texto(`${agentes.length} agente(s):\n\n${linhas.join('\n\n')}`);
  }
);

registrar(
  'ver_agente',
  {
    title: 'Ver configuração do agente',
    description:
      'Configuração do agente de IA por partes: tipo de negócio da empresa (Restaurante ou ' +
      'Comercial/SDR), modo do prompt em uso (e com qual ferramenta se altera), tipo (Reserve ' +
      'Maya ou personalizado), ID do Reserve Maya de cada conexão, ' +
      'motor, modelo, temperatura, se a IA está ligada e, no modo simples, cada campo com o ' +
      'valor atual, para que serve e o limite de tamanho. Traz a "versao" que alterar_campos ' +
      'exige. Comece por aqui antes de propor mudança no prompt.',
    inputSchema: {
      agente_id: z.string().uuid().optional()
        .describe('id do agente (listar_agentes). Opcional se o restaurante tiver um so.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id }) => {
    const agente = await resolverAgente(agente_id);
    const p = await api('/api/ai-configurations/prompt', { id: agente.id });

    const cabecalho = [
      `Agente "${p.nome}" (${p.id}) | motor: ${p.motor} | ${situacaoIa(p)}`,
      `Modelo: ${p.modelo}${p.temperatura !== null && p.temperatura !== undefined ? ` | temperatura: ${p.temperatura}` : ''}`,
      `Tipo de negócio: ${negocioEmLinha(p)}`,
      `Tipo: ${TIPO[p.tipo] || p.tipo} — ${p.tipoExplicado}`,
      `Conexões: ${conexoesEmLinha(p)}`,
      `MODO EM USO: ${modoEmLinha(p)}`,
      `Versão do prompt: ${p.versao} | ${p.tamanho} caracteres | ${p.valeDesde ? `vale desde ${data(p.valeDesde)}` : 'sem troca registrada'}`,
      p.motor !== 'maestro'
        ? 'Atenção: este agente responde pelo n8n, que monta o próprio prompt no fluxo. Os campos abaixo valem para o Maestro.'
        : null,
    ].filter(Boolean);

    if (p.negocio === 'comercial' && p.modo !== 'simples') {
      return texto(
        `${cabecalho.join('\n')}\n\n` +
          (p.modo === 'avancado'
            ? 'Empresa Comercial (SDR) no modo avançado: o texto livre está em ver_prompt (alterar_prompt). Os campos do modo simples não valem enquanto o avançado estiver em uso. '
            : 'Empresa Comercial (SDR) sem texto salvo: escreva o primeiro com alterar_prompt (prompt_novo) ou peça para preencher o modo simples na plataforma. ') +
          'Quando qualificar e encaminhar: ver_qualificacao e listar_regras (funil Oportunidades). Jeito de falar: ver_personalidade. ' +
          'Antes de escrever, veja ver_o_que_a_ia_recebe para não repetir o que o sistema já manda.'
      );
    }

    if (p.modo !== 'simples') {
      return texto(
        `${cabecalho.join('\n')}\n\n` +
          (p.modo === 'avancado'
            ? 'O texto livre está em ver_prompt. Os campos do modo simples não valem enquanto o modo avançado estiver em uso.'
            : 'Nada salvo ainda. Peça para escolher e salvar o modo na aba Prompt da plataforma.')
      );
    }

    const FONTE = {
      reserve_maya: 'fonte: SÓ o Reserve Maya, em tempo real (campo bloqueado; deixe em branco)',
      reserve_maya_primeiro:
        'fonte: o Reserve Maya vale primeiro; este campo só é usado quando lá estiver vazio',
      prompt: null,
    };
    const campos = p.campos.map((c) => {
      const regra = c.bloqueado
        ? 'BLOQUEADO'
        : c.opcoes
          ? `opções: ${c.opcoes.map((o) => `${o.valor} (${o.rotulo}: ${o.descricao})`).join(' | ')}`
          : `até ${c.max} caracteres`;
      return [
        `- ${c.nome} — ${c.rotulo} [${regra}]`,
        `  para que serve: ${c.paraQueServe}`,
        FONTE[c.fonte] ? `  ${FONTE[c.fonte]}` : null,
        c.nota ? `  observação: ${c.nota}` : null,
        `  valor atual: ${valor(c.valor, 4000)}`,
      ]
        .filter(Boolean)
        .join('\n');
    });

    return texto(
      `${cabecalho.join('\n')}\n\nCampos do modo simples (nome para alterar_campos):\n${campos.join('\n')}\n\n` +
        'Para alterar: alterar_campos com agente_id, versao, motivo e só os campos que mudam. ' +
        'Antes de escrever, veja ver_o_que_a_ia_recebe para não repetir o que o sistema já manda.'
    );
  }
);

registrar(
  'ver_o_que_a_ia_recebe',
  {
    title: 'Ver o que a IA recebe',
    description:
      'O prompt inteiro que o motor Maestro monta, nas 4 partes e na ordem em que a IA recebe: ' +
      '1) texto do agente (o que se altera), 2) regras fixas de WhatsApp, 3) roteiro das ' +
      'ferramentas ligadas e das regras de encaminhamento, 4) contexto (data, calendário, ' +
      'cliente). Use antes de alterar o prompt, para não repetir o que o sistema já manda.',
    inputSchema: {
      agente_id: z.string().uuid().optional()
        .describe('id do agente (listar_agentes). Opcional se o restaurante tiver um so.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id }) => {
    const agente = await resolverAgente(agente_id);
    const p = await api('/api/ai-configurations/prompt', { id: agente.id, partes: 1 });
    const partes = p.partes || {};
    const secao = (titulo, origem, corpo) => `════ ${titulo} ════\n(${origem})\n${corpo?.trim() || '(vazio)'}`;
    return texto(
      [
        `Agente "${p.nome}" | motor: ${p.motor}${p.motor !== 'maestro' ? ' — este agente responde pelo n8n (que segue com o roteiro e os textos da Agenda da v1.77); abaixo está o que o Maestro mandaria' : ''}`,
        secao('1. TEXTO DO AGENTE', `vem da aba Prompt (modo em uso: ${p.modo}); é a única parte que se altera`, partes.agente),
        secao('2. REGRAS DE CONVERSA NO WHATSAPP', 'fixas do sistema, iguais para todo agente: não repita no prompt', partes.regras),
        secao('3. FERRAMENTAS E ENCAMINHAMENTOS', 'montado sozinho das ferramentas ligadas e das regras de encaminhamento', partes.ferramentas),
        secao('4. CONTEXTO DO ATENDIMENTO', 'preenchido a cada conversa; aqui, exemplo de primeira resposta', partes.contexto),
        p.negocio === 'comercial'
          ? 'DADOS QUE ENTRAM SOZINHOS a cada conversa: data e hora atuais (São Paulo), calendário dos próximos 60 dias, ' +
            'primeiro nome do lead, se é a primeira resposta (decide a saudação) e o código da conversa. O telefone do ' +
            'lead não entra no texto: vai direto para as ferramentas. Dúvidas sobre a empresa: base de conhecimento. ' +
            'Quando registrar o interesse, qualificar, encaminhar ao especialista e transferir: o roteiro da parte 3, ' +
            'montado da qualificação (ver_qualificacao) e das regras (listar_regras).'
          : 'DADOS QUE ENTRAM SOZINHOS a cada conversa: data e hora atuais (São Paulo), calendário dos próximos 60 dias, ' +
            'primeiro nome do cliente, se é a primeira resposta (decide a saudação) e o código da conversa. O telefone do ' +
            'cliente não entra no texto: vai direto para as ferramentas de reserva. Horários, turnos, limites e eventos ' +
            'do Reserve Maya são consultados na hora, pelas ferramentas. Endereço: a IA consulta o Reserve Maya primeiro e, ' +
            'se não vier, usa o texto do agente ou a base. Preços gerais da casa: base de conhecimento; o que muda por ' +
            'data: Agenda da casa; o Reserve Maya informa só valores de eventos especiais.',
      ].join('\n\n')
    );
  }
);

registrar(
  'ver_prompt',
  {
    title: 'Ver prompt do agente',
    description:
      'Prompt do agente de IA (o texto que vai na parte 1), com o modo em uso, a marca de ' +
      'versao exigida para alterar e o historico de trocas (quando, por onde, por que). ' +
      'Com versao_anterior=N mostra o texto que valia antes da troca N.',
    inputSchema: {
      agente_id: z.string().uuid().optional()
        .describe('id do agente (listar_agentes). Opcional se o restaurante tiver um so.'),
      versao_anterior: z.number().int().min(1).max(10).optional()
        .describe('Mostrar a versao anterior N (1 = a que valia antes da ultima troca).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id, versao_anterior }) => {
    const agente = await resolverAgente(agente_id);
    const p = await api('/api/ai-configurations/prompt', { id: agente.id, anterior: versao_anterior });

    const historico = p.historico.length
      ? p.historico
          .map(
            (v) =>
              `  ${v.numero}. valia ${v.valiaDesde ? `de ${data(v.valiaDesde)} ` : ''}ate ${data(v.trocadoEm)}, ` +
              `trocado ${ORIGEM[v.origem] || v.origem}${v.motivo ? ` — "${v.motivo}"` : ''} (${v.tamanho} caracteres` +
              `${v.doModoSimples ? ', do modo simples' : ''})`
          )
          .join('\n')
      : '  (nenhuma troca registrada ainda)';

    const cabecalho = [
      `Agente "${p.nome}" (${p.id})${p.ativo ? '' : ' — DESATIVADO'} | motor: ${p.motor}`,
      `Conexoes: ${conexoesEmLinha(p)}`,
      `Tipo de negócio: ${negocioEmLinha(p)}`,
      `MODO EM USO: ${modoEmLinha(p)}`,
      `Versao atual: ${p.versao} | ${p.tamanho} caracteres | ${p.valeDesde ? `vale desde ${data(p.valeDesde)}` : 'sem troca registrada'}`,
      p.motor === 'maestro'
        ? 'O motor maestro soma a este texto regras fixas e o roteiro das ferramentas ligadas (ver_o_que_a_ia_recebe).'
        : null,
      `Historico:\n${historico}`,
    ].filter(Boolean);

    if (p.anterior) {
      return texto(
        `${cabecalho.join('\n')}\n\n════ VERSAO ANTERIOR ${p.anterior.numero} ════\n${p.anterior.prompt}\n════ FIM ════\n\n` +
          `Pra voltar a ela: restaurar_prompt com voltar_para=${p.anterior.numero} e versao=${p.versao}.`
      );
    }
    return texto(`${cabecalho.join('\n')}\n\n════ PROMPT ATUAL ════\n${p.prompt}\n════ FIM DO PROMPT ════`);
  }
);

registrar(
  'auditar_conversas',
  {
    title: 'Auditar conversas contra o prompt',
    description:
      'Junta o prompt do agente e as conversas mais recentes em que a IA respondeu ' +
      '(mensagens + ferramentas usadas), pra conferir se a IA segue o prompt. Como auditar: ' +
      'separe o prompt em regras/instrucoes concretas; pra cada uma, diga se foi cumprida, ' +
      'quebrada ou nao se aplicou, citando conversa e horario como prova; aponte tambem o ' +
      'que a IA fez que o prompt nao cobre e trechos do prompt ambiguos ou conflitantes. ' +
      'Conversa marcada com versao anterior deve ser julgada contra aquela versao (ver_prompt). ' +
      'Com telefone, audita so as conversas daquele cliente (e acha o agente pela conexao). ' +
      'Proponha ajustes, mas so altere (alterar_campos ou alterar_prompt, conforme o modo) depois do usuario aprovar.',
    inputSchema: {
      telefone: z.string().optional()
        .describe('So as conversas deste cliente. Com DDD, ex: 62999197953 (com ou sem 55, com ou sem o 9).'),
      agente_id: z.string().uuid().optional()
        .describe('id do agente (listar_agentes). Opcional se o restaurante tiver um so ou se vier telefone.'),
      desde: z.string().optional().describe('Data inicial (AAAA-MM-DD ou ISO). Filtra pelo inicio da conversa.'),
      ate: z.string().optional().describe('Data final (AAAA-MM-DD ou ISO).'),
      quantidade: z.number().int().min(1).max(MAX_AUDITADAS).optional()
        .describe(`Quantas conversas com resposta da IA (padrao 6, maximo ${MAX_AUDITADAS}).`),
      mensagens_por_conversa: z.number().int().min(10).max(MAX_MENSAGENS).optional()
        .describe('Mensagens mais recentes de cada conversa (padrao 60).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ telefone, agente_id, desde, ate, quantidade, mensagens_por_conversa }) => {
    const alvo = quantidade ?? 6;
    const limiteMsgs = mensagens_por_conversa ?? 60;

    // Com telefone: as conversas do cliente decidem o agente (o da conexao
    // onde ele falou por ultimo), salvo agente_id explicito.
    let doCliente = null;
    let agente;
    if (telefone) {
      doCliente = await conversasDoTelefone(telefone);
      if (doCliente.length === 0) return texto(`Nenhuma conversa com o telefone ${telefone} neste restaurante.`);
      if (agente_id) {
        agente = await resolverAgente(agente_id);
      } else {
        const conexao = doCliente[0].inbox;
        agente = (await listarAgentes()).find((a) => a.conexoes.some((c) => c.id === conexao?.id));
        if (!agente) {
          return texto(
            `A conversa mais recente de ${telefone} e da conexao "${conexao?.displayName || '—'}", ` +
              'que nao tem agente de IA ligado: nao ha prompt pra comparar.'
          );
        }
      }
    } else {
      agente = await resolverAgente(agente_id);
    }

    const p = await api('/api/ai-configurations/prompt', { id: agente.id });
    if (p.conexoes.length === 0) {
      return texto(`O agente "${p.nome}" nao esta ligado a nenhuma conexao: nao ha conversa dele pra auditar.`);
    }
    const nomeConexao = new Map(p.conexoes.map((c) => [c.id, c.nome]));

    // Conversa sem resposta da IA (atendente assumiu, cliente sumiu) nao serve:
    // busca o triplo e filtra lendo.
    let candidatas;
    if (doCliente) {
      candidatas = doCliente.filter((c) => nomeConexao.has(c.inbox?.id));
    } else {
      const listas = await Promise.all(
        p.conexoes.map((c) =>
          api('/api/conversations', {
            inboxId: c.id,
            startDate: inicioDoDia(desde),
            endDate: fimDoDia(ate),
            limit: Math.min(alvo * 3, MAX_CONVERSAS),
          })
        )
      );
      candidatas = listas
        .flatMap((l) => (Array.isArray(l) ? l : []))
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }
    candidatas = candidatas.slice(0, alvo * 3);

    const auditadas = [];
    for (let i = 0; i < candidatas.length && auditadas.length < alvo; i += 4) {
      const lote = candidatas.slice(i, i + 4);
      const lidas = await Promise.all(lote.map((c) => transcricao(c.id, limiteMsgs).catch(() => null)));
      lote.forEach((c, j) => {
        if (lidas[j]?.respostasIa && auditadas.length < alvo) auditadas.push({ c, t: lidas[j] });
      });
    }

    const cabecalho = [
      `AUDITORIA — agente "${p.nome}" | motor: ${p.motor} | conexoes: ${p.conexoes.map((c) => c.nome).join(', ')}`,
      `Prompt atual: versao ${p.versao}, ${p.tamanho} caracteres, modo ${p.modo}, ` +
        `${p.valeDesde ? `vale desde ${data(p.valeDesde)}` : 'sem troca registrada'}.`,
      p.motor === 'maestro'
        ? 'Alem do prompt, o motor maestro manda regras fixas (mensagens curtas, sem markdown, uma pergunta por vez, ' +
          'nao inventar, nao dizer que fez sem a ferramenta confirmar, idioma do cliente) e o roteiro das ferramentas e ' +
          'das regras de encaminhamento: nao culpe o prompt por elas (ver_o_que_a_ia_recebe).'
        : null,
      `${auditadas.length} conversa(s) com resposta da IA (de ${candidatas.length} olhada(s)).`,
    ].filter(Boolean);

    if (auditadas.length === 0) {
      return texto(`${cabecalho.join('\n')}\n\nNenhuma conversa com resposta da IA nesse periodo.`);
    }

    let saida = `${cabecalho.join('\n')}\n\n════ PROMPT ATUAL ════\n${p.prompt}\n════ FIM DO PROMPT ════`;
    let cortadas = 0;

    auditadas.forEach(({ c, t }, i) => {
      const cliente = [c.client?.firstName, c.client?.lastName].filter(Boolean).join(' ').trim() || 'sem nome';
      const vIni = versaoEm(p.historico, t.primeiraIa);
      const vFim = versaoEm(p.historico, t.ultimaIa);
      const versao =
        vIni === 0
          ? null
          : vIni === vFim
            ? `(Prompt que valia: versao anterior ${vIni} — veja ver_prompt com versao_anterior=${vIni}.)`
            : `(O prompt mudou no meio desta conversa: comecou na versao anterior ${vIni}` +
              `${vFim === 0 ? ' e terminou na atual' : ` e terminou na anterior ${vFim}`}.)`;
      const bloco = [
        `── Conversa ${i + 1}/${auditadas.length} | id ${c.id} | cliente: ${cliente} | ` +
          `conexao: ${nomeConexao.get(c.inbox?.id) || c.inbox?.displayName || '—'} | status: ${c.status} ──`,
        versao,
        t.cortada ? `(So as ${t.total} mensagens mais recentes; ler_conversa traz mais.)` : null,
        t.semFerramentas ? '(Ferramentas indisponiveis: so as mensagens.)' : null,
        ...t.linhas,
      ]
        .filter(Boolean)
        .join('\n');

      if (saida.length + bloco.length > MAX_SAIDA) {
        cortadas++;
        return;
      }
      saida += `\n\n${bloco}`;
    });

    if (cortadas) {
      saida += `\n\n(${cortadas} conversa(s) ficaram de fora pelo tamanho. Diminua mensagens_por_conversa ou use ler_conversa.)`;
    }
    return texto(saida);
  }
);

registrar(
  'alterar_campos',
  {
    title: 'Alterar campos do modo simples',
    description:
      'ALTERA o prompt de um agente no MODO SIMPLES, campo a campo (o texto da IA é gerado de ' +
      'novo, igual quando se salva pela plataforma). Restaurante e Comercial têm campos próprios ' +
      '(ver_agente lista os do agente; o campo do outro tipo é recusado). Só funciona com o modo simples em uso ' +
      '(ver_agente); no avançado use alterar_prompt. Mande só os campos que mudam. Sem ' +
      'aplicar=true devolve a prévia (antes → depois) e nada é gravado. Em restaurante Reserve ' +
      'Maya, horario_funcionamento e horarios_reserva ficam bloqueados (vêm só do sistema de ' +
      'reservas). precos está saindo: não aceita valor novo (valores gerais da casa vão em ' +
      'alterar_base_conhecimento; o que muda numa data, em alterar_agenda); mande "" para limpar. ' +
      'endereco: o Reserve Maya vale primeiro, preencha só se lá não tiver. O texto anterior vai ' +
      'para o histórico (restaurar_prompt volta).',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
      versao: z.string().describe('Versão do prompt lida em ver_agente (ex.: 3f9a1c0b7d2e).'),
      motivo: MOTIVO,
      campos: z
        .object({
          nome_ia: z.string().optional().describe('Como a IA se apresenta.'),
          nome_restaurante: z.string().optional().describe('Nome da casa, como o cliente conhece.'),
          tom: z.enum(['amigavel', 'formal', 'descontraido']).optional()
            .describe('SÓ agente no n8n. Na IA da plataforma (Maestro) é recusado: o jeito de falar fica em alterar_personalidade.'),
          como_responde: z.enum(['objetivo', 'equilibrado', 'detalhado']).optional()
            .describe('SÓ agente no n8n (objetivo, equilibrado, detalhado). No Maestro é recusado: tamanho das respostas em alterar_personalidade.'),
          saudacao_inicial: z.string().optional()
            .describe('Texto da primeira resposta da conversa, do jeito que vai. {nome} = primeiro nome do cliente; {resposta} = onde entra a resposta ao que ele perguntou.'),
          endereco: z.string().optional()
            .describe('Endereço completo. Em restaurante Reserve Maya, só vale quando o Reserve Maya não tiver o endereço.'),
          horario_funcionamento: z.string().optional().describe('Só para quem NÃO usa Reserve Maya (lá é bloqueado).'),
          horarios_reserva: z.string().optional().describe('Só para quem NÃO usa Reserve Maya (lá é bloqueado).'),
          precos: z.string().optional()
            .describe('Saindo: só aceita "" (limpar). Valores gerais da casa vão na base de conhecimento; o que muda numa data, na Agenda da casa.'),
          sobre_a_casa: z.string().optional().describe('A proposta e o jeito da casa. Perguntas e respostas vão na base de conhecimento.'),
          links: z.string().optional().describe('Um por linha: "Cardápio: https://...".'),
          limitacoes: z.string().optional().describe('O que a IA nunca diz nem faz, um por linha. Vale acima do resto do texto.'),
          instrucoes_extras: z.string().optional().describe('Regras ou exceções que não cabem nos outros campos.'),
          nome_empresa: z.string().optional().describe('Só Comercial: como o cliente conhece a empresa.'),
          oferta: z.string().optional().describe('Só Comercial: o que a empresa vende e para quem, em uma ou duas linhas.'),
          sobre_a_empresa: z.string().optional().describe('Só Comercial: o essencial e o diferencial. Preços e regras vão na base de conhecimento.'),
          como_qualificar: z.string().optional()
            .describe('Só Comercial: a ordem e o jeito de perguntar. As obrigatórias ficam em alterar_qualificacao.'),
          objecoes: z.string().optional().describe('Só Comercial: as objeções que mais aparecem e como responder, uma por linha.'),
        })
        .describe('Só os campos que mudam. "" limpa o campo. nome_restaurante, endereco, horarios, precos e sobre_a_casa são só do restaurante.'),
      aplicar: APLICAR,
      trocar_modo: z.boolean().optional()
        .describe('true = o agente está no modo AVANÇADO (ou sem texto) e passa para o MODO SIMPLES com estes campos (os que não vierem ficam como estavam salvos no formulário, ou vazios). O texto livre atual vai para o histórico. Só com aprovação explícita do André, depois de mostrar o texto novo inteiro.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ agente_id, versao, motivo, campos, aplicar, trocar_modo }) => {
    const agente = await resolverAgente(agente_id);
    const enviados = Object.fromEntries(Object.entries(campos || {}).filter(([, v]) => v !== undefined));
    if (Object.keys(enviados).length === 0) throw new Error('Informe ao menos um campo em "campos".');
    const r = await api('/api/ai-configurations/prompt', {}, {
      metodo: 'PATCH',
      corpo: { id: agente.id, versao, motivo, campos: enviados, simular: !aplicar, ...(trocar_modo ? { trocar_modo: true } : {}) },
    });
    const trocou = r.modo !== 'simples' && r.modoDepois === 'simples';
    const avisoDeTroca = trocou
      ? `⚠ TROCA DE MODO: o agente sai do modo ${r.modo === 'nenhum' ? 'sem texto' : 'avançado (texto livre)'} e passa para o MODO SIMPLES. O texto atual vai para o histórico (restaurar_prompt com trocar_modo=true volta).`
      : null;

    const mudancas = (r.mudancas || []).map(
      (m) => `- ${m.campo} (${m.rotulo}):\n    antes:  ${valor(m.antes, 3000)}\n    depois: ${valor(m.depois, 3000)}`
    );
    if (r.simulado) {
      return texto(
        [
          `PRÉVIA — nada foi gravado. Agente "${agente.nome}": ${mudancas.length} campo(s) mudam.`,
          avisoDeTroca,
          ...mudancas,
          `Texto da IA: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres.`,
          trocou ? `Texto novo inteiro (mostre ao André):\n${corta(r.promptNovo || '', 12000)}` : null,
          r.avisoAgenda ? `⚠ Agenda: ${r.avisoAgenda}` : null,
          'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
        ]
          .filter(Boolean)
          .join('\n')
      );
    }
    return texto(
      [
        `Aplicado em ${data(r.trocadoEm)}. Agente "${agente.nome}": ${mudancas.length} campo(s) alterado(s).`,
        trocou ? 'O agente agora está no MODO SIMPLES.' : null,
        ...mudancas,
        `Texto da IA: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres. Versão nova: ${r.versao}.`,
        'Vale a partir da próxima resposta da IA.',
        `Para desfazer: restaurar_prompt com agente_id=${agente.id}, versao=${r.versao}, voltar_para=1.`,
        r.avisoAgenda ? `⚠ Agenda: ${r.avisoAgenda}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
  },
  { escreve: true }
);

registrar(
  'alterar_prompt',
  {
    title: 'Alterar texto do prompt (modo avançado)',
    description:
      'ALTERA o texto do prompt de um agente no MODO AVANÇADO (texto livre). Restaurante no modo ' +
      'simples é recusado: use alterar_campos. Empresa Comercial usa sempre este (sem texto salvo, ' +
      'escreva o primeiro com prompt_novo). Prefira trocar+por (troca só um trecho, que precisa ' +
      'aparecer uma vez no texto atual); prompt_novo reescreve tudo. Sem aplicar=true devolve ' +
      'a prévia e nada é gravado. O texto anterior vai para o histórico e restaurar_prompt ' +
      'traz de volta. Se alguém mexeu no prompt depois da leitura, a alteração é recusada: leia de novo.',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
      versao: z.string().describe('Marca de versao mostrada por ver_prompt (ex: 3f9a1c0b7d2e).'),
      motivo: MOTIVO,
      trocar: z.string().optional()
        .describe('Trecho EXATO do prompt atual a substituir (com as mesmas quebras de linha).'),
      por: z.string().optional().describe('Texto que entra no lugar do trecho. Vazio remove o trecho.'),
      prompt_novo: z.string().optional().describe('Prompt inteiro novo, no lugar de trocar+por.'),
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ agente_id, versao, motivo, trocar, por, prompt_novo, aplicar }) => {
    if ((trocar === undefined) === (prompt_novo === undefined)) {
      throw new Error('Use trocar+por (um trecho) OU prompt_novo (tudo), um dos dois.');
    }
    if (trocar !== undefined && por === undefined) {
      throw new Error('Faltou "por": o texto que entra no lugar do trecho (vazio pra remover).');
    }
    const agente = await resolverAgente(agente_id);
    const r = await api('/api/ai-configurations/prompt', {}, {
      metodo: 'PATCH',
      corpo: {
        id: agente.id,
        versao,
        motivo,
        ...(trocar !== undefined ? { trocar, por } : { prompt_novo }),
        simular: !aplicar,
      },
    });

    if (r.simulado) {
      return texto(
        [
          `PRÉVIA — nada foi gravado. Agente "${agente.nome}" (modo avançado).`,
          trocar !== undefined
            ? `Trecho que sai:\n${corta(trocar, 3000)}\n\nTrecho que entra:\n${corta(por || '(remove o trecho)', 3000)}`
            : 'O texto inteiro é substituído pelo prompt_novo enviado.',
          `Tamanho: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres.`,
          r.avisoAgenda ? `⚠ Agenda: ${r.avisoAgenda}` : null,
          'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
        ]
          .filter(Boolean)
          .join('\n')
      );
    }
    return texto(
      [
        `Prompt do agente "${agente.nome}" alterado em ${data(r.trocadoEm)}.`,
        `Tamanho: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres. Versao nova: ${r.versao}.`,
        'Vale a partir da proxima resposta da IA.',
        `Pra desfazer: restaurar_prompt com agente_id=${agente.id}, versao=${r.versao}, voltar_para=1.`,
        r.avisoAgenda ? `⚠ Agenda: ${r.avisoAgenda}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
  },
  { escreve: true }
);

registrar(
  'restaurar_prompt',
  {
    title: 'Restaurar versao anterior do prompt',
    description:
      'Volta o prompt do agente pra uma versao do historico (1 = a que valia antes da ultima ' +
      'troca), sem trocar o modo: no modo simples volta os campos junto. Uma versao de outro ' +
      'modo e recusada (troca de modo so pela plataforma). O texto atual tambem vai pro ' +
      'historico, entao da pra voltar de novo. Sem aplicar=true so mostra a previa.',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
      versao: z.string().describe('Marca da versao ATUAL, mostrada por ver_prompt.'),
      voltar_para: z.number().int().min(1).max(10).optional()
        .describe('Numero da versao anterior no historico (padrao 1).'),
      motivo: MOTIVO,
      aplicar: APLICAR,
      trocar_modo: z.boolean().optional()
        .describe('true = volta mesmo se a versão for do outro modo (ex.: desfazer uma troca para o modo simples). Só com aprovação do André.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ agente_id, versao, voltar_para, motivo, aplicar, trocar_modo }) => {
    const agente = await resolverAgente(agente_id);
    const n = voltar_para ?? 1;
    const r = await api('/api/ai-configurations/prompt', {}, {
      metodo: 'PATCH',
      corpo: { id: agente.id, versao, motivo, restaurar: n, simular: !aplicar, ...(trocar_modo ? { trocar_modo: true } : {}) },
    });
    if (r.simulado) {
      return texto(
        `PRÉVIA — nada foi gravado. Agente "${agente.nome}" voltaria para a versao anterior ${n} ` +
          `(modo ${r.modoDepois || r.modo}${(r.modoDepois || r.modo) === 'simples' ? ', com os campos daquela versao' : ''}` +
          `${r.modoDepois && r.modoDepois !== r.modo ? `; TROCA DE MODO: ${r.modo} → ${r.modoDepois}` : ''}).\n` +
          `Tamanho: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres. Texto que voltaria (ver_prompt com versao_anterior=${n} mostra inteiro).\n` +
          'Para gravar, repita a mesma chamada com aplicar=true.'
      );
    }
    return texto(
      `Prompt do agente "${agente.nome}" voltou pra versao anterior ${n} em ${data(r.trocadoEm)}.\n` +
        `Tamanho: ${r.tamanhoAntes} → ${r.tamanhoDepois} caracteres. Versao nova: ${r.versao}.\n` +
        `O texto que estava valendo virou a versao anterior 1 (restaurar_prompt com voltar_para=1 desfaz).`
    );
  },
  { escreve: true }
);

// ─── Personalidade (o jeito de falar) ────────────────────────

/** Rótulo da opção escolhida ("Informal") ou o que vale sem escolha. */
function escolhaEmLinha(r, nome, valorAtual, semEscolha) {
  if (valorAtual === undefined || valorAtual === null) return `não definido (${semEscolha})`;
  const op = (r.opcoes?.[nome] || []).find((o) => o.valor === valorAtual);
  return op ? `${JSON.stringify(op.valor)} = ${op.rotulo}${op.dica ? ` (${op.dica})` : ''}` : JSON.stringify(valorAtual);
}

function opcoesEmLinha(r, nome) {
  return (r.opcoes?.[nome] || []).map((o) => `${JSON.stringify(o.valor)} ${o.rotulo}`).join(' | ');
}

registrar(
  'ver_personalidade',
  {
    title: 'Ver a Personalidade do agente (jeito de falar)',
    description:
      'A aba Personalidade do agente (restaurante e Comercial): tom de voz (formalidade), energia, tratamento, chamar ' +
      'pelo nome, tamanho das respostas, mensagens por resposta, terminar com pergunta, emojis, palavras proibidas, ' +
      'expressões da casa, exemplos, observações e, no Comercial, postura e insistência. Mostra o que está escolhido, ' +
      'o "como hoje" (tom e tamanho que vieram da aba Prompt e continuam valendo sem escolha), as opções e a "versao" ' +
      'que alterar_personalidade exige. Vale só na IA da plataforma (Maestro).',
    inputSchema: {
      agente_id: z.string().uuid().optional().describe('id do agente (listar_agentes). Opcional se houver um só.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id }) => {
    const agente = await resolverAgente(agente_id);
    const r = await api('/api/mcp-config/personalidade', { agente_id: agente.id });
    const p = r.personalidade || {};
    const hoje = r.comoHoje;
    const comercial = agente.negocio === 'comercial';
    const lista = (v) => (v && v.length ? v.map((x) => `"${x}"`).join(', ') : 'nenhuma');
    const linhas = [
      `- formalidade (tom de voz): ${escolhaEmLinha(r, 'formalidade', p.formalidade, hoje ? `como hoje: ${hoje.tom.rotulo}, ${hoje.tom.dica.toLowerCase()}` : 'segue o texto do prompt')}\n  opções: ${opcoesEmLinha(r, 'formalidade')}`,
      `- energia: ${escolhaEmLinha(r, 'energia', p.energia, hoje ? `como hoje: segue o tom ${hoje.tom.rotulo}` : 'segue o texto do prompt')}\n  opções: ${opcoesEmLinha(r, 'energia')}`,
      `- tratamento: ${escolhaEmLinha(r, 'tratamento', p.tratamento, 'como hoje')}\n  opções: ${opcoesEmLinha(r, 'tratamento')}`,
      `- nome_do_cliente: ${escolhaEmLinha(r, 'nome_do_cliente', p.nomeDoCliente, 'como hoje')}\n  opções: ${opcoesEmLinha(r, 'nome_do_cliente')}`,
      `- tamanho: ${escolhaEmLinha(r, 'tamanho', p.tamanho, hoje ? `como hoje: ${hoje.resposta.rotulo}, ${hoje.resposta.dica.toLowerCase()}` : 'segue o texto do prompt')}\n  opções: ${opcoesEmLinha(r, 'tamanho')}`,
      `- mensagens (por resposta): ${escolhaEmLinha(r, 'mensagens', p.mensagens, 'até 3, como hoje')}\n  opções: ${opcoesEmLinha(r, 'mensagens')}`,
      `- fechar_com_pergunta: ${escolhaEmLinha(r, 'fechar_com_pergunta', p.fecharComPergunta, 'como hoje')}\n  opções: ${opcoesEmLinha(r, 'fechar_com_pergunta')}`,
      `- emojis: ${escolhaEmLinha(r, 'emojis', p.emojis, r.usarEmojis === false ? 'como hoje: sem emojis' : 'como hoje: com moderação')}\n  opções: ${opcoesEmLinha(r, 'emojis')}`,
      `- emojis_da_marca: ${p.emojisDaMarca || 'nenhum'} (até ${r.limites?.emojisDaMarca} caracteres)`,
      `- proibidas: ${lista(p.proibidas)} (até ${r.limites?.proibidas?.itens}, ${r.limites?.proibidas?.caracteres} caracteres cada)`,
      `- expressoes: ${lista(p.expressoes)} (até ${r.limites?.expressoes?.itens}, ${r.limites?.expressoes?.caracteres} caracteres cada)`,
      `- exemplos: ${(p.exemplos || []).length ? p.exemplos.map((e, i) => `\n  ${i + 1}. cliente: ${valor(e.cliente, 400)}\n     IA: ${valor(e.resposta, 1000)}`).join('') : 'nenhum'} (até ${r.limites?.exemplos?.itens})`,
      `- observacoes: ${p.observacoes ? valor(p.observacoes, 1000) : 'nenhuma'} (até ${r.limites?.observacoes} caracteres)`,
      ...(comercial
        ? [
            `- postura: ${escolhaEmLinha(r, 'postura', p.postura, 'como hoje')}\n  opções: ${opcoesEmLinha(r, 'postura')}`,
            `- insistencia: ${escolhaEmLinha(r, 'insistencia', p.insistencia, 'como hoje')}\n  opções: ${opcoesEmLinha(r, 'insistencia')}`,
          ]
        : []),
    ];
    return texto(
      [
        `Personalidade do agente "${r.agente.nome}" (${r.agente.id}) | motor: ${r.agente.motor} | versão: ${r.versao}`,
        r.agente.motor !== 'maestro'
          ? '⚠ Este agente responde pelo n8n: a Personalidade só vale quando a IA da plataforma (Maestro) atender. No n8n, o tom fica nos campos tom e como_responde (alterar_campos).'
          : null,
        hoje
          ? `"Como hoje": tom ${hoje.tom.rotulo} e respostas ${hoje.resposta.rotulo}, escolhidos antes na aba Prompt. Continuam valendo enquanto formalidade, energia e tamanho estiverem "não definido"; escolher aqui vale por cima.`
          : null,
        `Escolhas (nome para alterar_personalidade):\n${linhas.join('\n')}`,
        'Para alterar: alterar_personalidade com agente_id, versao, motivo e só o que muda (null volta a "não definido"). Confira depois em ver_o_que_a_ia_recebe ou simular_conversa.',
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'alterar_personalidade',
  {
    title: 'Alterar a Personalidade do agente (jeito de falar)',
    description:
      'Muda a aba Personalidade do agente, com as mesmas opções e limites da tela. Mande só o que muda; null volta ' +
      'a "não definido". Listas (proibidas, expressoes, exemplos) vão inteiras: a nova lista substitui a atual. ' +
      'Observações: só jeito de falar (nunca preço, horário ou regra). Postura e insistência só no Comercial. ' +
      'Emojis escolhidos aqui levam junto o "Usar emojis" antigo, como na tela. Sem aplicar=true devolve a prévia. ' +
      'Exige a versao de ver_personalidade. Fica no histórico (desfazer_alteracao volta).',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
      versao: z.string().describe('Versão lida em ver_personalidade.'),
      motivo: MOTIVO,
      mudancas: z
        .object({
          formalidade: z.number().int().min(1).max(5).nullable().optional().describe('1 bem informal, 2 informal, 3 neutro, 4 profissional, 5 formal.'),
          energia: z.enum(['contida', 'equilibrada', 'animada']).nullable().optional(),
          tratamento: z.enum(['voce', 'senhor']).nullable().optional(),
          nome_do_cliente: z.enum(['saudacao', 'as_vezes', 'nunca']).nullable().optional(),
          tamanho: z.enum(['curta', 'media', 'completa']).nullable().optional(),
          mensagens: z.number().int().min(1).max(3).nullable().optional().describe('Máximo de mensagens por resposta (o sistema garante).'),
          fechar_com_pergunta: z.enum(['sempre', 'quando_ajudar', 'nunca']).nullable().optional(),
          emojis: z.enum(['nunca', 'pouco', 'moderado', 'livre']).nullable().optional(),
          emojis_da_marca: z.string().nullable().optional(),
          proibidas: z.array(z.string()).nullable().optional().describe('Lista inteira: palavras que a IA nunca usa.'),
          expressoes: z.array(z.string()).nullable().optional().describe('Lista inteira: expressões da casa.'),
          exemplos: z
            .array(z.object({ cliente: z.string(), resposta: z.string() }))
            .nullable()
            .optional()
            .describe('Lista inteira: o cliente escreve / a IA responde assim.'),
          observacoes: z.string().nullable().optional().describe('Texto livre opcional sobre o jeito de falar.'),
          postura: z.enum(['consultiva', 'direta']).nullable().optional().describe('Só Comercial.'),
          insistencia: z.number().int().min(0).max(2).nullable().optional().describe('Só Comercial: 0 não insiste, 1 uma vez, 2 até duas.'),
        })
        .describe('Só o que muda.'),
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ agente_id, versao, motivo, mudancas, aplicar }) => {
    const agente = await resolverAgente(agente_id);
    const r = await api('/api/mcp-config/personalidade', {}, {
      metodo: 'POST',
      corpo: { agente_id: agente.id, versao, motivo, mudancas, simular: !aplicar },
    });
    const mudou = linhasDaMudanca({ antes: r.antes?.personalidade || {}, depois: r.depois?.personalidade || {} });
    if (r.antes?.usarEmojis !== r.depois?.usarEmojis) {
      mudou.push(`  usar emojis (antigo):\n    antes:  ${valor(r.antes?.usarEmojis)}\n    depois: ${valor(r.depois?.usarEmojis)}`);
    }
    if (r.simulado) {
      return texto(
        [
          `PRÉVIA — nada foi gravado. Personalidade do agente "${agente.nome}":`,
          mudou.join('\n') || '(sem diferença)',
          'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
        ].join('\n\n')
      );
    }
    return texto(
      [
        `Aplicado. Personalidade do agente "${agente.nome}" (versão nova ${r.versao}):`,
        mudou.join('\n'),
        `Para desfazer: desfazer_alteracao com alteracao_id=${r.alteracaoId}. Confira em ver_o_que_a_ia_recebe ou simular_conversa.`,
      ].join('\n\n')
    );
  },
  { escreve: true, soAdmin: true }
);

// ─── Base de conhecimento ────────────────────────────────────

registrar(
  'listar_base_conhecimento',
  {
    title: 'Listar base de conhecimento',
    description:
      'Perguntas e respostas da base de conhecimento do Chat (a IA consulta quando o cliente ' +
      'ou lead pergunta), com id e versao de cada uma. Vale para todos os WhatsApps da empresa. ' +
      'Restaurante: não é o FAQ do link de reservas (esse é do Reserve Maya).',
    inputSchema: {
      busca: z.string().optional().describe('Filtra por texto na pergunta ou na resposta.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ busca }) => {
    const r = await api('/api/mcp-config/faq');
    const termo = (busca || '').trim().toLowerCase();
    const itens = (r.data || []).filter(
      (f) => !termo || f.pergunta.toLowerCase().includes(termo) || f.resposta.toLowerCase().includes(termo)
    );
    if (itens.length === 0) return texto(termo ? `Nenhuma pergunta com "${busca}".` : 'Base de conhecimento vazia.');
    const linhas = itens.map((f) =>
      [
        `- id: ${f.id} | versao: ${f.versao}${f.ativa ? '' : ' | DESATIVADA'}`,
        `  P: ${f.pergunta}`,
        `  R: ${f.resposta}`,
        f.categoria || f.palavrasChave?.length
          ? `  categoria: ${f.categoria || '—'} | palavras-chave: ${f.palavrasChave?.join(', ') || '—'}`
          : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
    return texto(`${itens.length} pergunta(s)${termo ? ` com "${busca}"` : ''}:\n\n${linhas.join('\n\n')}`);
  }
);

registrar(
  'alterar_base_conhecimento',
  {
    title: 'Alterar base de conhecimento',
    description:
      'Cria, edita ou apaga uma pergunta da base de conhecimento do Chat. A busca da IA é ' +
      'atualizada na hora (não precisa sincronizar). Uma pergunta por assunto; resposta pronta ' +
      'para o cliente. Empresa Comercial: produtos, serviços, planos, preços, condições, prazos e ' +
      'políticas. Em restaurante Reserve Maya: horários, turnos, limites de reserva e eventos ' +
      'especiais vêm só do sistema, em tempo real: não cadastre. Valores e regras gerais da casa ' +
      '(rolha, couvert, taxa de serviço, consumação mínima, entrada de sempre) ficam aqui; o que muda ' +
      'numa data vai na Agenda da casa (alterar_agenda). O Reserve Maya só informa valores de eventos ' +
      'especiais. Endereço: o Reserve Maya vale primeiro; cadastre aqui só se lá não ' +
      'tiver. Sem aplicar=true devolve a prévia. Editar e apagar exigem a versao de ' +
      'listar_base_conhecimento. Para desligar sem apagar, edite com ativa=false.',
    inputSchema: {
      acao: z.enum(['criar', 'editar', 'apagar']),
      id: z.string().uuid().optional().describe('editar/apagar: id da pergunta.'),
      versao: z.string().optional().describe('editar/apagar: versao lida em listar_base_conhecimento.'),
      pergunta: z.string().optional().describe('criar (obrigatória) / editar: a pergunta, como o cliente faria.'),
      resposta: z.string().optional().describe('criar (obrigatória) / editar: a resposta que a IA dá. Até 4000 caracteres.'),
      categoria: z.string().nullable().optional().describe('Categoria (opcional). null limpa.'),
      palavras_chave: z.array(z.string()).optional().describe('Palavras que ajudam a achar (até 20).'),
      ativa: z.boolean().optional().describe('false = a IA deixa de usar (sem apagar).'),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ acao, id, versao, pergunta, resposta, categoria, palavras_chave, ativa, motivo, aplicar }) => {
    if (acao !== 'criar' && (!id || !versao)) throw new Error('Para editar ou apagar, informe id e versao (listar_base_conhecimento).');
    const alteracao =
      acao === 'criar'
        ? { acao, pergunta, resposta, categoria, palavras_chave, ativa }
        : acao === 'editar'
          ? { acao, id, versao, pergunta, resposta, categoria, palavras_chave, ativa }
          : { acao, id, versao };
    const r = await api('/api/mcp-config/faq', {}, { metodo: 'POST', corpo: { motivo, simular: !aplicar, alteracao } });
    return texto([relatorioDaAlteracao(r), r.avisoAgenda ? `⚠ Agenda: ${r.avisoAgenda}` : null].filter(Boolean).join('\n\n'));
  },
  { escreve: true, soAdmin: true }
);

// ─── Agenda da casa ──────────────────────────────────────────

/** "Entrada, toda sexta → "R$ 30 por pessoa"" de um passo/regra da agenda. */
/** Regra de data sem texto = "Não vale neste dia" (v1.98). */
const NAO_VALE = 'NÃO VALE NESTE DIA (a regra de sempre desta categoria não vale nessa data)';
const ehNaoVale = (f) => f.tipo === 'data' && !String(f.textoCliente ?? '').trim();

function resumoDaRegra(f, quando) {
  if (!f) return '';
  const nota = f.notaInterna ? ` | nota interna: ${f.notaInterna}` : '';
  const oQue = ehNaoVale(f) ? NAO_VALE : `"${f.textoCliente}"`;
  return `${f.categoria}, ${quando || f.tipo} → ${oQue}${f.ativa === false ? ' (DESATIVADA)' : ''}${nota}`;
}

registrar(
  'listar_agenda',
  {
    title: 'Listar a Agenda da Casa',
    description:
      'Só restaurante (empresa Comercial não tem Agenda: a chamada é recusada). ' +
      'Regras da Agenda da Casa (o que vale em cada data: entrada, rodízio, atração/DJ, observação, assuntos próprios), ' +
      'com id, versão, quando vale, texto para o cliente e nota interna, e os assuntos do restaurante (no código, "categoria"). ' +
      'Regras vencidas ficam de fora (a não ser com incluir_vencidas). Editar e remover exigem a versão daqui. ' +
      'Dias fechados e eventos do Reserve Maya: no MCP do Reserve Maya (consultar_agenda mostra o que a IA recebe com eles).',
    inputSchema: {
      categoria: z.string().optional().describe('Chave do assunto (ex.: "entrada", "atracao" ou um próprio).'),
      de: z.string().optional().describe('Só regras que valem a partir desta data (AAAA-MM-DD).'),
      ate: z.string().optional().describe('Até esta data (AAAA-MM-DD). Com "de".'),
      incluir_vencidas: z.boolean().optional().describe('true = mostra também as que já não valem para nenhum dia futuro.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ categoria, de, ate, incluir_vencidas }) => {
    const r = await api('/api/mcp-config/agenda', { categoria, de, ate, vencidas: incluir_vencidas ? '1' : undefined });
    const cats = (r.categorias || []).map((c) => `${c.chave} = "${c.nome}"${c.padrao ? '' : ' (próprio)'}`).join(', ');
    const itens = r.regras || [];
    const linhas = itens.map((g) =>
      [
        `- id: ${g.id} | versao: ${g.versao} | ${g.nomeCategoria} | ${g.quando}${g.ativa ? '' : ' | DESATIVADA'}${g.vencida ? ' | VENCIDA' : ''}`,
        ehNaoVale(g) ? `  ${NAO_VALE}` : `  texto para o cliente: ${g.textoCliente}`,
        g.notaInterna ? `  nota interna (a IA não conta): ${g.notaInterna}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
    return texto(
      [
        `Agenda da Casa (hoje: ${data(`${r.hoje}T12:00:00Z`).slice(0, 10)}). Assuntos (chave = nome na tela): ${cats}.`,
        itens.length ? `${itens.length} regra(s):\n\n${linhas.join('\n\n')}` : 'Nenhuma regra cadastrada com esse filtro.',
      ].join('\n\n')
    );
  }
);

/** "Noite Italiana, 20:00 às 23:00 | pago R$ 150,00 por pessoa | ESGOTADO | sem reservas normais | até 10 pessoas" */
function linhaDoEvento(ev) {
  const hora = ev.inicio ? (ev.fim ? `${ev.inicio} às ${ev.fim}` : `a partir das ${ev.inicio}`) : null;
  return [
    hora ? `${ev.nome}, ${hora}` : ev.nome,
    ev.exigePagamento ? `pago${ev.valorPorPessoa != null ? ` ${reais(ev.valorPorPessoa)} por pessoa` : ''}` : 'sem pagamento antecipado',
    ev.esgotado ? 'ESGOTADO' : null,
    ev.aceitaReservasNormais === false ? 'sem reservas normais nesse dia' : null,
    ev.maxGrupo ? `até ${ev.maxGrupo} pessoas por reserva` : null,
    ev.mensagem ? `mensagem: ${ev.mensagem}` : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

function reais(v) {
  return Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

registrar(
  'consultar_agenda',
  {
    title: 'Consultar a Agenda da Casa (o que a IA recebe)',
    description:
      'Só restaurante (empresa Comercial não tem Agenda). ' +
      'Mostra exatamente o que a IA (Maestro) recebe de consultar_agenda numa data ou num período de até 60 dias (agente no n8n: até 7), ' +
      'já com a regra que vale em cada dia e, como a IA, com o calendário do Reserve Maya: dia fechado lá vence a ' +
      'programação do Chat (a IA diz que a casa estará fechada) e o evento especial entra no dia. ' +
      'Use para auditar antes e depois de alterar. Datas passadas não voltam.',
    inputSchema: {
      data: z.string().optional().describe('Um dia (AAAA-MM-DD).'),
      data_inicio: z.string().optional().describe('Início de um período (até 60 dias).'),
      data_fim: z.string().optional().describe('Fim do período.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ data: dia, data_inicio, data_fim }) => {
    const r = await api('/api/mcp-config/agenda/consultar', { data: dia, inicio: data_inicio, fim: data_fim });
    const fechados = r.reserveMaya?.fechados || {};
    const eventos = r.reserveMaya?.eventos || {};
    const dias = (r.dias || []).map((d) => {
      const fechado = Object.prototype.hasOwnProperty.call(fechados, d.data);
      const evs = eventos[d.data] || [];
      const situacao = fechado
        ? `FECHADO no Reserve Maya${fechados[d.data] ? ` (${fechados[d.data]})` : ''}: a IA diz que a casa estará fechada${d.itens.length ? ' e NÃO passa a programação abaixo' : ''}`
        : d.itens.length
          ? ''
          : evs.length
            ? 'nada da Agenda; só o evento do Reserve Maya'
            : 'sem programação especial';
      return [
        `- ${d.rotulo} (${d.data}):${situacao ? ` ${situacao}` : ''}`,
        ...d.itens.map((i) => `  ${i.nomeCategoria}: ${i.texto} [regra ${i.regraId}, ${i.tipo}]${i.notaInterna ? ` | nota interna: ${i.notaInterna}` : ''}`),
        ...(fechado ? [] : evs.map((ev) => `  ★ evento do Reserve Maya: ${linhaDoEvento(ev)}`)),
      ].join('\n');
    });
    return texto(
      [r.ok ? null : 'A ferramenta RECUSOU o pedido (é o que a IA receberia):', dias.length ? dias.join('\n') : null, `O que a IA recebe:\n${r.paraIA}`]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'alterar_agenda',
  {
    title: 'Alterar a Agenda da Casa',
    description:
      'Só restaurante (empresa Comercial não tem Agenda: a chamada é recusada). ' +
      'Cria, edita ou remove regras da Agenda da Casa, até 50 numa chamada (para migrar uma tabela inteira): ' +
      'todas são conferidas juntas e gravadas juntas, ou nenhuma. Regra: assunto (campo categoria) + quando vale (tipo "data" ' +
      'com data; "periodo" com inicio e fim; "semanal" com dias_semana e vigência opcional inicio/fim) + ' +
      'texto_cliente (só o valor ou a atração) + nota_interna opcional. NUNCA horário, vaga, dia fechado ou ' +
      'reserva (isso é do Reserve Maya). Cada assunto tem uma resposta por dia: duas regras do mesmo assunto e do ' +
      'mesmo tipo no mesmo dia são recusadas. Se for OUTRO assunto (ex.: Happy Hour ao lado do Almoço executivo), crie ' +
      'um assunto próprio (alterar_categoria_agenda) e salve a regra nele; se for o mesmo, edite a regra existente. ' +
      'Programação numa data FECHADA no Reserve Maya é recusada já na prévia (o dia precisa ser aberto lá primeiro). ' +
      'Mudança SÓ NUM DIA de uma regra de sempre (toda semana ou período): tipo "data" no MESMO assunto ' +
      '(vale só nesse dia, no lugar dela; nas outras datas a de sempre continua). Para a regra de sempre não ' +
      'valer num dia: tipo "data", mesmo assunto, nao_vale=true e sem texto. Remover essa regra de data volta ao normal. Sem ' +
      'aplicar=true devolve a prévia, com os avisos de cada regra e as próximas datas das regras de toda semana ou de ' +
      'período; gravar com aviso exige confirmar_avisos=true (mostre os avisos ao André antes). Editar e remover exigem ' +
      'id e versao de listar_agenda.',
    inputSchema: {
      operacoes: z
        .array(
          z.object({
            acao: z.enum(['criar', 'editar', 'remover']),
            id: z.string().uuid().optional().describe('editar/remover: id da regra.'),
            versao: z.string().optional().describe('editar/remover: versao lida em listar_agenda.'),
            categoria: z.string().optional().describe('criar (obrigatório) / editar: chave do assunto (listar_agenda).'),
            tipo: z.enum(['data', 'periodo', 'semanal']).optional().describe('criar (obrigatório) / editar.'),
            data: z.string().optional().describe('tipo data: o dia (AAAA-MM-DD).'),
            inicio: z.string().nullable().optional().describe('periodo: início. semanal: início da vigência (opcional).'),
            fim: z.string().nullable().optional().describe('periodo: fim. semanal: fim da vigência (opcional).'),
            dias_semana: z.array(z.string()).optional().describe('semanal: ["sexta", "sábado"].'),
            texto_cliente: z.string().optional().describe('criar (obrigatório, menos com nao_vale) / editar: o que a IA fala, exatamente como o dono escreveu.'),
            nota_interna: z.string().nullable().optional().describe('A IA sabe, mas não conta ao cliente. null limpa.'),
            ativa: z.boolean().optional().describe('false = desativa sem remover.'),
            nao_vale: z
              .boolean()
              .optional()
              .describe('Só tipo data: true = "Não vale neste dia" (sem texto). A regra de sempre do mesmo assunto não vale nessa data e a IA não recebe nada dela nesse dia.'),
          })
        )
        .min(1)
        .max(50),
      motivo: MOTIVO,
      aplicar: APLICAR,
      confirmar_avisos: z
        .boolean()
        .optional()
        .describe('true = grava mesmo com avisos (texto que parece horário/fechado/vaga/reserva, atração com valor, toda semana nos 7 dias). Só depois de mostrar os avisos ao André.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ operacoes, motivo, aplicar, confirmar_avisos }) => {
    const r = await api('/api/mcp-config/agenda', {}, { metodo: 'POST', corpo: { motivo, simular: !aplicar, confirmar_avisos: !!confirmar_avisos, operacoes } });
    const passos = (r.passos || []).map((p, i) => {
      const cabeca = `${i + 1}. ${p.acao}${p.id ? ` (id ${p.id})` : ''}`;
      const avisos = (p.avisos || []).map((a) => `   ⚠ aviso: ${a}`);
      const proximas = p.proximas?.length ? [`   próximas datas: ${p.proximas.join('; ')}`] : [];
      if (p.acao === 'criar') return [`${cabeca}: ${resumoDaRegra(p.depois, p.quando)}`, ...proximas, ...avisos].join('\n');
      if (p.acao === 'remover') return `${cabeca}: ${resumoDaRegra(p.antes, p.quando)}`;
      return [`${cabeca}: ${resumoDaRegra(p.depois, p.quando)}`, ...linhasDaMudanca(p), ...proximas, ...avisos].join('\n');
    });
    const temAviso = (r.passos || []).some((p) => p.avisos?.length);
    if (r.simulado) {
      return texto(
        [
          `PRÉVIA — nada foi gravado. ${passos.length} operação(ões) na Agenda da Casa:`,
          passos.join('\n'),
          temAviso
            ? 'Há avisos (⚠). Mostre a prévia e os avisos para aprovação. Se estiver certo assim, repita a mesma chamada com aplicar=true e confirmar_avisos=true; se não, corrija o texto ou cadastre no lugar certo.'
            : 'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
        ].join('\n\n')
      );
    }
    const desfazer = (r.passos || [])
      .filter((p) => p.alteracaoId)
      .map((p, i) => `  ${i + 1}. ${p.acao}${p.id ? ` ${p.id}` : ''}: alteracao_id=${p.alteracaoId}${p.versao ? ` | versão nova ${p.versao}` : ''}`);
    return texto(
      [`Aplicado. ${passos.length} operação(ões) na Agenda da Casa:`, passos.join('\n'), `Para desfazer uma delas, desfazer_alteracao com:\n${desfazer.join('\n')}`].join('\n\n')
    );
  },
  { escreve: true, soAdmin: true }
);

registrar(
  'alterar_categoria_agenda',
  {
    title: 'Assuntos da Agenda da Casa',
    description:
      'Só restaurante (empresa Comercial não tem Agenda). ' +
      'Cria, renomeia ou apaga um assunto da Agenda da Casa (no código, "categoria"; ex.: "Happy Hour", ' +
      '"Almoço executivo", "Couvert artístico"). Cada assunto tem uma resposta por dia: dois serviços diferentes ' +
      'no mesmo dia vão em assuntos diferentes. Os de fábrica (entrada, rodizio, atracao, observacao) podem ser ' +
      'renomeados (a chave fica), mas não apagados. Nome repetido é recusado. Apagar só sem regras no assunto. ' +
      'Sem aplicar=true devolve a prévia. Depois de criar, use a chave devolvida em alterar_agenda.',
    inputSchema: {
      acao: z.enum(['criar', 'renomear', 'apagar']),
      nome: z.string().optional().describe('criar / renomear: o nome que aparece (2 a 40 caracteres).'),
      chave: z.string().optional().describe('renomear / apagar: a chave do assunto (listar_agenda).'),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ acao, nome, chave, motivo, aplicar }) => {
    if (acao !== 'criar' && !chave) throw new Error('Para renomear ou apagar, informe a chave (listar_agenda).');
    if (acao !== 'apagar' && !nome) throw new Error('Informe o nome do assunto.');
    const alteracao = acao === 'criar' ? { acao, nome } : acao === 'renomear' ? { acao, chave, nome } : { acao, chave };
    const r = await api('/api/mcp-config/agenda/categorias', {}, { metodo: 'POST', corpo: { motivo, simular: !aplicar, alteracao } });
    const oQue = `Assunto "${r.depois?.nome || r.antes?.nome}" (chave ${r.chave}): ${r.acao}${r.antes && r.depois ? ` (antes "${r.antes.nome}")` : ''}`;
    if (r.simulado) return texto(`PRÉVIA — nada foi gravado. ${oQue}.\nPara gravar, repita a mesma chamada com aplicar=true.`);
    return texto(`Aplicado. ${oQue}.${r.alteracaoId ? `\nPara desfazer: desfazer_alteracao com alteracao_id=${r.alteracaoId}.` : ''}`);
  },
  { escreve: true, soAdmin: true }
);

// ─── Regras de encaminhamento ────────────────────────────────

registrar(
  'listar_regras',
  {
    title: 'Listar regras de encaminhamento',
    description:
      'Regras de encaminhamento da IA: funil "eventos" (restaurante: eventos personalizados — ' +
      'casamento, aniversário fechado, corporativo, cardápio fechado, exclusividade do espaço; ' +
      'empresa Comercial: Oportunidades — cada regra é um especialista que recebe o lead ' +
      'qualificado) e "atendimento" (passar para um atendente: reclamação, dúvida sem resposta, ' +
      'cliente atual...). A resposta diz o tipo de negócio e o nome de cada funil. Cada regra ' +
      'diz QUANDO a IA encaminha (gatilho e não-gatilho), o que pergunta antes, o caminho ' +
      '(coletar direto ou apresentar com texto e fotos), o que responde e quem é avisado. Traz ' +
      'a versao de cada regra, os avisos do funil e o guia dos campos. É aqui, e não no prompt, ' +
      'que se define quando encaminhar.',
    inputSchema: {
      funil: z.enum(['eventos', 'atendimento']).optional().describe('Só um funil.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ funil }) => {
    const r = await api('/api/mcp-config/regras');
    const nomeFunil = (f) => (r.funis && r.funis[f] ? `${f} (${r.funis[f]})` : f);
    const regras = (r.regras || []).filter((x) => !funil || x.funil === funil);
    const guia = (r.guia || []).map((g) => `- ${g.nome}: ${g.explicacao}`).join('\n');
    const avisos = (r.avisosDoFunil || [])
      .filter((a) => !funil || a.funil === funil)
      .map((a) => `- ${nomeFunil(a.funil)}: ${a.ligado ? 'ligado' : 'desligado'} | números: ${a.numeros.join(', ') || 'nenhum'} | enviado por: ${a.enviadoPor || '—'}`)
      .join('\n');
    const blocos = regras.map((x) => {
      const campos = (r.guia || []).map((g) => `  ${g.nome}: ${valor(x[g.nome], 1500)}`).join('\n');
      return `── ${x.nome} | funil: ${nomeFunil(x.funil)} | id: ${x.id} | versao: ${x.versao}${x.automatica ? ' | AUTOMÁTICA (falha da IA: só ativa, etiqueta e numeros_aviso mudam)' : ''}\n${campos}`;
    });
    return texto(
      [
        r.negocio === 'comercial'
          ? `Tipo de negócio: ${r.negocioRotulo || 'Comercial (SDR)'} — funil "eventos" = ${r.funis?.eventos || 'Oportunidades'} (especialistas); "atendimento" = ${r.funis?.atendimento || 'Atendimento humano'}. As perguntas de qualificação ficam em ver_qualificacao.`
          : null,
        `GUIA DOS CAMPOS (nomes para alterar_regra):\n${guia}`,
        `AVISOS DO FUNIL (números que recebem toda solicitação do funil; mudam na plataforma, CRM > Regras):\n${avisos || '- nenhum configurado'}`,
        `${regras.length} regra(s)${funil ? ` no funil ${nomeFunil(funil)}` : ''}:\n\n${blocos.join('\n\n') || '(nenhuma)'}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'alterar_regra',
  {
    title: 'Alterar regra de encaminhamento',
    description:
      'Cria, edita ou apaga uma regra de encaminhamento (funil "eventos": eventos personalizados ' +
      'no restaurante, Oportunidades/especialistas no Comercial; funil "atendimento": atendimento ' +
      'humano), com a mesma validação da tela CRM > Regras. No Comercial, a qualificação (perguntas) ' +
      'fica em alterar_qualificacao; dados_a_coletar são os dados para o especialista, pedidos ' +
      'depois da qualificação, e o card nasce em Em qualificação. Para a IA acertar: quando_usar ' +
      'específico, quando_nao_usar com o que parece mas não é (ex.: reserva normal de ' +
      'aniversário; evento especial da casa é reserva) e exemplos de frases. Caminho ' +
      '"coletar" pede os dados direto; "apresentar" manda antes a apresentação (texto e até 5 ' +
      'fotos https) e depois pede os dados: o card nasce em Interesse na apresentação e vai para ' +
      'Encaminhado com os dados. Em "coletar" o card já nasce em Encaminhado. dados_a_coletar vão numa mensagem só. ' +
      'resposta_final e frase_pedido_dados levam o jeito de falar da casa. Sem aplicar=true ' +
      'devolve a prévia. Editar e apagar exigem a versao de listar_regras. Para desligar sem ' +
      'apagar, edite com ativa=false.',
    inputSchema: {
      acao: z.enum(['criar', 'editar', 'apagar']),
      funil: z.enum(['eventos', 'atendimento']).optional().describe('criar: em qual funil.'),
      id: z.string().uuid().optional().describe('editar/apagar: id da regra.'),
      versao: z.string().optional().describe('editar/apagar: versao lida em listar_regras.'),
      nome: z.string().optional().describe('criar (obrigatório): nome da categoria, ex.: "Casamento".'),
      etiqueta: z.string().optional().describe('criar (obrigatório): etiqueta da conversa.'),
      quando_usar: z.string().optional().describe('criar (obrigatório): GATILHO, quando a IA usa a regra (10 a 1000 caracteres).'),
      quando_nao_usar: z.string().optional().describe('NÃO-GATILHO: o que parece, mas não é.'),
      exemplos: z.array(z.string()).optional().describe('Frases de cliente (até 10).'),
      dados_a_coletar: z.array(z.string()).optional().describe('O que perguntar antes de encaminhar (até 8, 60 caracteres cada).'),
      frase_pedido_dados: z.string().optional().describe('Frase que abre o pedido de dados, no tom da casa.'),
      caminho: z.enum(['coletar', 'apresentar']).optional().describe('coletar = pergunta direto; apresentar = apresentação antes.'),
      apresentacao: z.string().optional().describe('Texto da apresentação (caminho apresentar). Vai exatamente assim.'),
      fotos: z.array(z.string()).optional().describe('Até 5 URLs https de fotos da apresentação.'),
      resposta_final: z.string().optional().describe('O que a IA diz depois de encaminhar. Variáveis: {nome}, {resumo}, {restaurante} (Comercial: {empresa}).'),
      jeito_resposta_final: z.enum(['adaptar', 'exato']).optional().describe('exato = envia como está; adaptar = a IA adapta.'),
      pausar_ia: z.boolean().optional().describe('true = a conversa fica com a equipe e a IA para de responder.'),
      numeros_aviso: z.array(z.string()).optional().describe('Números avisados só nesta categoria (DDD + número).'),
      ativa: z.boolean().optional().describe('Liga/desliga a regra.'),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ acao, funil, id, versao, motivo, aplicar, ...campos }) => {
    if (acao === 'criar' && !funil) throw new Error('Para criar, informe o funil (eventos ou atendimento).');
    if (acao !== 'criar' && (!id || !versao)) throw new Error('Para editar ou apagar, informe id e versao (listar_regras).');
    const enviados = Object.fromEntries(
      Object.entries(campos).filter(([k, v]) => v !== undefined && k !== 'restaurante_id')
    );
    const alteracao =
      acao === 'criar'
        ? { acao, funil, ...enviados }
        : acao === 'editar'
          ? { acao, id, versao, ...enviados }
          : { acao, id, versao };
    const r = await api('/api/mcp-config/regras', {}, { metodo: 'POST', corpo: { motivo, simular: !aplicar, alteracao } });
    return texto(relatorioDaAlteracao(r));
  },
  { escreve: true, soAdmin: true }
);

registrar(
  'listar_solicitacoes',
  {
    title: 'Listar solicitações (leads)',
    description:
      'Solicitações abertas pela IA ou pela equipe num funil (eventos: eventos personalizados no ' +
      'restaurante, Oportunidades no Comercial; atendimento: atendimento humano): cliente, ' +
      'categoria, etapa, dados coletados (no Comercial, as respostas da qualificação e as dúvidas ' +
      'pendentes), resumo e se a equipe foi avisada no WhatsApp. Serve para a supervisão conferir ' +
      'se cada pedido chegou à equipe. Em eventos, a etapa de entrada (Interesse no restaurante, ' +
      'Em qualificação no Comercial) é quem ainda não foi encaminhado: nela a equipe não é avisada ' +
      '(é o esperado); o aviso sai quando o card vai para Encaminhado.',
    inputSchema: {
      funil: z.enum(['eventos', 'atendimento']),
      desde: z.string().optional().describe('AAAA-MM-DD (padrão: últimos 30 dias).'),
      ate: z.string().optional().describe('AAAA-MM-DD (padrão: hoje).'),
      busca: z.string().optional().describe('Nome ou telefone do cliente.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ funil, desde, ate, busca }) => {
    const [r, negocio] = await Promise.all([api('/api/solicitacoes', { funil, desde, ate, busca }), negocioDaEmpresa()]);
    const comercial = negocio === 'comercial';
    const nomeFunil = comercial ? (funil === 'eventos' ? 'Oportunidades' : 'Atendimento humano') : funil;
    const etapas = new Map((r.etapas || []).map((e) => [e.key, e.label]));
    const itens = r.itens || [];
    if (itens.length === 0) return texto(`Nenhuma solicitação em ${nomeFunil} de ${r.periodo?.desde} a ${r.periodo?.ate}.`);
    const linhas = itens.map((s) => {
      const dados = Object.entries(s.data || {}).map(([k, v]) => `${k}: ${v}`).join(' | ');
      const aviso = s.stage === 'interesse' ? (comercial ? 'aviso: só quando for encaminhado' : 'aviso: só quando mandar os dados') : s.notifiedAt ? `aviso: enviado ${data(s.notifiedAt)}${s.notifyResult ? ` (${s.notifyResult})` : ''}` : `aviso: não enviado${s.notifyResult ? ` (${s.notifyResult})` : ''}`;
      return [
        `- ${data(s.interestAt || s.createdAt)}${s.forwardedAt ? ` | encaminhada ${data(s.forwardedAt)}` : ''} | ${s.category} | etapa: ${etapas.get(s.stage) || s.stage} | origem: ${s.origin}`,
        `  cliente: ${s.customerName || 'sem nome'} (${s.customerPhone || 'sem telefone'}) | ${aviso}`,
        s.summary ? `  resumo: ${corta(s.summary, 500)}` : null,
        dados ? `  dados: ${corta(dados, 800)}` : null,
        s.conversationId ? `  conversa: ${s.conversationId}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });
    const funilComercial = r.resumo?.comercial;
    const numeros = funilComercial
      ? `Funil no período: ${funilComercial.leads} lead(s) | ${funilComercial.emQualificacao} em qualificação | ${funilComercial.encaminhados} encaminhado(s) | ${funilComercial.foraDoPerfil} fora do perfil | ${funilComercial.ganhos} ganho(s)\n\n`
      : '';
    return texto(`${numeros}${itens.length} solicitação(ões) em ${nomeFunil}, de ${r.periodo?.desde} a ${r.periodo?.ate}:\n\n${linhas.join('\n\n')}`);
  }
);

// ─── Ferramentas ─────────────────────────────────────────────

registrar(
  'listar_ferramentas',
  {
    title: 'Listar ferramentas da IA',
    description:
      'Ferramentas nativas do CRM ligadas ou não na empresa (restaurante: base de conhecimento, ' +
      'transferir para atendente, eventos personalizados; Comercial: base de conhecimento, ' +
      'transferir para atendente e qualificar_leads, o funil de oportunidades), o modo de ferramentas do WhatsApp do ' +
      'agente (CRM ou servidor MCP como o Reserve Maya) e a lista do que a IA recebe de fato. ' +
      'Traz a versao que ligar_ferramentas exige.',
    inputSchema: {
      agente_id: z.string().uuid().optional().describe('Mostra também o modo e o que a IA desse agente recebe.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id }) => {
    const agente = agente_id ? await resolverAgente(agente_id) : null;
    const r = await api('/api/mcp-config/ferramentas', { agentId: agente?.id });
    const nativas = r.nativas.map((t) => `- ${t.nome} — ${t.rotulo}: ${t.ligada ? 'LIGADA' : 'desligada'}\n  ${t.oQueFaz}`).join('\n');
    const recebe = r.iaRecebe.map((t) => `- ${t.rotulo || t.nome} (${t.nome}, ${t.origem}${t.alteraDados ? ', altera dados' : ''})`).join('\n');
    return texto(
      [
        `Versão (para ligar_ferramentas): ${r.versao || '(nenhuma ligada)'}`,
        r.negocio === 'comercial' ? `Tipo de negócio: ${r.negocioRotulo || 'Comercial (SDR)'}` : null,
        `NATIVAS (valem para a empresa toda):\n${nativas}`,
        r.agente ? `MODO DO WHATSAPP do agente "${r.agente.nome}": ${r.agente.modo} — ${r.agente.modoExplicado}. Muda só na plataforma.` : null,
        `A IA RECEBE${r.agente ? ` (agente "${r.agente.nome}")` : ''}:\n${recebe || '- nada'}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'ligar_ferramentas',
  {
    title: 'Ligar ou desligar ferramentas nativas',
    description:
      'Liga ou desliga ferramentas nativas da empresa. Restaurante: buscar_conhecimento, ' +
      'transferir_para_humano, encaminhar_para_eventos (sem ela ligada, a IA não abre ' +
      'solicitação de evento personalizado: passa para um atendente). Comercial: ' +
      'buscar_conhecimento, transferir_para_humano e qualificar_leads (liga juntas as ferramentas ' +
      'do funil: registrar o interesse, qualificar, encaminhar ao especialista, fora do perfil). ' +
      'Nome que não existe no tipo da empresa é recusado. Integrações e o modo do WhatsApp mudam ' +
      'só na plataforma. Sem aplicar=true devolve a prévia.',
    inputSchema: {
      versao: z.string().describe('Versão lida em listar_ferramentas.'),
      ligar: z.array(z.enum(['buscar_conhecimento', 'transferir_para_humano', 'encaminhar_para_eventos', 'qualificar_leads'])).optional(),
      desligar: z.array(z.enum(['buscar_conhecimento', 'transferir_para_humano', 'encaminhar_para_eventos', 'qualificar_leads'])).optional(),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ versao, ligar, desligar, motivo, aplicar }) => {
    const r = await api('/api/mcp-config/ferramentas', {}, {
      metodo: 'POST',
      corpo: { versao, ligar: ligar || [], desligar: desligar || [], motivo, simular: !aplicar },
    });
    return texto(relatorioDaAlteracao(r));
  },
  { escreve: true, soAdmin: true }
);

// ─── Simulacao ───────────────────────────────────────────────

/** Uma ferramenta usada na simulacao, numa linha: consulta real, acao nao executada ou falha. */
function linhaDaFerramenta(f) {
  const nome = f.label && f.label !== f.name ? `${f.label} (${f.name})` : f.name;
  const args = argsEmLinha(f.args);
  const comArgs = `${nome}${args ? ` [${corta(args, 400)}]` : ''}`;
  if (f.simulated) return `  AÇÃO NÃO EXECUTADA (simulação): ${comArgs}`;
  if (!f.ok) {
    return `  FALHOU: ${comArgs} → ${f.explicacao?.motivo || f.erro || 'erro'}${f.explicacao?.oQueFazer ? ` (${f.explicacao.oQueFazer})` : ''}`;
  }
  return `  CONSULTA (real): ${comArgs} → ${corta(String(f.result || '').replace(/\s+/g, ' '), 400)}`;
}

/** US$ curto: 4 casas (ou 6 quando e centavo de centavo). */
function usd(v) {
  const n = Number(v) || 0;
  return `US$ ${n > 0 && n < 0.0001 ? n.toFixed(6) : n.toFixed(4)}`;
}

/** "1.234 entrada / 56 saída". */
function tokens(u) {
  const f = (n) => Number(n || 0).toLocaleString('pt-BR');
  return `${f(u?.entrada)} entrada / ${f(u?.saida)} saída`;
}

registrar(
  'listar_modelos',
  {
    title: 'Listar modelos de IA',
    description:
      'Modelo ativo do agente e os modelos que o Maestro roda, com fornecedor, preço (US$ por ' +
      'milhão de tokens de entrada e de saída), níveis de raciocínio e se a chave do fornecedor ' +
      'está cadastrada em Provedores (só sim/não). Só os com chave podem ser testados em ' +
      'simular_conversa. Confirme com o André qual testar antes de simular.',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id }) => {
    const agente = await resolverAgente(agente_id);
    const r = await api('/api/mcp-config/modelos', { agentId: agente.id });
    const preco = (m) =>
      m.precoEntradaUsd === null ? 'preço não cadastrado' : `US$ ${m.precoEntradaUsd} / ${m.precoSaidaUsd} por milhão (entrada / saída)`;
    const linha = (m) =>
      [
        `- ${m.modelo} (${m.rotulo}, ${m.fornecedor}) | ${preco(m)}`,
        m.raciocinio.length ? ` | raciocínio: ${m.raciocinio.join(', ')}` : '',
        m.saiEm ? ` | sai em ${m.saiEm}` : '',
      ].join('');
    const testaveis = r.modelos.filter((m) => m.podeTestar);
    const semChave = r.modelos.filter((m) => !m.podeTestar);
    const fornecedoresSemChave = [...new Set(semChave.map((m) => m.fornecedor))];
    return texto(
      [
        `Agente "${r.agente.nome}" | modelo ativo: ${r.ativo.modelo} (${r.ativo.rotulo}, ${r.ativo.fornecedor})` +
          (r.ativo.raciocinio ? ` | raciocínio: ${r.ativo.raciocinio}` : ''),
        r.ativo.salvoNaTela ? `Na tela está salvo ${r.ativo.salvoNaTela}, mas o Maestro roda o ativo acima.` : null,
        '',
        `PODEM SER TESTADOS (${testaveis.length}):`,
        ...testaveis.map(linha),
        fornecedoresSemChave.length ? `\nSem chave cadastrada (não testa): ${fornecedoresSemChave.join(', ')}.` : null,
        '\nPergunte ao André qual destes ele quer testar antes de chamar simular_conversa.',
      ]
        .filter((l) => l !== null)
        .join('\n')
    );
  },
  { soAdmin: true }
);

registrar(
  'simular_conversa',
  {
    title: 'Simular conversa (sem executar ações)',
    description:
      'Roda uma conversa no motor do Maestro como no atendimento real (mesmo prompt, modelo, ' +
      'base de conhecimento, roteiro e regras de encaminhamento) e devolve, mensagem a mensagem, ' +
      'as respostas da IA e as ferramentas que ela chamou, com os parâmetros. Consultas são ' +
      'REAIS (disponibilidade, informações da casa, base de conhecimento). AÇÕES NÃO EXECUTAM ' +
      '(reservar, alterar, cancelar, transferir, encaminhar para eventos): aparecem como "não ' +
      'executada", com os dados que iriam; para a IA, a reserva simulada volta confirmada como no ' +
      'sistema real, com o código fictício TESTE-4821. Nada sai no WhatsApp e nada fica no CRM; funciona com ' +
      'a IA desligada. Use para testar a saudação (com nomes diferentes ou sem nome), o fluxo de ' +
      'reserva e os encaminhamentos antes de ligar a IA. Com modelo=..., testa outro modelo só nesta ' +
      'simulação (confirme com o André antes; listar_modelos mostra os que podem). Mostra tokens e ' +
      'custo estimado de cada resposta. Gasta tokens do fornecedor: uma chamada por mensagem e por repetição.',
    inputSchema: {
      agente_id: z.string().uuid().describe('id do agente (listar_agentes).'),
      conexao_id: z.string().uuid().optional()
        .describe('WhatsApp usado nas consultas (ID do Reserve Maya). Padrão: o primeiro do agente com ID.'),
      nome_cliente: z.string().max(80).optional()
        .describe('Nome como viria do perfil do WhatsApp (teste emoji, maiúsculas, "Dra. Ana", só número...). Vazio = cliente sem nome.'),
      telefone_cliente: z.string().optional().describe('Telefone fictício com DDD (vai para as consultas que pedem telefone).'),
      mensagens: z.array(z.string().min(1)).min(1).max(12)
        .describe('Mensagens do cliente, em ordem (até 12). A IA responde uma de cada vez, como numa conversa.'),
      modelo: z.string().max(100).optional()
        .describe('Modelo só para esta simulação (ex: "claude-haiku-5-5"; ver listar_modelos). Vazio = o modelo ativo do agente.'),
      raciocinio: z.enum(['none', 'low', 'medium', 'high']).optional()
        .describe('Nível de raciocínio junto do modelo (só os que o modelo aceita; ver listar_modelos). Vazio = o do agente.'),
      repeticoes: z.number().int().min(1).max(5).optional()
        .describe('Rodar a mesma conversa N vezes em paralelo (1 a 5, padrão 1) para ver se a IA varia. Gasta N vezes.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ agente_id, conexao_id, nome_cliente, telefone_cliente, mensagens, modelo, raciocinio, repeticoes }) => {
    const agente = await resolverAgente(agente_id);
    const r = await api('/api/mcp-config/simular', {}, {
      metodo: 'POST',
      corpo: {
        agentId: agente.id,
        ...(conexao_id ? { inboxId: conexao_id } : {}),
        cliente: {
          ...(nome_cliente ? { nome: nome_cliente } : {}),
          ...(telefone_cliente ? { telefone: telefone_cliente } : {}),
        },
        mensagens,
        ...(modelo ? { modelo } : {}),
        ...(raciocinio ? { raciocinio } : {}),
        ...(repeticoes ? { repeticoes } : {}),
      },
    });

    const execucoes = r.repeticoes || [r];
    const primeira = execucoes[0];
    const custoTotal = r.repeticoes ? r.custoUsd : primeira.custoUsd;
    const blocosDe = (x) => x.turnos.map((t, i) =>
      [
        `── Mensagem ${i + 1}${t.ms ? ` (${(t.ms / 1000).toFixed(1)} s` : ''}${t.ms && t.uso ? ` | ${tokens(t.uso)} | ${usd(t.custoUsd)})` : t.ms ? ')' : ''} ──`,
        `CLIENTE: ${t.cliente}`,
        ...t.ferramentas.map(linhaDaFerramenta),
        ...t.partes.map((b) => `IA: ${b}`),
        t.silencio ? '(a IA ficou em silêncio de propósito: só emoji depois da despedida)' : null,
        t.semResposta ? `(sem resposta: ${t.semResposta})` : null,
        t.revisao ? `(revisão antes de enviar: ${t.revisao})` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
    const resumoDe = (x) =>
      [
        x.foiParaEquipeNa ? `A conversa foi para a equipe na mensagem ${x.foiParaEquipeNa}: depois disso a IA não responde.` : null,
        `Total da conversa: ${tokens(x.uso)} | custo estimado ${usd(x.custoUsd)}`,
      ].filter(Boolean);
    const corpo =
      execucoes.length === 1
        ? [...resumoDe(primeira), '', blocosDe(primeira).join('\n\n')]
        : execucoes.flatMap((x, k) => [
            '',
            `════ Repetição ${k + 1} de ${execucoes.length} ════`,
            ...resumoDe(x),
            '',
            blocosDe(x).join('\n\n'),
          ]);
    return texto(
      [
        `SIMULAÇÃO — nada foi enviado nem gravado. Agente "${agente.nome}" | modelo: ${primeira.modelo}${modelo ? ' (só neste teste)' : ''}`,
        `Nome enviado: ${nome_cliente ? `"${nome_cliente}"` : '(nenhum)'} → primeiro nome usado no {nome}: ${primeira.primeiroNome ?? 'sem nome (a saudação vai sem nome)'}`,
        primeira.avisos?.length ? `Avisos:\n${primeira.avisos.map((a) => `- ${a}`).join('\n')}` : null,
        execucoes.length > 1 ? `${execucoes.length} repetições | custo estimado somado: ${usd(custoTotal)}` : null,
        ...corpo,
      ]
        .filter((l) => l !== null)
        .join('\n')
    );
  },
  { soAdmin: true }
);

// ─── Qualificacao do lead (Comercial) ────────────────────────

/** Qualificacao legivel, campo a campo (nomes de alterar_qualificacao). */
function qualificacaoEmTexto(q) {
  const perguntas = (q.perguntas || []).length
    ? q.perguntas
        .map((p, i) => `  ${i + 1}. ${p.rotulo} [${p.obrigatoria ? 'OBRIGATÓRIA' : 'desejável'}]${p.pergunta ? ` — "${p.pergunta}"` : ''}`)
        .join('\n')
    : '  (nenhuma: a IA só entende o que o lead procura)';
  return [
    `interesse (conta como interesse; abre o card em Em qualificação): ${valor(q.interesse)}`,
    `nao_interesse (não conta): ${valor(q.naoInteresse)}`,
    `perguntas (obrigatórias travam o encaminhamento):\n${perguntas}`,
    `fora_do_perfil (vazio = a IA nunca desqualifica sozinha): ${valor(q.foraDoPerfil)}`,
    `mensagem_fora_do_perfil (variáveis {nome}, {empresa}): ${valor(q.mensagemForaDoPerfil)}`,
  ].join('\n');
}

registrar(
  'ver_qualificacao',
  {
    title: 'Ver a qualificação do lead (Comercial)',
    description:
      'Só empresa Comercial (SDR): quando o lead vira oportunidade (e o que não conta), as perguntas ' +
      'de qualificação (obrigatórias travam o encaminhamento ao especialista; desejáveis a IA faz se ' +
      'a conversa permitir) e quando ele está fora do perfil, com a mensagem de despedida. Traz a ' +
      'versao que alterar_qualificacao exige. O sistema escreve isso sozinho no roteiro da IA: não repita no prompt.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const r = await api('/api/comercial/qualificacao');
    if (r.tipo !== 'comercial') {
      return texto('Esta empresa é do tipo Restaurante: a qualificação do lead vale só para empresas do tipo Comercial (SDR).');
    }
    return texto(
      [
        `Versão (para alterar_qualificacao): ${r.versao}`,
        r.salva ? null : 'Ainda não foi salva: a IA usa o padrão abaixo.',
        qualificacaoEmTexto(r.qualificacao || {}),
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'alterar_qualificacao',
  {
    title: 'Alterar a qualificação do lead (Comercial)',
    description:
      'Só empresa Comercial (SDR). Altera só o que vier (o resto fica como está): interesse, ' +
      'nao_interesse, perguntas (lista INTEIRA nova, na ordem em que a IA pergunta; cada uma com ' +
      'rotulo curto, que vira o campo no card, pergunta de referência e obrigatoria), fora_do_perfil ' +
      'e mensagem_fora_do_perfil. Até 12 perguntas, rótulos sem repetir. Exige a versao de ' +
      'ver_qualificacao. Sem aplicar=true devolve a prévia (antes → depois). Fica no histórico ' +
      '(listar_alteracoes) e desfazer_alteracao volta.',
    inputSchema: {
      versao: z.string().describe('Versão lida em ver_qualificacao.'),
      interesse: z.string().optional().describe('O que conta como interesse (abre o card). Até 1500 caracteres.'),
      nao_interesse: z.string().optional().describe('O que NÃO conta como interesse. Até 1500.'),
      perguntas: z
        .array(
          z.object({
            rotulo: z.string().describe('Nome curto do dado, ex.: "Porte da empresa" (até 60).'),
            pergunta: z.string().optional().describe('Como perguntar (referência; a IA adapta ao tom). Até 300.'),
            obrigatoria: z.boolean().describe('true = sem esta resposta a IA não encaminha.'),
          })
        )
        .optional()
        .describe('Lista inteira de perguntas (substitui a atual).'),
      fora_do_perfil: z.string().optional().describe('Quando o lead está fora do perfil ("" = a IA nunca desqualifica sozinha).'),
      mensagem_fora_do_perfil: z.string().optional().describe('Despedida do lead fora do perfil. Variáveis {nome}, {empresa}. Até 600.'),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ versao, interesse, nao_interesse, perguntas, fora_do_perfil, mensagem_fora_do_perfil, motivo, aplicar }) => {
    const atual = await api('/api/comercial/qualificacao');
    if (atual.tipo !== 'comercial') {
      throw new Error('Esta empresa é do tipo Restaurante: a qualificação vale só para empresas do tipo Comercial (SDR).');
    }
    const q = atual.qualificacao || {};
    const nova = {
      interesse: interesse ?? q.interesse ?? '',
      naoInteresse: nao_interesse ?? q.naoInteresse ?? '',
      perguntas: perguntas
        ? perguntas.map((p) => ({ rotulo: p.rotulo, pergunta: p.pergunta ?? '', obrigatoria: p.obrigatoria }))
        : q.perguntas || [],
      foraDoPerfil: fora_do_perfil ?? q.foraDoPerfil ?? '',
      mensagemForaDoPerfil: mensagem_fora_do_perfil ?? q.mensagemForaDoPerfil ?? '',
    };
    const r = await api('/api/comercial/qualificacao', {}, {
      metodo: 'PUT',
      corpo: { ...nova, versao, motivo, simular: !aplicar },
    });
    return texto(relatorioDaAlteracao(r));
  },
  { escreve: true, soAdmin: true }
);

// ─── Módulo de avaliação (pós-visita) ────────────────────────

/** Nome do MCP, rótulo da tela e o campo da resposta de /api/mcp-config/avaliacao. */
const CAMPOS_AVALIACAO = [
  ['saudacao_inicial', 'Saudação inicial (a primeira mensagem, que pede a avaliação)', 'saudacao'],
  ['prompt_feedback', 'Prompt de feedback (como a IA pede a nota e o comentário)', 'promptFeedback'],
  ['prompt_criterio', 'Prompt de critério de resposta (o que fazer conforme a nota)', 'promptCriterio'],
  ['resposta_final', 'Resposta final ao cliente (encerramento, com o link quando couber)', 'respostaFinal'],
  ['link_google', 'Link do Google', 'linkGoogle'],
  ['link_tripadvisor', 'Link do TripAdvisor', 'linkTripadvisor'],
];

registrar(
  'ver_avaliacao',
  {
    title: 'Ver a configuração do módulo de avaliação',
    description:
      'Módulo de avaliação pós-visita (o fluxo do n8n que pede a nota ao cliente e, se ele gostou, o convida a ' +
      'avaliar no Google): os 4 textos que a IA da avaliação usa (saudação inicial, prompt de feedback, prompt de ' +
      'critério de resposta, resposta final) e os links do Google e do TripAdvisor, com a "versao" que ' +
      'alterar_avaliacao exige. Mostra também, só para leitura, se o módulo está ligado (decisão do super-admin), ' +
      'a hora do envio, a conexão, a espera e o resumo semanal (mudam na plataforma). Resultado: listar_avaliacoes.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    const r = await api('/api/mcp-config/avaliacao');
    const campos = CAMPOS_AVALIACAO.map(([nome, rotulo, chave]) => `- ${nome} — ${rotulo} [até ${r.limites?.[nome]} caracteres]\n  valor atual: ${valor(r[chave], 4000)}`);
    return texto(
      [
        `Módulo de avaliação: ${r.moduloLigado ? 'LIGADO' : 'DESLIGADO (ligar é do super-admin, na plataforma)'} | envio diário às ${r.horaDoEnvio}h | conexão: ${r.conexao || 'todas as conexões ativas com Reserve Maya'} | espera para juntar mensagens: ${r.esperaSegundos}s | resumo semanal por e-mail: ${r.resumoSemanal ? 'ligado' : 'desligado'}`,
        r.salva ? null : 'A configuração ainda não foi salva: o fluxo recebe os campos em branco.',
        `Versão (para alterar_avaliacao): ${r.versao}`,
        `Textos e links (nome para alterar_avaliacao):\n${campos.join('\n')}`,
        r.promptCriterio && !r.criterioProtegeNotaBaixa
          ? '⚠ O critério não diz que o link do Google/TripAdvisor NÃO vai para quem deu nota baixa. Sem isso, a IA pode pedir avaliação pública a um cliente insatisfeito.'
          : null,
        'Antes de propor mudança, veja o resultado em listar_avaliacoes (e ler_conversa numa avaliação para ver como o fluxo conversou).',
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

registrar(
  'alterar_avaliacao',
  {
    title: 'Alterar os textos e links do módulo de avaliação',
    description:
      'Altera só o que vier: saudacao_inicial, prompt_feedback, prompt_criterio, resposta_final, link_google, ' +
      'link_tripadvisor ("" ou null limpa). Mesmos limites da tela. O fluxo do n8n passa a usar o texto novo na ' +
      'próxima avaliação. Não liga nem desliga o módulo e não mexe em hora, conexão, espera ou e-mails (isso é na ' +
      'plataforma). Exige a versao de ver_avaliacao. Sem aplicar=true devolve a prévia, com avisos (texto que ficaria ' +
      'vazio, critério sem a proteção do link para nota baixa, link que não parece do Google/TripAdvisor); gravar com ' +
      'aviso exige confirmar_avisos=true (mostre ao André antes). Fica no histórico; desfazer_alteracao volta.',
    inputSchema: {
      versao: z.string().describe('Versão lida em ver_avaliacao.'),
      motivo: MOTIVO,
      mudancas: z
        .object({
          saudacao_inicial: z.string().nullable().optional().describe('A primeira mensagem, que pede a avaliação.'),
          prompt_feedback: z.string().nullable().optional().describe('Como a IA pede a nota e o comentário.'),
          prompt_criterio: z.string().nullable().optional().describe('O que fazer conforme a nota (promotor, neutro, detrator).'),
          resposta_final: z.string().nullable().optional().describe('Encerramento, com o link quando couber.'),
          link_google: z.string().nullable().optional().describe('Link de avaliação do perfil no Google (https://...).'),
          link_tripadvisor: z.string().nullable().optional().describe('Link do TripAdvisor (https://...).'),
        })
        .describe('Só o que muda.'),
      aplicar: APLICAR,
      confirmar_avisos: z.boolean().optional().describe('true = grava mesmo com avisos. Só depois de mostrar os avisos ao André.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ versao, motivo, mudancas, aplicar, confirmar_avisos }) => {
    const r = await api('/api/mcp-config/avaliacao', {}, {
      metodo: 'POST',
      corpo: { versao, motivo, mudancas, simular: !aplicar, confirmar_avisos: !!confirmar_avisos },
    });
    const avisos = (r.avisos || []).map((a) => `⚠ aviso: ${a}`);
    if (r.simulado) {
      return texto(
        [
          'PRÉVIA — nada foi gravado. Módulo de avaliação:',
          linhasDaMudanca(r).join('\n'),
          ...avisos,
          avisos.length
            ? 'Há avisos. Mostre a prévia e os avisos para aprovação. Se estiver certo assim, repita a mesma chamada com aplicar=true e confirmar_avisos=true.'
            : 'Mostre esta prévia para aprovação. Para gravar, repita a mesma chamada com aplicar=true.',
        ].join('\n\n')
      );
    }
    return texto(
      [
        `Aplicado. Módulo de avaliação (versão nova ${r.versao}): vale na próxima avaliação.`,
        linhasDaMudanca(r).join('\n'),
        `Para desfazer: desfazer_alteracao com alteracao_id=${r.alteracaoId}.`,
      ].join('\n\n')
    );
  },
  { escreve: true, soAdmin: true }
);

registrar(
  'listar_avaliacoes',
  {
    title: 'Listar as avaliações recebidas',
    description:
      'As avaliações que os clientes deram (nota de 1 a 5, sentimento, comentário, cliente, data da reserva, código ' +
      'e a conversa), das mais recentes para as mais antigas, com a média e o total do restaurante e os principais ' +
      'elogios e reclamações do período. Use para ver se os textos do módulo de avaliação estão funcionando antes ' +
      'de propor mudança; ler_conversa com o id da conversa mostra como o fluxo conversou.',
    inputSchema: {
      limite: z.number().int().min(1).max(100).optional().describe('Quantas trazer (padrão 30, máximo 100).'),
      nota: z.number().int().min(1).max(5).optional().describe('Só esta nota (1 a 5).'),
      sentimento: z.enum(['positivo', 'neutro', 'negativo']).optional(),
      busca: z.string().optional().describe('Texto no comentário, no nome do cliente ou no código da reserva.'),
      de: z.string().optional().describe('Data da RESERVA avaliada a partir de (AAAA-MM-DD), como o filtro da tela.'),
      ate: z.string().optional().describe('Data da reserva até (AAAA-MM-DD).'),
      periodo_dos_temas: z.enum(['dia', 'semana', 'mes']).optional().describe('Elogios e reclamações de qual período (padrão: mês).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ limite, nota, sentimento, busca, de, ate, periodo_dos_temas }) => {
    const [r, temas] = await Promise.all([
      api('/api/reviews', { limit: limite ?? 30, rating: nota, sentiment: sentimento, search: busca, dateFrom: de, dateTo: ate }),
      api('/api/reviews/temas', { periodo: periodo_dos_temas ?? 'mes' }),
    ]);
    const s = r.summary || {};
    const itens = r.data || [];
    const nome = (a) => a.customerName || a.client?.fullName || [a.client?.firstName, a.client?.lastName].filter(Boolean).join(' ') || 'cliente sem nome';
    const linhas = itens.map((a) => {
      const reserva = a.reservation?.reservedFor || a.reservationDate;
      return [
        `- ${data(a.createdAt)} | nota ${a.rating}/5 (${a.sentiment}) | ${nome(a)}${reserva ? ` | reserva ${data(reserva).slice(0, 10)}` : ''}${a.reservationCode ? ` | código ${a.reservationCode}` : ''}${a.source && a.source !== 'ai' ? ` | registrada por ${a.source === 'agent' ? 'atendente' : 'manual'}` : ''}`,
        `  comentário: ${a.comment ? valor(a.comment, 600) : '(sem comentário)'}`,
        a.conversationId ? `  conversa: ${a.conversationId}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });
    const tema = (t) => `${t.tema} (${t.total})${t.exemplos?.length ? `: ${t.exemplos.map((x) => `"${x}"`).join(' / ')}` : ''}`;
    const rotuloPeriodo = { dia: 'de hoje', semana: 'dos últimos 7 dias', mes: 'dos últimos 30 dias' }[temas.periodo] || '';
    return texto(
      [
        s.total
          ? `Restaurante: média ${String(s.average ?? '—').replace('.', ',')} de 5 em ${s.total} avaliação(ões) | positivas ${s.positivo} | neutras ${s.neutro} | negativas ${s.negativo}.`
          : 'Nenhuma avaliação recebida ainda.',
        itens.length
          ? `${r.pagination?.total ?? itens.length} encontrada(s) com esse filtro; mostrando ${itens.length}:\n\n${linhas.join('\n\n')}`
          : s.total
            ? 'Nenhuma avaliação com esse filtro.'
            : null,
        temas.totalAvaliacoes
          ? [
              `Temas ${rotuloPeriodo} (${temas.totalAvaliacoes} avaliação(ões), ${temas.totalComComentario} com comentário):`,
              `  Elogios: ${(temas.elogios || []).map(tema).join(' | ') || 'nenhum'}`,
              `  Reclamações: ${(temas.reclamacoes || []).map(tema).join(' | ') || 'nenhuma'}`,
            ].join('\n')
          : null,
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }
);

// ─── Historico das alteracoes ────────────────────────────────

registrar(
  'listar_alteracoes',
  {
    title: 'Listar alterações feitas pelo MCP',
    description:
      'Histórico das alterações na base de conhecimento, nas regras, nas ferramentas, na Agenda, na Personalidade e no módulo de avaliação (pelo MCP) e ' +
      'na qualificação do Comercial (esta também quando salva pela tela), com o antes, o depois e o motivo. O id de cada uma é o que ' +
      'desfazer_alteracao recebe. O prompt tem histórico próprio (ver_prompt).',
    inputSchema: {
      entidade: z.enum(['faq', 'regra', 'ferramentas', 'agenda', 'agenda_categoria', 'qualificacao', 'personalidade', 'avaliacao']).optional(),
      limite: z.number().int().min(1).max(100).optional().describe('Padrão 30.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ entidade, limite }) => {
    const r = await api('/api/mcp-config/alteracoes', { entidade, limite });
    const itens = r.data || [];
    if (itens.length === 0) return texto('Nenhuma alteração registrada.');
    const linhas = itens.map((c) =>
      [
        `- id: ${c.id} | ${data(c.quando)} | ${c.entidade} | ${c.acao}${c.registro ? ` | registro ${c.registro}` : ''}${c.desfeitaEm ? ` | DESFEITA em ${data(c.desfeitaEm)}` : ''}`,
        `  motivo: "${c.motivo}"`,
        ...linhasDaMudanca(c),
      ].join('\n')
    );
    return texto(`${itens.length} alteração(ões):\n\n${linhas.join('\n\n')}`);
  }
);

registrar(
  'desfazer_alteracao',
  {
    title: 'Desfazer alteração',
    description:
      'Volta uma alteração da base de conhecimento, de uma regra, das ferramentas, da Agenda, da Personalidade, do módulo de avaliação ou da qualificação ' +
      '(listar_alteracoes). Só funciona se o registro ainda está como a alteração deixou; se ' +
      'mudou depois, é recusado para não apagar a mudança nova. Sem aplicar=true devolve a prévia.',
    inputSchema: {
      alteracao_id: z.string().uuid().describe('id em listar_alteracoes (ou o que a alteração devolveu).'),
      motivo: MOTIVO,
      aplicar: APLICAR,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  async ({ alteracao_id, motivo, aplicar }) => {
    const r = await api('/api/mcp-config/alteracoes', {}, {
      metodo: 'POST',
      corpo: { id: alteracao_id, motivo, simular: !aplicar },
    });
    return texto(relatorioDaAlteracao(r));
  },
  { escreve: true, soAdmin: true }
);

// ─── Super-admin: entre restaurantes ─────────────────────────

if (admin) {
  server.registerTool(
    'buscar_telefone',
    {
      title: 'Onde este telefone aparece',
      description:
        'Procura um telefone em TODOS os restaurantes: como cliente (com a ultima conversa), ' +
        'como o WhatsApp do restaurante ou como usuario da equipe. Use pra descobrir o ' +
        'restaurante_id antes das outras ferramentas.',
      inputSchema: {
        telefone: z.string().describe('Com DDD, ex: 62999197953 (com ou sem 55, com ou sem o 9).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ telefone }) => {
      if (chaveTelefone(telefone).length < 8) throw new Error('Telefone curto demais: informe com DDD.');
      const onde = await admin.ondeApareceTelefone(telefone);
      const partes = [];
      if (onde.clientes.length) {
        partes.push(
          'Cliente em:\n' +
            onde.clientes
              .map(
                (c) =>
                  `- ${nomeRestaurante(c.restaurante)}: ${c.nome} (${c.telefone}), ${c.conversas} conversa(s)` +
                  `${c.ultimaConversaEm ? `, ultima em ${data(c.ultimaConversaEm)}` : ''}`
              )
              .join('\n')
        );
      }
      if (onde.conexoes.length) {
        partes.push(
          'WhatsApp do restaurante:\n' +
            onde.conexoes
              .map((c) => `- ${nomeRestaurante(c.restaurante)}: conexao "${c.nome}" (${c.telefone}, ${c.status || 'sem status'})`)
              .join('\n')
        );
      }
      if (onde.usuarios.length) {
        partes.push(
          'Usuario da equipe:\n' +
            onde.usuarios
              .map(
                (u) =>
                  `- ${u.restaurante ? nomeRestaurante(u.restaurante) : 'sem restaurante'}: ${u.nome}` +
                  `${u.papeis.length ? ` (${u.papeis.join(', ')})` : ''}`
              )
              .join('\n')
        );
      }
      return texto(partes.length ? partes.join('\n\n') : `O telefone ${telefone} nao aparece em nenhum restaurante.`);
    }
  );

  if (admin.regrasGlobais) {
    server.registerTool(
      'ver_regras_globais',
      {
        title: 'Ver as regras globais da IA',
        description:
          'O que a IA da plataforma (Maestro) recebe de forma GLOBAL, igual para todas as empresas de um tipo: as regras de ' +
          'conversa ("Como responder"), o roteiro das ferramentas ("quando e como usar", com todas as ferramentas do tipo ' +
          'ligadas) e o contexto de cada mensagem. O que é de cada empresa aparece [entre colchetes]. Também diz de onde vem ' +
          'cada parte e onde se muda. As regras globais ficam no código: mudam numa versão nova do sistema (combine com o ' +
          'André). O texto completo de UMA empresa: ver_o_que_a_ia_recebe.',
        inputSchema: {
          tipo: z.enum(['restaurante_reserve_maya', 'restaurante', 'comercial']).optional()
            .describe('Padrão: restaurante_reserve_maya.'),
          parte: z.enum(['tudo', 'regras', 'ferramentas', 'contexto']).optional().describe('Padrão: tudo (menos o calendário do contexto).'),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ tipo, parte }) => {
        const r = admin.regrasGlobais(tipo ?? 'restaurante_reserve_maya');
        const origem = r.origem.map((o, i) => `${i + 1}. ${o.parte} [${o.escopo}]: ${o.onde}`).join('\n');
        const p = parte ?? 'tudo';
        const blocos = [
          `Regras globais da IA — ${r.rotulo}`,
          `Como o texto da IA é montado (na ordem):\n${origem}`,
          p === 'tudo' || p === 'regras' ? `===== COMO RESPONDER (global) =====\n${r.regras}` : null,
          p === 'tudo' || p === 'ferramentas' ? `===== FERRAMENTAS: QUANDO E COMO USAR (global; [colchetes] = de cada empresa) =====\n${r.ferramentas}` : null,
          p === 'contexto' ? `===== CONTEXTO (gerado a cada mensagem) =====\n${r.contexto}` : null,
        ];
        return texto(blocos.filter(Boolean).join('\n\n'));
      }
    );
  }

  server.registerTool(
    'listar_restaurantes',
    {
      title: 'Listar restaurantes',
      description:
        'Restaurantes da plataforma com id e os WhatsApps (conexoes) de cada um, com o ID do ' +
        'restaurante no Reserve Maya quando a conexao tem. Filtre pelo nome.',
      inputSchema: {
        busca: z.string().optional().describe('Parte do nome do restaurante.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ busca }) => {
      const lista = await admin.listarRestaurantes(busca);
      if (lista.length === 0) return texto('Nenhum restaurante encontrado.');
      const linhas = lista.map(
        (r) =>
          `- ${nomeRestaurante(r)}${r.ativo ? '' : ' — DESATIVADO'}\n` +
          `  WhatsApp: ${
            r.conexoes
              .map(
                (c) =>
                  `${c.nome} (${c.telefone || 'sem numero'}, ${c.status || 'sem status'}` +
                  `${c.idReserveMaya ? `, ID Reserve Maya: ${c.idReserveMaya}` : ''})`
              )
              .join('; ') || 'nenhum'
          }`
      );
      return texto(`${lista.length} restaurante(s):\n\n${linhas.join('\n')}`);
    }
  );
}

  return server;
}
