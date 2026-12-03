import type { FunctionDefinition } from '@/lib/ai-tools/types'

/**
 * Tipos comuns aos formatos de chamada do Maestro (Chat Completions,
 * Responses, Messages da Anthropic). O loop modelo <-> ferramentas (llm.ts) e
 * um so; cada formato implementa um `Dialogo`: chamar o modelo e anotar o
 * pedido de ferramentas e os resultados no historico DO SEU JEITO.
 */

export interface ChamadaTool {
  id: string
  nome: string
  /** JSON cru como o modelo mandou (o executor valida). */
  argsBrutos: string
}

export interface ResultadoFerramenta {
  ok: boolean
  /** Texto devolvido ao modelo. */
  texto: string
  /** true = a conversa acabou nesta ferramenta (ex: transferiu pra humano): a proxima volta e so texto. */
  encerra?: boolean
  /** true = nao rodou de verdade (playground). */
  simulada?: boolean
}

export type CodigoErroModelo = 'sem_chave' | 'chave_recusada' | 'sem_saldo' | 'tempo' | 'rede' | 'http' | 'resposta_invalida'

export class ErroModelo extends Error {
  /** Retry-After do fornecedor (segundos), quando ele mandou. */
  esperaS?: number
  /** Fornecedor que falhou (preenchido pelo loop do llm.ts), para a mensagem da tela. */
  fornecedor?: string
  /** Parametro que o fornecedor recusou (ex: reasoning_effort), quando ele diz. */
  param?: string
  readonly codigo: CodigoErroModelo
  readonly repetir: boolean
  readonly status?: number

  constructor(message: string, codigo: CodigoErroModelo, repetir: boolean, status?: number) {
    super(message)
    this.name = 'ErroModelo'
    this.codigo = codigo
    this.repetir = repetir
    this.status = status
  }
}

/** Uma volta do modelo, ja no formato comum. */
export interface RespostaModelo {
  texto: string
  chamadas: ChamadaTool[]
  uso: { entrada: number; saida: number }
  /** O que o formato precisa guardar para anotar o pedido (itens da Responses, blocos da Anthropic). */
  bruto?: unknown
}

/**
 * Conversa num formato. O loop chama `chamar` (soTexto = volta final sem
 * pedir ferramenta), e quando o modelo pede ferramentas: `anotarPedido`, um
 * `anotarResultado` por chamada (na ordem) e `fecharResultados`.
 */
export interface Dialogo {
  chamar(tools: FunctionDefinition[], soTexto: boolean, prazo: number): Promise<RespostaModelo>
  anotarPedido(resp: RespostaModelo): void
  anotarResultado(c: ChamadaTool, texto: string): void
  fecharResultados(): void
}

/** Teto de cada chamada ao modelo (o prazo total da conversa vem do llm.ts). */
export const TIMEOUT_CHAMADA_MS = 45_000
