import IORedis from 'ioredis';

// Conexao publisher (pode compartilhar com BullMQ)
let publisher: IORedis | null = null;

function getPublisher(): IORedis {
  if (!publisher || publisher.status === 'end' || publisher.status === 'close') {
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    publisher = new IORedis(redisUrl, {
      maxRetriesPerRequest: null, // nao falha comandos em caso de retry
      enableReadyCheck: true,
      lazyConnect: false,
      retryStrategy: (times: number) => Math.min(times * 200, 2000),
    });
    publisher.on('error', (err) => {
      console.error('[Realtime] Publisher error:', err.message);
    });
    publisher.on('end', () => {
      console.warn('[Realtime] Publisher connection ended: proxima publicacao reconecta');
      publisher = null;
    });
    publisher.on('ready', () => {
      console.log('[Realtime] Publisher conectado');
    });
  }
  return publisher;
}

// Cada subscriber precisa de uma conexao dedicada (IORedis em modo subscribe nao aceita outros comandos)
export function createSubscriber(): IORedis {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const sub = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 200, 2000),
  });
  sub.on('error', (err) => {
    console.error('[Realtime] Subscriber error:', err.message);
  });
  return sub;
}

// ─── Uma linha com o Redis por servidor ─────────────────────────────────────
//
// Antes cada aba aberta (cada SSE) criava a sua propria conexao de escuta com o
// Redis. Agora o processo tem UMA conexao de escuta e reparte as mensagens
// entre as abas pelo canal do restaurante. O ioredis reassina os canais sozinho
// quando a conexao volta.

interface OuvinteCanal {
  mensagem: (mensagem: string) => void;
  /** A conexao de escuta acabou de vez: quem ouvia deve fechar (o navegador reabre). */
  fim: () => void;
}

interface HubTempoReal {
  sub: IORedis;
  ouvintes: Map<string, Set<OuvinteCanal>>;
}

// No globalThis: o mesmo hub para todas as rotas do processo (e no dev, entre recargas).
const globalHub = globalThis as unknown as { __hubTempoReal?: HubTempoReal };

function avisarFim(ouvintes: Iterable<OuvinteCanal>): void {
  for (const o of ouvintes) {
    try {
      o.fim();
    } catch {
      /* quem ouvia ja saiu */
    }
  }
}

function hubTempoReal(): HubTempoReal {
  const atual = globalHub.__hubTempoReal;
  if (atual && atual.sub.status !== 'end') return atual;

  const hub: HubTempoReal = { sub: createSubscriber(), ouvintes: new Map() };
  hub.sub.on('message', (canal: string, mensagem: string) => {
    const ouvintes = hub.ouvintes.get(canal);
    if (!ouvintes) return;
    for (const o of ouvintes) {
      try {
        o.mensagem(mensagem);
      } catch (err) {
        console.warn('[Realtime] ouvinte falhou:', (err as Error)?.message);
      }
    }
  });
  hub.sub.on('end', () => {
    console.warn('[Realtime] conexao de escuta encerrada: as abas reconectam');
    if (globalHub.__hubTempoReal === hub) globalHub.__hubTempoReal = undefined;
    const todos = [...hub.ouvintes.values()].flatMap((s) => [...s]);
    hub.ouvintes.clear();
    avisarFim(todos);
  });
  globalHub.__hubTempoReal = hub;
  return hub;
}

/**
 * Passa a receber as mensagens de um canal. Devolve a funcao que para de
 * receber (a ultima a sair do canal desassina no Redis). Lanca se o Redis
 * recusar a assinatura.
 */
export async function assinarCanal(
  canal: string,
  mensagem: (mensagem: string) => void,
  fim: () => void
): Promise<() => void> {
  const hub = hubTempoReal();
  let ouvintes = hub.ouvintes.get(canal);
  const primeiro = !ouvintes;
  if (!ouvintes) {
    ouvintes = new Set();
    hub.ouvintes.set(canal, ouvintes);
  }
  const ouvinte: OuvinteCanal = { mensagem, fim };
  ouvintes.add(ouvinte);

  if (primeiro) {
    try {
      await hub.sub.subscribe(canal);
    } catch (err) {
      // Ninguem deste canal ficou assinado: todos saem (o navegador reabre).
      const doCanal = hub.ouvintes.get(canal);
      hub.ouvintes.delete(canal);
      if (doCanal) avisarFim([...doCanal].filter((o) => o !== ouvinte));
      throw err;
    }
  }

  let saiu = false;
  return () => {
    if (saiu) return;
    saiu = true;
    const doCanal = hub.ouvintes.get(canal);
    if (!doCanal) return;
    doCanal.delete(ouvinte);
    if (doCanal.size === 0) {
      hub.ouvintes.delete(canal);
      hub.sub.unsubscribe(canal).catch(() => {});
    }
  };
}

/** Quantas abas ouvem cada canal neste processo (diagnostico). */
export function ouvintesPorCanal(): Record<string, number> {
  const hub = globalHub.__hubTempoReal;
  if (!hub) return {};
  return Object.fromEntries([...hub.ouvintes.entries()].map(([canal, s]) => [canal, s.size]));
}

export type RealtimeEvent =
  | { type: 'message:new'; conversationId: string; message: unknown }
  // Alguem da equipe abriu a conversa: as mensagens do cliente ficaram lidas.
  | { type: 'conversation:read'; conversationId: string }
  | { type: 'message:delete'; conversationId: string; messageId: string }
  | { type: 'message:update'; conversationId: string; messageId: string; patch: Record<string, unknown> }
  | { type: 'conversation:update'; conversationId: string }
  // Nova execucao (ou status novo) do fluxo de IA: aba "Logs da IA" recarrega.
  | { type: 'execution:log'; conversationId: string; executionUrl?: string | null }
  | { type: 'note:new'; conversationId: string; note: unknown }
  // Calendario do Reserve Maya mudou (aviso calendar-sync, v1.99): a Agenda da Casa recarrega.
  | { type: 'agenda:atualizada' }
  // Transferencia de conversa. targetUserId = agente alvo (null = foi pra fila
  // do departamento). O cliente decide a quem notificar: status 'pending'
  // (fila) -> todos; alvo direto -> so o agente cujo id bate com targetUserId.
  | {
      type: 'conversation:transferred';
      conversationId: string;
      targetUserId: string | null;
      status: 'pending' | 'active';
      clientName: string | null;
    };

export function channelForCompany(companyId: string): string {
  return `realtime:company:${companyId}`;
}

export async function publishEvent(companyId: string, event: RealtimeEvent): Promise<void> {
  try {
    const channel = channelForCompany(companyId);
    const result = await getPublisher().publish(channel, JSON.stringify(event));
    // Publish retorna numero de subscribers que receberam o evento. Logamos
    // sempre pra facilitar diagnostico quando o frontend nao atualiza em tempo real.
    console.log(`[Realtime] publish ${event.type} em ${channel}: ${result} subscriber(s)`);
  } catch (err) {
    console.error('[Realtime] publish falhou:', event.type, err);
  }
}
