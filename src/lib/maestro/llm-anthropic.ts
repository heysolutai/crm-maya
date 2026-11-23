import Anthropic from '@anthropic-ai/sdk'
import type { MensagemChat } from './historico'
import { ErroModelo, TIMEOUT_CHAMADA_MS, type ChamadaTool, type Dialogo, type RespostaModelo } from './llm-comum'

/**
 * Formato Messages da Anthropic (Claude), com o SDK oficial.
 *
 * O loop modelo <-> ferramentas e o mesmo de llm.ts; aqui so muda o formato:
 *   - `system` separado das mensagens; a primeira mensagem tem que ser do cliente;
 *   - o pedido de ferramentas volta inteiro (`content` da resposta, sem mexer:
 *     blocos de pensamento incluidos, senao a API recusa) e TODOS os resultados
 *     vao juntos numa unica mensagem do usuario;
 *   - sem temperatura (os modelos atuais recusam) e sem forcar ferramenta;
 *   - na volta final as ferramentas continuam declaradas com tool_choice none:
 *     tirar as ferramentas mudaria o pedido e invalidaria o pensamento ja feito.
 *
 * Raciocinio (`nivel`): "none" desliga o pensamento onde o modelo deixa (Haiku:
 * disabled; Sonnet 5.5: between_tools) e usa esforco baixo; os outros niveis
 * viram `output_config.effort`. Opus 5.5 nao desliga (a lista dele nao tem none).
 *
 * Retry: o SDK nao repete (maxRetries 0); quem repete e o llm.ts, com a mesma
 * regra dos outros fornecedores.
 */

const MAX_TOKENS = 8_000

/** Inicio neutro quando o historico comeca pela empresa (a API exige o cliente primeiro). */
const INICIO_DA_CONVERSA = '(início da conversa)'
/** Fecho neutro quando o historico termina pela empresa (resposta pre-preenchida e recusada). */
const CONTINUE = '(continue o atendimento)'

export interface ParamsAnthropic {
  apiKey: string
  modelo: string
  raciocinio: string | null
  system: string
  historico: MensagemChat[]
}

type Pensamento = { thinking?: unknown; output_config?: { effort: string } }

/** Parametros de pensamento por nivel; vazio = o padrao do modelo. */
export function pensamentoDoModelo(modelo: string, nivel: string | null): Pensamento {
  if (!nivel) return {}
  if (nivel === 'none') {
    if (/^claude-haiku-/i.test(modelo)) return { thinking: { type: 'disabled' }, output_config: { effort: 'low' } }
    if (/^claude-sonnet-5-5/i.test(modelo)) return { thinking: { type: 'between_tools' }, output_config: { effort: 'low' } }
    return { output_config: { effort: 'low' } }
  }
  return { output_config: { effort: nivel } }
}

/** Historico do Maestro -> mensagens da Anthropic (cliente primeiro e por ultimo, sem texto vazio). */
export function mensagensAnthropic(historico: MensagemChat[]): Anthropic.MessageParam[] {
  const mensagens: Anthropic.MessageParam[] = historico
    .filter((m) => m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.content }))
  if (mensagens.length === 0 || mensagens[0].role !== 'user') mensagens.unshift({ role: 'user', content: INICIO_DA_CONVERSA })
  if (mensagens[mensagens.length - 1].role !== 'user') mensagens.push({ role: 'user', content: CONTINUE })
  return mensagens
}

/** Erro do SDK -> ErroModelo (codigo curto, sem corpo nem chave). */
function erroDoSdk(e: unknown): ErroModelo {
  if (e instanceof ErroModelo) return e
  // Conexao vem antes: no SDK ela tambem e um APIError (sem status).
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new ErroModelo('modelo: tempo esgotado', 'tempo', true)
  if (e instanceof Anthropic.APIConnectionError) return new ErroModelo('modelo: falha de rede', 'rede', true)
  if (e instanceof Anthropic.APIError) {
    const status = typeof e.status === 'number' ? e.status : 0
    const tipo = (e.error as { error?: { type?: unknown } } | undefined)?.error?.type
    const sufixo = typeof tipo === 'string' && /^[a-z0-9_.-]{1,60}$/i.test(tipo) ? ` (${tipo})` : ''
    if (status === 401 || status === 403) return new ErroModelo(`modelo: HTTP ${status}${sufixo}`, 'chave_recusada', false, status)
    if (status === 402 || tipo === 'billing_error') return new ErroModelo(`modelo: HTTP ${status}${sufixo}`, 'sem_saldo', false, status)
    const repetir = status === 429 || status >= 500
    const erro = new ErroModelo(`modelo: HTTP ${status}${sufixo}`, 'http', repetir, status || undefined)
    const espera = Number(e.headers?.get?.('retry-after'))
    if (Number.isFinite(espera) && espera > 0) erro.esperaS = espera
    return erro
  }
  return new ErroModelo('modelo: falha inesperada', 'http', false)
}

function lerResposta(msg: Anthropic.Message): RespostaModelo {
  const textos: string[] = []
  const chamadas: ChamadaTool[] = []
  for (const bloco of msg.content) {
    if (bloco.type === 'text') textos.push(bloco.text)
    else if (bloco.type === 'tool_use') {
      chamadas.push({ id: bloco.id, nome: bloco.name, argsBrutos: JSON.stringify(bloco.input ?? {}) })
    }
  }
  const u = msg.usage
  const entrada = (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0)
  return {
    // Recusa do modelo: sem texto (o Maestro trata como resposta vazia).
    texto: msg.stop_reason === 'refusal' ? '' : textos.join('\n'),
    chamadas: msg.stop_reason === 'refusal' ? [] : chamadas,
    uso: { entrada, saida: u?.output_tokens ?? 0 },
    bruto: msg.content,
  }
}

/** Tentativa unica (o retry e do llm.ts). */
export function dialogoAnthropic(
  p: ParamsAnthropic,
  repetirUmaVez: <T>(prazo: number, tentar: (timeoutMs: number) => Promise<T>) => Promise<T>
): Dialogo {
  const client = new Anthropic({ apiKey: p.apiKey, maxRetries: 0, timeout: TIMEOUT_CHAMADA_MS })
  const mensagens = mensagensAnthropic(p.historico)
  const pensamento = pensamentoDoModelo(p.modelo, p.raciocinio)
  let resultados: Anthropic.ToolResultBlockParam[] = []

  return {
    async chamar(tools, soTexto, prazo) {
      const corpo = {
        model: p.modelo,
        max_tokens: MAX_TOKENS,
        system: p.system,
        messages: mensagens,
        // Cache automatico do prefixo (prompt + historico): as voltas do loop repetem tudo.
        cache_control: { type: 'ephemeral' },
        ...(tools.length > 0
          ? {
              tools: tools.map((t) => ({
                name: t.function.name,
                description: t.function.description,
                input_schema: t.function.parameters,
              })),
              tool_choice: { type: soTexto ? 'none' : 'auto' },
            }
          : {}),
        ...pensamento,
      } as unknown as Anthropic.MessageCreateParamsNonStreaming
      return repetirUmaVez(prazo, async (timeoutMs) => {
        try {
          return lerResposta(await client.messages.create(corpo, { timeout: timeoutMs }))
        } catch (e) {
          throw erroDoSdk(e)
        }
      })
    },
    anotarPedido(resp) {
      mensagens.push({ role: 'assistant', content: resp.bruto as Anthropic.ContentBlock[] })
      resultados = []
    },
    anotarResultado(c, texto) {
      resultados.push({ type: 'tool_result', tool_use_id: c.id, content: texto })
    },
    fecharResultados() {
      if (resultados.length > 0) mensagens.push({ role: 'user', content: resultados })
      resultados = []
    },
  }
}
