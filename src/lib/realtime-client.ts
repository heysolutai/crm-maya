'use client';

/**
 * Tempo real na tela: UMA conexao (EventSource) por aba, dividida por quem
 * precisa (lista de conversas, contador de nao lidas do menu...).
 *
 * Tres cuidados que antes faltavam:
 *  - o restaurante vai na URL (?companyId=): o super admin "visualizando como"
 *    recebia 401 e ficava para sempre em "Modo degradado";
 *  - resposta de erro (401, 502 do proxy durante um deploy) faz o navegador
 *    DESISTIR da conexao. Aqui ela e reaberta sozinha, com espera crescente;
 *  - aba que volta a ficar visivel (ou internet que volta) reconecta na hora.
 */

export type EstadoTempoReal = 'connected' | 'connecting' | 'disconnected';

/** Evento publicado pelo servidor (src/lib/realtime.ts, RealtimeEvent). */
export interface EventoTempoReal {
  type: string;
  conversationId?: string;
  [campo: string]: unknown;
}

export interface AssinanteTempoReal {
  evento?: (evento: EventoTempoReal) => void;
  /** reconectou = a conexao voltou depois de cair (pode ter perdido eventos no meio). */
  estado?: (estado: EstadoTempoReal, info: { reconectou: boolean }) => void;
}

/** Espera antes de reabrir: 2s, 4s, 8s, 16s e depois a cada 30s. */
export function esperaParaReabrir(tentativa: number): number {
  return Math.min(30_000, 2_000 * 2 ** Math.max(0, tentativa));
}

export function urlDoTempoReal(companyId: string): string {
  return `/api/conversations/events?companyId=${encodeURIComponent(companyId)}`;
}

let fonte: EventSource | null = null;
let empresa: string | null = null;
let estado: EstadoTempoReal = 'disconnected';
let jaConectou = false;
let tentativa = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let ouvindoJanela = false;
const assinantes = new Set<AssinanteTempoReal>();

function avisarEstado(novo: EstadoTempoReal, reconectou = false): void {
  estado = novo;
  for (const a of [...assinantes]) {
    try {
      a.estado?.(novo, { reconectou });
    } catch (err) {
      console.warn('[TempoReal] assinante falhou:', err);
    }
  }
}

function limparTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function fechar(): void {
  if (fonte) {
    fonte.close();
    fonte = null;
  }
}

function abrir(): void {
  limparTimer();
  fechar();
  if (!empresa || typeof window === 'undefined' || typeof EventSource === 'undefined') return;

  avisarEstado('connecting');
  const atual = new EventSource(urlDoTempoReal(empresa));
  fonte = atual;

  atual.addEventListener('open', () => {
    if (fonte !== atual) return;
    tentativa = 0;
    const reconectou = jaConectou;
    jaConectou = true;
    avisarEstado('connected', reconectou);
  });

  atual.addEventListener('message', (evt: MessageEvent) => {
    if (fonte !== atual) return;
    let dados: EventoTempoReal;
    try {
      dados = JSON.parse(String(evt.data)) as EventoTempoReal;
    } catch {
      return;
    }
    if (!dados || typeof dados.type !== 'string') return;
    for (const a of [...assinantes]) {
      try {
        a.evento?.(dados);
      } catch (err) {
        console.warn('[TempoReal] assinante falhou:', err);
      }
    }
  });

  atual.addEventListener('error', () => {
    if (fonte !== atual) return;
    avisarEstado('disconnected');
    // Queda no meio: o navegador tenta de novo sozinho. Resposta de erro: ele
    // desiste (CLOSED) e a reabertura fica por nossa conta.
    if (atual.readyState === EventSource.CLOSED) agendarReabertura();
  });
}

function agendarReabertura(): void {
  limparTimer();
  fechar();
  const espera = esperaParaReabrir(tentativa);
  tentativa++;
  timer = setTimeout(abrir, espera);
}

/** Voltou para a aba ou a internet voltou: se estava fora, tenta ja. */
function tentarAgora(): void {
  if (!empresa || !assinantes.size) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (estado === 'disconnected' && (timer || !fonte || fonte.readyState === EventSource.CLOSED)) {
    tentativa = 0;
    abrir();
  }
}

function ouvirJanela(): void {
  if (ouvindoJanela || typeof window === 'undefined') return;
  ouvindoJanela = true;
  document.addEventListener('visibilitychange', tentarAgora);
  window.addEventListener('online', tentarAgora);
}

/**
 * Passa a receber os eventos do restaurante. O estado atual chega na hora.
 * Devolve a funcao para sair; o ultimo a sair fecha a conexao.
 */
export function assinarTempoReal(companyId: string, assinante: AssinanteTempoReal): () => void {
  ouvirJanela();
  if (empresa !== companyId) {
    // Outro restaurante (super admin trocou): conexao nova.
    limparTimer();
    fechar();
    empresa = companyId;
    jaConectou = false;
    tentativa = 0;
    estado = 'disconnected';
  }
  assinantes.add(assinante);
  if (!fonte && !timer) {
    // Abre agora: todos (inclusive este) recebem "connecting" e depois o resultado.
    abrir();
  } else {
    try {
      assinante.estado?.(estado, { reconectou: false });
    } catch (err) {
      console.warn('[TempoReal] assinante falhou:', err);
    }
  }

  let saiu = false;
  return () => {
    if (saiu) return;
    saiu = true;
    assinantes.delete(assinante);
    if (assinantes.size === 0) {
      limparTimer();
      fechar();
      empresa = null;
      jaConectou = false;
      tentativa = 0;
      estado = 'disconnected';
    }
  };
}

export function estadoDoTempoReal(): EstadoTempoReal {
  return estado;
}
