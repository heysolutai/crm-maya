import { apiFetch } from '@/lib/api/client';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { assinarTempoReal, type EventoTempoReal } from '@/lib/realtime-client';
import { invokeFn } from '@/lib/api-functions';
import { useAuth } from './useAuth';
import { useEffectiveCompanyId } from './useEffectiveCompanyId';
import { useUserPermissions } from './useUserPermissions';
import { useToast } from './use-toast';
import { useEffect, useState, useRef, useCallback } from 'react';
import { getErrorMessage } from '@/utils/getErrorMessage';
import { formatarDuracao, prazoOtimista } from '@/components/conversations/ai-pause';
import { avisoDoFollowUp } from '@/lib/follow-up/aviso';
import type { EstadoAtendimento } from '@/lib/conversas/atendimento';

export type ConversationFilters = {
  /** Busca no servidor: nome do contato ou telefone (so digitos). */
  search?: string;
  status?: string;
  /** v1.112: quem atende agora (ia, aguardando, equipe, avaliacao, encerrada). Filtrado no servidor. */
  atendimento?: EstadoAtendimento;
  aiHandled?: boolean;
  /** true = so conversas com a IA pausada agora. */
  aiPaused?: boolean;
  /** Filtra pela data de inicio da conversa (startedAt), ISO. */
  startDate?: string;
  endDate?: string;
  tags?: string[];
  departmentId?: string;
  assignedTo?: string;
  inboxId?: string;
};

/**
 * Pausar: minutes omitido = tempo padrao da empresa; null = ate retomar.
 * Retomar: IA volta na hora.
 */
export type AIPauseRequest =
  | { conversationId: string; action: 'pause'; minutes?: number | null }
  | { conversationId: string; action: 'resume' };

interface AIPauseResponse {
  aiPaused: boolean;
  aiPausedUntil: string | null;
}

/** O minimo da conversa normalizada que o patch otimista da pausa precisa. */
interface CachedConversation {
  id: string;
  client?: ({ id: string } & Record<string, unknown>) | null;
}

/** Campos de pausa no shape normalizado (snake_case) do cliente da conversa. */
interface AIPauseClientPatch {
  ai_paused: boolean;
  ai_paused_until: string | null;
  ai_paused_at?: string | null;
  ai_paused_by?: string | null;
}

/** Resposta de POST /api/messages/[id]/retry, ja em linguagem do restaurante. */
export interface ResultadoReenvio {
  ok: boolean;
  /** A mensagem ja estava enviada (outra pessoa reenviou antes). */
  jaEnviada?: boolean;
  motivo?: string;
  oQueFazer?: string;
  podeTentarDeNovo?: boolean;
  /** Texto cru do erro: o servidor so manda pro super-admin. */
  erro?: string;
}

interface RespostaReenvio {
  ok?: unknown;
  code?: unknown;
  error?: unknown;
  motivo?: unknown;
  oQueFazer?: unknown;
  podeTentarDeNovo?: unknown;
  erro?: unknown;
}

const textoOuUndefined = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/**
 * "Tentar de novo" de uma mensagem que nao chegou no WhatsApp. Hook proprio
 * (nao depende do useConversations, que abre o SSE): a bolha usa direto. A
 * tela aberta atualiza pelo evento message:update que a rota publica.
 */
export function useReenviarMensagem() {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (messageId: string): Promise<ResultadoReenvio> => {
      const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/retry`, { method: 'POST' });
      const json: RespostaReenvio = await res.json().catch(() => ({}));
      if (res.ok) {
        return {
          ok: json.ok === true,
          motivo: textoOuUndefined(json.motivo),
          oQueFazer: textoOuUndefined(json.oQueFazer),
          podeTentarDeNovo: json.podeTentarDeNovo === true,
          erro: textoOuUndefined(json.erro),
        };
      }
      if (json.code === 'NOT_FAILED') return { ok: true, jaEnviada: true };
      // 4xx com mensagem pronta (IA pausada, tipo que nao reenvia, ja tentando...).
      if (res.status >= 400 && res.status < 500 && textoOuUndefined(json.error)) {
        return {
          ok: false,
          motivo: textoOuUndefined(json.motivo) ?? textoOuUndefined(json.error),
          oQueFazer: textoOuUndefined(json.oQueFazer),
          podeTentarDeNovo: false,
        };
      }
      throw new Error('Falha ao tentar de novo');
    },
    onSuccess: (r) => {
      if (r.ok) {
        toast({
          title: r.jaEnviada ? 'Esta mensagem já tinha sido enviada' : 'Mensagem enviada',
          description: r.jaEnviada ? undefined : 'Desta vez chegou no WhatsApp do cliente.',
        });
        return;
      }
      toast({
        title: 'Ainda não foi possível enviar',
        description: [r.motivo, r.oQueFazer].filter(Boolean).join(' ') || 'Tente de novo em alguns minutos.',
        variant: 'destructive',
      });
    },
    onError: () => {
      toast({
        title: 'Não deu para tentar de novo agora',
        description: 'Confira a internet deste computador e tente outra vez.',
        variant: 'destructive',
      });
    },
  });
}

export type ContagemAtendimento = Record<EstadoAtendimento, number> & { abertas: number; parcial: boolean };

/**
 * v1.112: quantas conversas em cada "quem atende", com os outros filtros da
 * tela (período, conexão, departamento, responsável, busca, etiquetas). A
 * chave começa com 'conversations': quando a lista recarrega, a contagem vem junto.
 */
export function useContagemAtendimento(filters?: Omit<ConversationFilters, 'status' | 'atendimento' | 'aiPaused'>) {
  const { user, role } = useAuth();
  const { effectiveCompanyId: companyId } = useEffectiveCompanyId();
  const { permissions } = useUserPermissions();
  return useQuery({
    queryKey: ['conversations', companyId, 'atendimento', filters],
    queryFn: async (): Promise<ContagemAtendimento | null> => {
      if (!companyId) return null;
      const params = new URLSearchParams({ companyId });
      // Mesma visibilidade da lista: quem só vê as próprias conversas conta só as próprias.
      if (role && !['super_admin', 'company_admin', 'manager'].includes(role) && permissions.conversation_access !== 'all' && user?.id) {
        params.set('assignedTo', user.id);
      } else if (filters?.assignedTo) {
        params.set('assignedTo', filters.assignedTo);
      }
      if (filters?.startDate) params.set('startDate', filters.startDate);
      if (filters?.endDate) params.set('endDate', filters.endDate);
      if (filters?.departmentId) params.set('departmentId', filters.departmentId);
      if (filters?.inboxId) params.set('inboxId', filters.inboxId);
      const termo = filters?.search?.trim();
      if (termo) params.set('search', termo.slice(0, 100));
      for (const tag of filters?.tags ?? []) params.append('tag', tag);
      const res = await apiFetch(`/api/conversations/atendimento?${params}`);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!companyId,
    staleTime: 15_000,
  });
}

export function useConversations(filters?: ConversationFilters) {
  const { user, role } = useAuth();
  const { effectiveCompanyId: companyId } = useEffectiveCompanyId();
  const { permissions } = useUserPermissions();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [realtimeStatus, setRealtimeStatus] = useState<'connected' | 'connecting' | 'disconnected'>('disconnected');
  // Polling so atua quando SSE esta caido. Indicador reflete o estado real
  // pra atendente saber se esta em modo degradado.
  const usePolling = realtimeStatus === 'disconnected';

  const [conversationMessages, setConversationMessages] = useState<{
    [conversationId: string]: {
      messages: any[];
      hasMore: boolean;
      isLoading: boolean;
      oldestCursor: string | null;
      initialLoaded: boolean;
    }
  }>({});

  const pollingIntervalRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ref "mirror" do state: permite que callbacks memoizados (useCallback com deps [])
  // leiam o estado mais recente sem recriar a funcao a cada render. Necessario
  // pra loadInitialMessages/loadOlderMessages nao invalidarem o effect do
  // useConversationScroll (que resetaria o scroll do usuario a cada render).
  const conversationMessagesRef = useRef(conversationMessages);

  // Normalize message from camelCase (Prisma) to snake_case (frontend Message type)
  const normalizeMessage = (m: any) => ({
    ...m,
    id: m.id,
    conversation_id: m.conversationId || m.conversation_id,
    message_text: m.messageText ?? m.message_text ?? null,
    message_type: m.messageType || m.message_type || 'text',
    sender_type: m.senderType || m.sender_type || 'client',
    sender_id: m.senderId || m.sender_id || null,
    media_url: m.mediaUrl || m.media_url || null,
    is_read: m.isRead ?? m.is_read ?? false,
    read_at: m.readAt || m.read_at || null,
    read_status: m.readStatus || m.read_status || null,
    quoted_message_id: m.quotedMessageId || m.quoted_message_id || null,
    uaz_message_id: m.uazMessageId || m.uaz_message_id || null,
    created_at: m.createdAt || m.created_at || null,
    metadata: m.metadata || null,
    sender: m.sender ? {
      full_name: m.sender.fullName || m.sender.full_name || null,
      avatar_url: m.sender.avatarUrl || m.sender.avatar_url || null,
    } : null,
    // Keep _optimistic flag if present
    _optimistic: m._optimistic || false,
  });

  // Converte uma nota em um item compativel com a lista de mensagens (ordenacao
  // por created_at) mas marcado com _isNote pra renderizar como sticky note.
  const normalizeNote = (n: any) => ({
    id: n.id,
    _isNote: true as const,
    conversation_id: n.conversationId || n.conversation_id,
    note: n.note,
    created_at: n.createdAt || n.created_at || null,
    creator: n.creator
      ? {
          full_name: n.creator.fullName ?? n.creator.full_name ?? null,
          avatar_url: n.creator.avatarUrl ?? n.creator.avatar_url ?? null,
        }
      : null,
  });

  const { data: conversations, isLoading, isFetching: isFetchingConversations } = useQuery({
    queryKey: ['conversations', companyId, filters],
    queryFn: async () => {
      if (!companyId) return [];

      const params = new URLSearchParams({ companyId });

      // If not admin/manager AND cannot see all conversations, filter by assigned
      if (role && !['super_admin', 'company_admin', 'manager'].includes(role) &&
          permissions.conversation_access !== 'all' && user?.id) {
        params.set('assignedTo', user.id);
      } else if (filters?.assignedTo) {
        params.set('assignedTo', filters.assignedTo);
      }

      if (filters?.status) params.set('status', filters.status);
      if (filters?.atendimento) params.set('atendimento', filters.atendimento);
      if (filters?.aiHandled !== undefined) params.set('aiHandled', String(filters.aiHandled));
      if (filters?.startDate) params.set('startDate', filters.startDate);
      if (filters?.endDate) params.set('endDate', filters.endDate);
      if (filters?.departmentId) params.set('departmentId', filters.departmentId);
      if (filters?.inboxId) params.set('inboxId', filters.inboxId);
      if (filters?.aiPaused) params.set('aiPaused', 'true');
      // Busca e etiquetas no SERVIDOR: antes filtrava so as 100 conversas ja
      // carregadas, e quem nao estava nelas "nao existia" na busca.
      const termo = filters?.search?.trim();
      if (termo) params.set('search', termo.slice(0, 100));
      for (const tag of filters?.tags ?? []) params.append('tag', tag);

      const res = await apiFetch(`/api/conversations?${params}`);
      if (!res.ok) throw new Error('Failed to fetch conversations');
      let results = await res.json();

      // Fetch unread counts
      const conversationIds = results.map((c: any) => c.id);
      const countMap: Record<string, number> = {};

      if (conversationIds.length > 0) {
        try {
          const unreadRes = await apiFetch(`/api/unread-messages?conversationIds=${conversationIds.join(',')}`);
          if (unreadRes.ok) {
            const unreadData = await unreadRes.json();
            Object.assign(countMap, unreadData);
          }
        } catch { /* ignore */ }
      }

      results = results.map((conv: any) => {
        const lastMsg = conv.messages?.[0] || null;
        // Normalize client fields from camelCase (Prisma) to snake_case (frontend types)
        const client = conv.client ? {
          id: conv.client.id,
          first_name: conv.client.firstName || conv.client.first_name || '',
          last_name: conv.client.lastName || conv.client.last_name || null,
          phone: conv.client.phone || null,
          whatsapp_lid: conv.client.whatsappLid || conv.client.whatsapp_lid || null,
          email: conv.client.email || null,
          avatar_url: conv.client.avatarUrl || conv.client.avatar_url || null,
          ai_paused: conv.client.aiPaused ?? conv.client.ai_paused ?? false,
          ai_paused_until: conv.client.aiPausedUntil ?? conv.client.ai_paused_until ?? null,
          ai_paused_at: conv.client.aiPausedAt ?? conv.client.ai_paused_at ?? null,
          ai_paused_by: conv.client.aiPausedBy ?? conv.client.ai_paused_by ?? null,
        } : null;
        // Normalize transferAgent → transferred_user
        const transferred_user = conv.transferAgent
          ? { full_name: conv.transferAgent.fullName || conv.transferAgent.full_name || null }
          : (conv.transferred_user || null);
        // Normalize inbox → agent (snake_case): backend agora retorna `inbox`,
        // mas mantemos `agent` no shape pra nao quebrar componentes existentes.
        const inboxRel = conv.inbox || conv.whatsappInstance;
        const agent = inboxRel
          ? {
              id: inboxRel.id,
              display_name: inboxRel.displayName || inboxRel.instanceName,
              channel_type: inboxRel.channelType,
              phone_number: inboxRel.phoneNumber || null,
            }
          : null;
        return {
          ...conv,
          client,
          agent,
          started_at: conv.startedAt || conv.started_at,
          // Fluxo externo (n8n): o painel usa pra apontar a execucao e dizer
          // se a conversa ainda esta na janela de espera do fluxo.
          resume_url: conv.resumeUrl ?? conv.resume_url ?? null,
          resume_url_expires_at: conv.resumeUrlExpiresAt ?? conv.resume_url_expires_at ?? null,
          execution_url: conv.executionUrl ?? conv.execution_url ?? null,
          evaluation_status: conv.evaluationStatus ?? conv.evaluation_status ?? null,
          evaluation_end_reason: conv.evaluationEndReason ?? conv.evaluation_end_reason ?? null,
          transferred_user,
          transferred_to: conv.transferredTo ?? conv.transferred_to ?? null,
          unread_count: countMap[conv.id] || 0,
          last_message: lastMsg ? {
            text: lastMsg.messageText || lastMsg.message_text,
            type: lastMsg.messageType || lastMsg.message_type,
            sender_type: lastMsg.senderType || lastMsg.sender_type,
            created_at: lastMsg.createdAt || lastMsg.created_at,
          } : null,
        };
      });

      // Dedup defensivo: garante que nunca repete a mesma conversa na lista,
      // mesmo se a API ou algum middleware duplicar por bug.
      const seen = new Set<string>();
      results = results.filter((conv: any) => {
        if (!conv?.id || seen.has(conv.id)) return false;
        seen.add(conv.id);
        return true;
      });

      return results;
    },
    enabled: !!companyId,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    // Trocar busca/filtro mantem a lista anterior na tela ate a nova chegar,
    // em vez de piscar o skeleton a cada letra digitada.
    // So do mesmo restaurante: trocar de empresa (super admin) nao reaproveita.
    placeholderData: (anterior, queryAnterior) =>
      queryAnterior?.queryKey?.[1] === companyId ? anterior : undefined,
  });

  // Tempo padrao de pausa da empresa — so pra rotular "Pausar pelo tempo
  // padrao (X min)" e montar o prazo otimista.
  const { data: aiPauseDefaultMinutes } = useQuery({
    queryKey: ['ai-pause-default', companyId],
    queryFn: async (): Promise<number | null> => {
      const res = await apiFetch('/api/conversations/ai-pause');
      if (!res.ok) return null;
      const json: { defaultMinutes?: unknown } = await res.json();
      return typeof json.defaultMinutes === 'number' ? json.defaultMinutes : null;
    },
    enabled: !!companyId,
    staleTime: 5 * 60_000,
  });

  // Fetch messages for a conversation
  const fetchMessagesForConversation = async (conversationId: string, cursor?: string, limit = 50) => {
    const params = new URLSearchParams({ conversationId, limit: String(limit) });
    if (cursor) params.set('cursor', cursor);

    const res = await apiFetch(`/api/messages?${params}`);
    if (!res.ok) throw new Error('Failed to fetch messages');
    return await res.json();
  };

  // Fetch internal notes anexadas a uma conversa (renderizadas inline como sticky notes)
  const fetchNotesForConversation = async (conversationId: string) => {
    const res = await apiFetch(`/api/conversation-notes?conversationId=${conversationId}`);
    if (!res.ok) return [];
    try {
      return await res.json();
    } catch {
      return [];
    }
  };

  // Mantem o ref sincronizado com o state a cada render
  useEffect(() => {
    conversationMessagesRef.current = conversationMessages;
  }, [conversationMessages]);

  // Load initial messages
  const loadInitialMessages = useCallback(async (conversationId: string) => {
    const state = conversationMessagesRef.current[conversationId];
    if (state?.initialLoaded || state?.isLoading) return;

    setConversationMessages(prev => ({
      ...prev,
      [conversationId]: {
        messages: [], hasMore: true, isLoading: true, oldestCursor: null, initialLoaded: false,
      }
    }));

    try {
      const [data, notesData] = await Promise.all([
        fetchMessagesForConversation(conversationId),
        fetchNotesForConversation(conversationId),
      ]);
      const reversedData = [...data].map(normalizeMessage).reverse();
      const notes = (Array.isArray(notesData) ? notesData : []).map(normalizeNote);

      // Mescla mensagens + notas por created_at crescente
      const merged = [...reversedData, ...notes].sort((a: any, b: any) => {
        const ta = new Date(a.createdAt || a.created_at || 0).getTime();
        const tb = new Date(b.createdAt || b.created_at || 0).getTime();
        return ta - tb;
      });

      setConversationMessages(prev => ({
        ...prev,
        [conversationId]: {
          messages: merged,
          hasMore: data.length === 50,
          isLoading: false,
          oldestCursor: data.length > 0 ? (data[data.length - 1].createdAt || data[data.length - 1].created_at) : null,
          initialLoaded: true,
        }
      }));
    } catch (error) {
      console.error('[Messages] Error loading initial messages:', error);
      setConversationMessages(prev => ({
        ...prev,
        [conversationId]: {
          messages: [], hasMore: false, isLoading: false, oldestCursor: null, initialLoaded: true,
        }
      }));
    }
  }, []);

  // Realtime via Server-Sent Events (push do backend -> frontend).
  // O polling de fallback continua rodando em intervalo maior, pra casos de
  // desconexao do SSE ou mensagens perdidas durante um reconnect.
  // Ultimo evento de transferencia recebido via SSE. O componente observa isso e
  // mostra a notificacao, decidindo a audiencia (fila -> todos; alvo -> so o agente).
  const [lastTransferEvent, setLastTransferEvent] = useState<{
    conversationId: string;
    targetUserId: string | null;
    status: 'pending' | 'active';
    clientName: string | null;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    if (!companyId) return;

    // Helpers de fallback polling: so atua quando SSE esta offline.
    // Quando SSE conecta/reconecta, polling para. Economiza requests redundantes
    // no caso normal e cobre buracos durante reconnect/sleep. Atualiza a lista
    // E as conversas abertas: antes so a lista, e a conversa aberta pedia F5.
    const startFallbackPolling = () => {
      if (pollingIntervalRef.current) return;
      pollingIntervalRef.current = setInterval(() => {
        void recarregarAbertas();
      }, 5_000);
    };
    const stopFallbackPolling = () => {
      if (pollingIntervalRef.current) {
        clearInterval(pollingIntervalRef.current);
        pollingIntervalRef.current = null;
      }
    };

    // Recarrega o que a tela ja tem aberto. Usado quando houve um buraco no
    // tempo real: reconexao do SSE ou aba que ficou em segundo plano (o
    // navegador congela a conexao). Sem isto, mensagem que chegou no intervalo
    // so aparecia ao recarregar a pagina.
    const recarregarAbertas = async () => {
      queryClient.invalidateQueries({ queryKey: ['conversations', companyId] });
      const abertas = Object.entries(conversationMessagesRef.current)
        .filter(([, st]) => st?.initialLoaded)
        .map(([id]) => id)
        .slice(-3);
      for (const id of abertas) {
        // Ferramentas que a IA usou nesse intervalo tambem aparecem no chat.
        queryClient.invalidateQueries({ queryKey: ['ai-tool-calls', id] });
        try {
          const dados = (await fetchMessagesForConversation(id)).map(normalizeMessage);
          setConversationMessages(prev => {
            const st = prev[id];
            if (!st) return prev;
            const ids = new Set(st.messages.map((m: any) => m.id));
            const novas = dados.filter((m: any) => !ids.has(m.id));
            if (novas.length === 0) return prev;
            const merged = [...st.messages.filter((m: any) => !m._optimistic), ...novas].sort((a: any, b: any) =>
              new Date(a.createdAt || a.created_at || 0).getTime() - new Date(b.createdAt || b.created_at || 0).getTime()
            );
            return { ...prev, [id]: { ...st, messages: merged } };
          });
        } catch (e) {
          console.warn('[SSE] recarga da conversa falhou:', e);
        }
      }
    };

    // Aba escondida por mais de 20s: o navegador pausa o EventSource sem
    // avisar. Ao voltar, sincroniza.
    let escondidaEm = 0;
    const aoMudarVisibilidade = () => {
      if (document.visibilityState === 'hidden') {
        escondidaEm = Date.now();
        return;
      }
      if (escondidaEm && Date.now() - escondidaEm > 20_000) void recarregarAbertas();
      escondidaEm = 0;
    };
    document.addEventListener('visibilitychange', aoMudarVisibilidade);

    // Update surgical: muda APENAS a entrada do cache da conversa afetada.
    // Antes era invalidateQueries() que refetchava a lista inteira de 100+ conversas
    // em cada mensagem que chegava: causava o "travado" no frontend.
    // Devolve false quando a conversa nao esta em nenhuma lista carregada (e
    // nova, ou estava fechada e reabriu): ai o caminho e refetch.
    const updateConversationInCache = (
      conversationId: string,
      patch: (conv: any) => any,
      opcoes?: { reordenar?: boolean },
    ): boolean => {
      let encontrou = false;
      queryClient.setQueriesData(
        { queryKey: ['conversations', companyId] },
        (oldData: any) => {
          if (!Array.isArray(oldData)) return oldData;
          let changed = false;
          const next = oldData.map((c: any) => {
            if (c.id !== conversationId) return c;
            changed = true;
            return patch(c);
          });
          if (!changed) return oldData;
          encontrou = true;
          // Mensagem nova sobe a conversa pro topo, como a lista vem do servidor.
          if (opcoes?.reordenar) {
            next.sort((a: any, b: any) =>
              new Date(b.updatedAt || b.updated_at || 0).getTime() - new Date(a.updatedAt || a.updated_at || 0).getTime()
            );
          }
          return next;
        },
      );
      return encontrou;
    };

    const aoEvento = (evento: EventoTempoReal) => {
      // O formato de cada evento vem de src/lib/realtime.ts (RealtimeEvent).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = evento as any;
      try {
        if (data.type === 'conversation:read' && data.conversationId) {
          // Alguem da equipe abriu a conversa noutra tela: zera o "nao lidas".
          updateConversationInCache(data.conversationId, (conv) => ({ ...conv, unread_count: 0 }));
          return;
        }

        if (data.type === 'message:new' && data.conversationId && data.message) {
          const incoming = normalizeMessage(data.message);
          setConversationMessages(prev => {
            const state = prev[data.conversationId];
            if (!state?.initialLoaded) return prev;
            if (state.messages.some(m => m.id === incoming.id)) return prev;
            const merged = [...state.messages.filter(m => !m._optimistic), incoming]
              .sort((a, b) => new Date(a.createdAt || a.created_at).getTime() - new Date(b.createdAt || b.created_at).getTime());
            return { ...prev, [data.conversationId]: { ...state, messages: merged } };
          });
          // Atualiza o preview da lista (ultima mensagem + updatedAt) sem refetch
          const naLista = updateConversationInCache(data.conversationId, (conv) => ({
            ...conv,
            updatedAt: incoming.createdAt || incoming.created_at,
            last_message: {
              text: incoming.message_text,
              type: incoming.message_type,
              sender_type: incoming.sender_type,
              created_at: incoming.createdAt || incoming.created_at,
            },
            // Incrementa unread apenas se for mensagem do cliente
            unread_count: incoming.sender_type === 'client'
              ? (conv.unread_count || 0) + 1
              : conv.unread_count,
          }), { reordenar: true });
          // Conversa que nao esta na lista (nova, ou reaberta): so o refetch
          // traz ela. Antes o primeiro contato de um cliente nao aparecia ate
          // recarregar.
          if (!naLista) {
            queryClient.invalidateQueries({ queryKey: ['conversations', companyId] });
          }
          return;
        }

        if (data.type === 'message:delete' && data.conversationId && data.messageId) {
          setConversationMessages(prev => {
            const state = prev[data.conversationId];
            if (!state) return prev;
            return {
              ...prev,
              [data.conversationId]: {
                ...state,
                messages: state.messages.filter(m => m.id !== data.messageId),
              },
            };
          });
          // Delete de mensagem nao afeta a lista normalmente (a preview pode ficar
          // levemente stale ate o proximo evento: aceitavel)
          return;
        }

        if (data.type === 'message:update' && data.conversationId && data.messageId && data.patch) {
          const patch = data.patch as Record<string, any>;
          setConversationMessages(prev => {
            const state = prev[data.conversationId];
            if (!state) return prev;
            return {
              ...prev,
              [data.conversationId]: {
                ...state,
                messages: state.messages.map(m =>
                  m.id === data.messageId
                    ? {
                        ...m,
                        ...patch,
                        read_status: patch.readStatus ?? m.read_status,
                        read_at: patch.readAt ?? m.read_at,
                      }
                    : m
                ),
              },
            };
          });
          // Update de status (read, etc): propaga unread_count se ficou 0
          if (patch.readStatus === 'read' || patch.readAt) {
            updateConversationInCache(data.conversationId, (conv) => ({
              ...conv,
              unread_count: 0,
            }));
          }
          return;
        }

        if (data.type === 'execution:log' && data.conversationId) {
          // Log novo do fluxo de IA: recarrega a aba de logs e aponta o botao
          // "Abrir execucao" pra ultima execucao, sem refetch da lista.
          queryClient.invalidateQueries({ queryKey: ['execution-logs', data.conversationId] });
          queryClient.invalidateQueries({ queryKey: ['ai-turns', data.conversationId] });
          // Ferramenta que a IA acabou de usar aparece no meio do chat.
          queryClient.invalidateQueries({ queryKey: ['ai-tool-calls', data.conversationId] });
          if (typeof data.executionUrl === 'string') {
            updateConversationInCache(data.conversationId, (conv) => ({
              ...conv,
              execution_url: data.executionUrl,
            }));
          }
          return;
        }

        if (data.type === 'conversation:update') {
          // Mudancas estruturais da conversa (transferencia, status, tags): aqui
          // a invalidacao se justifica porque o conjunto de campos afetados varia.
          queryClient.invalidateQueries({ queryKey: ['conversations', companyId] });
          queryClient.invalidateQueries({ queryKey: ['department-queue', companyId] });
          return;
        }

        if (data.type === 'note:new' && data.conversationId && data.note) {
          const incoming = normalizeNote(data.note);
          setConversationMessages(prev => {
            const state = prev[data.conversationId];
            if (!state?.initialLoaded) return prev;
            if (state.messages.some((m: any) => m.id === incoming.id)) return prev;
            const merged = [...state.messages, incoming].sort((a: any, b: any) => {
              const ta = new Date(a.createdAt || a.created_at || 0).getTime();
              const tb = new Date(b.createdAt || b.created_at || 0).getTime();
              return ta - tb;
            });
            return { ...prev, [data.conversationId]: { ...state, messages: merged } };
          });
          // Atualiza tambem o drawer de "Notas & Lembretes"
          queryClient.invalidateQueries({ queryKey: ['conversation-notes', data.conversationId] });
          return;
        }

        if (data.type === 'conversation:transferred' && data.conversationId) {
          // So registra o evento; o componente decide se notifica ESTE usuario
          // (ele tem o user.id via useAuth). nonce garante re-disparo do efeito.
          setLastTransferEvent({
            conversationId: data.conversationId,
            targetUserId: data.targetUserId ?? null,
            status: data.status === 'pending' ? 'pending' : 'active',
            clientName: data.clientName ?? null,
            nonce: Date.now(),
          });
          return;
        }
      } catch (err) {
        console.warn('[SSE] evento com erro:', err);
      }
    };

    // Uma conexao por aba, dividida com o contador do menu (src/lib/realtime-client.ts).
    const sair = assinarTempoReal(companyId, {
      evento: aoEvento,
      estado: (novo, { reconectou }) => {
        setRealtimeStatus(novo);
        if (novo === 'connected') {
          stopFallbackPolling();
          // Reconexao (nao a primeira): pode ter perdido evento no intervalo.
          if (reconectou) void recarregarAbertas();
        } else if (novo === 'disconnected') {
          startFallbackPolling();
        }
      },
    });

    return () => {
      sair();
      stopFallbackPolling();
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, [companyId, queryClient]);

  // Manual refresh
  const manualRefresh = async () => {
    queryClient.invalidateQueries({ queryKey: ['conversations', companyId] });

    Object.keys(conversationMessages).forEach(convId => {
      setConversationMessages(prev => ({
        ...prev,
        [convId]: { ...prev[convId], initialLoaded: false }
      }));
    });

    toast({ title: 'Conversas atualizadas' });
  };

  const getConversationMessages = (conversationId: string) => {
    return conversationMessages[conversationId]?.messages || [];
  };

  const getUnreadCount = (conversationId: string) => {
    const now = new Date();
    const timeLimit = new Date(now.getTime() - (48 * 60 * 60 * 1000));
    const convMessages = conversationMessages[conversationId]?.messages || [];

    const lastAgentMessage = convMessages
      .filter(m => m.sender_type === 'agent' || m.senderType === 'agent' || m.sender_type === 'ai' || m.senderType === 'ai')
      .sort((a, b) => new Date(b.created_at || b.createdAt).getTime() - new Date(a.created_at || a.createdAt).getTime())[0];

    const lastAgentTime = lastAgentMessage?.created_at || lastAgentMessage?.createdAt;

    const unreadMessages = convMessages.filter(m => {
      const senderType = m.sender_type || m.senderType;
      const isRead = m.is_read ?? m.isRead;
      if (senderType !== 'client' || isRead !== false) return false;

      const messageTime = new Date(m.created_at || m.createdAt);
      if (messageTime < timeLimit) return false;
      if (lastAgentTime && messageTime <= new Date(lastAgentTime)) return false;

      return true;
    });

    return unreadMessages.length;
  };

  // Load older messages (infinite scroll)
  const loadOlderMessages = useCallback(async (conversationId: string): Promise<number> => {
    const state = conversationMessagesRef.current[conversationId];
    if (!state || !state.hasMore || state.isLoading) return 0;

    setConversationMessages(prev => ({
      ...prev,
      [conversationId]: { ...prev[conversationId], isLoading: true }
    }));

    try {
      const data = await fetchMessagesForConversation(conversationId, state.oldestCursor || undefined);
      const reversedData = [...data].map(normalizeMessage).reverse();

      setConversationMessages(prev => ({
        ...prev,
        [conversationId]: {
          messages: [...reversedData, ...prev[conversationId].messages],
          hasMore: data.length === 50,
          isLoading: false,
          oldestCursor: data.length > 0 ? (data[data.length - 1].createdAt || data[data.length - 1].created_at) : prev[conversationId].oldestCursor,
          initialLoaded: true,
        }
      }));

      return reversedData.length;
    } catch (error) {
      console.error('[Messages] Error loading older messages:', error);
      setConversationMessages(prev => ({
        ...prev,
        [conversationId]: { ...prev[conversationId], isLoading: false }
      }));
      return 0;
    }
  }, []);

  const addMessageToConversation = (conversationId: string, message: any) => {
    setConversationMessages(prev => {
      const state = prev[conversationId];
      if (!state) return prev;
      if (state.messages.some(m => m.id === message.id)) return prev;
      return {
        ...prev,
        [conversationId]: { ...state, messages: [...state.messages, message] },
      };
    });
  };

  const updateMessageInConversation = (conversationId: string, messageId: string, updates: any) => {
    setConversationMessages(prev => {
      const state = prev[conversationId];
      if (!state) return prev;
      return {
        ...prev,
        [conversationId]: {
          ...state,
          messages: state.messages.map(m => m.id === messageId ? { ...m, ...updates } : m),
        },
      };
    });
  };

  const updateConversation = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: any }) => {
      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...updates }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to update conversation');
      }
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast({ title: 'Conversa atualizada com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao atualizar conversa', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  // Mudar atendente/departamento mexe na lista, nos contadores da sidebar
  // (minhas, fila, nao lidas) e na fila por departamento.
  const invalidarAposAtribuicao = () => {
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
    queryClient.invalidateQueries({ queryKey: ['sidebar-counts'] });
    queryClient.invalidateQueries({ queryKey: ['total-unread-conversations'] });
    queryClient.invalidateQueries({ queryKey: ['department-queue'] });
  };

  const transferConversation = useMutation({
    mutationFn: async ({ conversationId, userId }: { conversationId: string; userId: string }) => {
      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: conversationId,
          transferredTo: userId,
          status: 'active',
          aiHandled: false,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to transfer conversation');
      }
      return await res.json();
    },
    onSuccess: () => {
      invalidarAposAtribuicao();
      toast({ title: 'Conversa transferida com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao transferir conversa', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const transferToDepartment = useMutation({
    mutationFn: async ({ conversationId, departmentId }: { conversationId: string; departmentId: string }) => {
      const { data, error } = await invokeFn('transfer-conversation', {
        conversation_id: conversationId,
        department_id: departmentId,
        mode: 'department',
      });
      if (error) throw new Error(error);
      return data;
    },
    onSuccess: (data: any) => {
      invalidarAposAtribuicao();
      if (data?.queued) {
        toast({
          title: `Conversa na fila — nenhum agente online no departamento ${data.department?.name ?? ''}`.trim(),
        });
      } else {
        toast({ title: 'Conversa transferida com sucesso' });
      }
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao transferir conversa', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const pickupConversation = useMutation({
    mutationFn: async (conversationId: string) => {
      const res = await apiFetch("/api/messaging/pickup-conversation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Erro ao pegar conversa");
      }
      return res.json();
    },
    onSuccess: () => {
      invalidarAposAtribuicao();
      toast({ title: "Conversa atribuída a você" });
    },
    onError: (error: Error) => {
      toast({ title: "Erro", description: error.message, variant: "destructive" });
    },
  });

  const closeConversation = useMutation({
    mutationFn: async (conversationId: string) => {
      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: conversationId,
          status: 'closed',
          endedAt: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to close conversation');
      }
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast({ title: 'Conversa encerrada com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao encerrar conversa', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const addTag = useMutation({
    mutationFn: async ({ conversationId, tag }: { conversationId: string; tag: string }) => {
      const conversation = conversations?.find((c: any) => c.id === conversationId);
      const currentTags = conversation?.tags || [];

      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: conversationId,
          tags: [...currentTags, tag],
          updatedAt: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to add tag');
      }
      return await res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      // Etiqueta "Follow-up": diz o que foi agendado (ou por que não foi).
      toast(avisoDoFollowUp(data?.followUp) ?? { title: 'Etiqueta adicionada com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao adicionar etiqueta', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const removeTag = useMutation({
    mutationFn: async ({ conversationId, tag }: { conversationId: string; tag: string }) => {
      const conversation = conversations?.find((c: any) => c.id === conversationId);
      const currentTags = conversation?.tags || [];

      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: conversationId,
          tags: currentTags.filter((t: string) => t !== tag),
          updatedAt: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to remove tag');
      }
      return await res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      // Etiqueta "Follow-up" retirada: diz quantas mensagens deixaram de sair.
      toast(avisoDoFollowUp(data?.followUp) ?? { title: 'Etiqueta removida com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao remover etiqueta', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const reopenConversation = useMutation({
    mutationFn: async (conversationId: string) => {
      const res = await apiFetch('/api/conversations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: conversationId,
          status: 'active',
          endedAt: null,
          updatedAt: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to reopen conversation');
      }
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast({ title: 'Conversa reaberta com sucesso' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao reabrir conversa', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const sendMessage = useMutation({
    mutationFn: async ({
      conversationId,
      messageText,
      phone,
      replyToMessageId
    }: {
      conversationId: string;
      messageText: string;
      phone?: string;
      replyToMessageId?: string;
    }) => {
      const payload: any = { message: messageText, conversationId };
      if (phone) payload.phone = phone;
      if (replyToMessageId) payload.replyToMessageId = replyToMessageId;

      const { data, error } = await invokeFn('send-message-text', payload);
      if (error) throw error;
      // Numero sem WhatsApp volta 200 com success:false (pro n8n nao quebrar).
      if (data?.success === false) throw data.motivo || data.message;
      return data;
    },
    onMutate: async ({ conversationId, messageText }) => {
      const optimisticMessage = {
        id: `temp-${Date.now()}`,
        conversation_id: conversationId,
        conversationId,
        sender_type: 'agent',
        senderType: 'agent',
        sender_id: user?.id || null,
        senderId: user?.id || null,
        message_text: messageText,
        messageText,
        message_type: 'text',
        messageType: 'text',
        is_read: false,
        isRead: false,
        created_at: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        metadata: {},
        _optimistic: true,
      };

      setConversationMessages(prev => {
        const state = prev[conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [conversationId]: { ...state, messages: [...state.messages, optimisticMessage] },
        };
      });

      return { conversationId, optimisticId: optimisticMessage.id };
    },
    onError: (error: any, variables) => {
      setConversationMessages(prev => {
        const state = prev[variables.conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [variables.conversationId]: {
            ...state,
            messages: state.messages.filter(m => !m._optimistic),
          },
        };
      });
      toast({ title: 'Erro ao enviar mensagem', description: getErrorMessage(error), variant: 'destructive' });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const sendAudioMessage = useMutation({
    mutationFn: async ({
      conversationId,
      audioBlob,
      duration
    }: {
      conversationId: string;
      audioBlob: Blob;
      duration: number
    }) => {
      const reader = new FileReader();
      const audioBase64 = await new Promise<string>((resolve, reject) => {
        reader.onloadend = () => {
          const base64 = (reader.result as string).split(',')[1];
          resolve(base64);
        };
        reader.onerror = reject;
        reader.readAsDataURL(audioBlob);
      });

      const { data, error } = await invokeFn('send-audio-message', {
        conversationId, audioBase64, duration, mimeType: audioBlob.type,
      });
      if (error) throw error;
      return data;
    },
    onMutate: async ({ conversationId }) => {
      const optimisticMessage = {
        id: `temp-audio-${Date.now()}`,
        conversationId,
        senderType: 'agent',
        senderId: user?.id || null,
        messageText: 'Enviando áudio...',
        messageType: 'audio',
        isRead: false,
        createdAt: new Date().toISOString(),
        _optimistic: true,
      };

      setConversationMessages(prev => {
        const state = prev[conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [conversationId]: { ...state, messages: [...state.messages, optimisticMessage] },
        };
      });

      return { conversationId };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: (error: any, variables) => {
      setConversationMessages(prev => {
        const state = prev[variables.conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [variables.conversationId]: {
            ...state,
            messages: state.messages.filter(m => !m._optimistic),
          },
        };
      });
      toast({ title: 'Erro ao enviar áudio', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const deleteMessage = useMutation({
    mutationFn: async ({ messageId, conversationId }: { messageId: string; conversationId: string }) => {
      // Chama o endpoint que revoga no WhatsApp (via UazAPI /message/delete) e deleta do banco
      const res = await apiFetch('/api/whatsapp/delete-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to delete message');
      }
      return { messageId, conversationId };
    },
    onSuccess: ({ messageId, conversationId }) => {
      setConversationMessages(prev => {
        const state = prev[conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [conversationId]: {
            ...state,
            messages: state.messages.filter(m => m.id !== messageId),
          },
        };
      });
      toast({ title: "Mensagem apagada", description: "A mensagem foi removida com sucesso." });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao apagar mensagem', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  // Apagar varias mensagens de uma vez (selecao em massa). Espelha deleteMessage
  // mas manda a lista de ids e remove todas do estado local de uma vez.
  const deleteManyMessages = useMutation({
    mutationFn: async ({ messageIds, conversationId }: { messageIds: string[]; conversationId: string }) => {
      const res = await apiFetch('/api/whatsapp/delete-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageIds }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to delete messages');
      }
      return { messageIds, conversationId };
    },
    onSuccess: ({ messageIds, conversationId }) => {
      const idSet = new Set(messageIds);
      setConversationMessages(prev => {
        const state = prev[conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [conversationId]: {
            ...state,
            messages: state.messages.filter(m => !idSet.has(m.id)),
          },
        };
      });
      toast({ title: `${messageIds.length} mensagem(ns) apagada(s)`, description: 'As mensagens foram removidas com sucesso.' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro ao apagar mensagens', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  // Track per-message: evita disparar a mesma transcricao duas vezes
  // mesmo se o usuario clicar repetidamente antes do isPending refletir.
  const [transcribingIds, setTranscribingIds] = useState<Set<string>>(new Set());

  const transcribeMessage = useMutation({
    mutationFn: async ({ messageId, conversationId }: { messageId: string; conversationId: string }) => {
      // Guard: se ja tem request em voo pra essa mensagem, aborta silenciosamente
      if (transcribingIds.has(messageId)) {
        throw new Error('SKIP_DUPLICATE');
      }
      setTranscribingIds(prev => {
        const next = new Set(prev);
        next.add(messageId);
        return next;
      });
      try {
        const { data, error } = await invokeFn('transcribe-audio', { messageId });
        if (error) throw error;
        if (!data?.success) throw new Error(data?.error || 'Transcription failed');
        return { messageId, conversationId, transcription: data.transcription, cached: data.cached };
      } finally {
        setTranscribingIds(prev => {
          const next = new Set(prev);
          next.delete(messageId);
          return next;
        });
      }
    },
    onSuccess: (data) => {
      setConversationMessages(prev => {
        const state = prev[data.conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [data.conversationId]: {
            ...state,
            messages: state.messages.map(m =>
              m.id === data.messageId
                ? {
                    ...m,
                    metadata: {
                      ...((m.metadata as any) || {}),
                      transcription: data.transcription,
                      transcribed: true,
                    },
                  }
                : m
            ),
          },
        };
      });
      toast({
        title: data.cached ? 'Transcrição carregada' : 'Áudio transcrito com sucesso',
        description: data.cached ? 'Transcrição já estava disponível' : 'A transcrição foi adicionada à mensagem',
      });
    },
    onError: (error: any) => {
      // SKIP_DUPLICATE = clique duplicado, nao mostra toast de erro
      if (error?.message === 'SKIP_DUPLICATE') return;
      toast({ title: 'Erro ao transcrever áudio', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  const sendMediaMessage = useMutation({
    mutationFn: async ({
      conversationId, fileUrl, fileName, fileSize, mimeType, mediaType = 'document'
    }: {
      conversationId: string; fileUrl: string; fileName: string;
      fileSize: number; mimeType: string; mediaType?: 'image' | 'video' | 'document' | 'audio';
    }) => {
      const conversation = conversations?.find((c: any) => c.id === conversationId);
      if (!conversation?.client?.phone) throw new Error('Telefone do cliente não encontrado');

      const { data, error } = await invokeFn('send-message-media', {
        phone: conversation.client.phone,
        type: mediaType,
        file: fileUrl,
        text: mediaType === 'document' ? fileName : undefined,
        docName: mediaType === 'document' ? fileName : undefined,
        fileSize, mimeType, conversationId, fromAI: false,
      });
      if (error) throw error;
      if (data?.success === false) throw data.motivo || data.error;
      return data;
    },
    onMutate: async ({ conversationId, mediaType, fileName }) => {
      const typeLabels: Record<string, string> = {
        image: 'Enviando imagem...',
        video: 'Enviando vídeo...',
        document: `Enviando ${fileName}...`,
      };

      const optimisticMessage = {
        id: `temp-media-${Date.now()}`,
        conversationId,
        senderType: 'agent',
        senderId: user?.id || null,
        messageText: typeLabels[mediaType || 'document'],
        messageType: mediaType || 'document',
        isRead: false,
        createdAt: new Date().toISOString(),
        _optimistic: true,
      };

      setConversationMessages(prev => {
        const state = prev[conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [conversationId]: { ...state, messages: [...state.messages, optimisticMessage] },
        };
      });

      return { conversationId };
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      const typeLabels: Record<string, string> = { image: 'Imagem enviada', video: 'Vídeo enviado', document: 'Documento enviado' };
      toast({
        title: typeLabels[variables.mediaType || 'document'] || 'Mídia enviada',
        description: 'Arquivo enviado com sucesso.',
      });
    },
    onError: (error: any, variables) => {
      setConversationMessages(prev => {
        const state = prev[variables.conversationId];
        if (!state) return prev;
        return {
          ...prev,
          [variables.conversationId]: {
            ...state,
            messages: state.messages.filter(m => !m._optimistic),
          },
        };
      });
      toast({ title: 'Erro ao enviar mídia', description: getErrorMessage(error), variant: 'destructive' });
    },
  });

  // Forward message to another conversation
  const forwardMessage = useMutation({
    mutationFn: async ({
      message,
      targetConversationId,
    }: {
      message: any;
      targetConversationId: string;
    }) => {
      const target = conversations?.find((c: any) => c.id === targetConversationId);
      if (!target?.client?.phone) throw new Error('Conversa destino invalida');

      const mediaType = (message.message_type || message.messageType || 'text') as string;
      const mediaUrl = message.media_url || message.mediaUrl;
      const messageText = message.message_text || message.messageText || '';

      // Texto puro
      if (!mediaUrl || mediaType === 'text') {
        if (!messageText.trim()) throw new Error('Mensagem vazia');
        const { data, error } = await invokeFn('send-message-text', {
          conversationId: targetConversationId,
          message: messageText,
          phone: target.client.phone,
        });
        if (error) throw error;
        if (data?.success === false) throw data.motivo || data.message;
        return data;
      }

      // Audio/ptt: send-media nao aceita esses tipos diretamente
      if (['audio', 'ptt'].includes(mediaType)) {
        throw new Error('Encaminhamento de audio ainda nao suportado');
      }

      // Midia (image / video / document / sticker): manda o URL direto
      // O backend send-media faz fetch(url) e converte pra base64
      const forwardType: 'image' | 'video' | 'document' =
        mediaType === 'image' ? 'image' :
        mediaType === 'video' ? 'video' : 'document';

      const docName = (message.metadata as any)?.docName || (message.metadata as any)?.fileName;

      const { data, error } = await invokeFn('send-message-media', {
        phone: target.client.phone,
        type: forwardType,
        file: mediaUrl,
        text: messageText || undefined,
        docName: forwardType === 'document' ? docName : undefined,
        conversationId: targetConversationId,
        fromAI: false,
      });
      if (error) throw error;
      if (data?.success === false) throw data.motivo || data.error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast({ title: 'Mensagem encaminhada', description: 'Enviada com sucesso.' });
    },
    onError: (error: any) => {
      toast({
        title: 'Erro ao encaminhar',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    },
  });

  // Aplica a pausa no cliente da conversa em TODAS as listas em cache. A pausa
  // e do cliente: outras conversas dele na lista mudam junto.
  const aplicarPausaNoCache = (conversationId: string, patch: AIPauseClientPatch) => {
    const listas = queryClient.getQueriesData<CachedConversation[]>({ queryKey: ['conversations', companyId] });
    const clientId = listas
      .flatMap(([, data]) => (Array.isArray(data) ? data : []))
      .find((c) => c.id === conversationId)?.client?.id;
    if (!clientId) return;
    queryClient.setQueriesData<CachedConversation[]>({ queryKey: ['conversations', companyId] }, (old) => {
      if (!Array.isArray(old)) return old;
      return old.map((c) =>
        c.client?.id === clientId ? { ...c, client: { ...c.client, ...patch } } : c
      );
    });
  };

  // Pausar (por X min / padrao / ate retomar) ou retomar a IA da conversa.
  const setAIPause = useMutation({
    mutationFn: async (req: AIPauseRequest): Promise<AIPauseResponse> => {
      const res = await apiFetch('/api/conversations/ai-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Não foi possível alterar a pausa da IA');
      return {
        aiPaused: !!json.aiPaused,
        aiPausedUntil: typeof json.aiPausedUntil === 'string' ? json.aiPausedUntil : null,
      };
    },
    onMutate: async (req) => {
      await queryClient.cancelQueries({ queryKey: ['conversations', companyId] });
      const snapshot = queryClient.getQueriesData({ queryKey: ['conversations', companyId] });
      aplicarPausaNoCache(
        req.conversationId,
        req.action === 'pause'
          ? {
              ai_paused: true,
              ai_paused_until: prazoOtimista(req.minutes, aiPauseDefaultMinutes),
              ai_paused_at: new Date().toISOString(),
              ai_paused_by: user?.id ?? 'agent',
            }
          : { ai_paused: false, ai_paused_until: null, ai_paused_at: null, ai_paused_by: null },
      );
      return { snapshot };
    },
    onSuccess: (data, req) => {
      // Prazo oficial do servidor (o otimista era uma estimativa).
      aplicarPausaNoCache(req.conversationId, {
        ai_paused: data.aiPaused,
        ai_paused_until: data.aiPausedUntil,
      });
      const minutosAte = data.aiPausedUntil
        ? Math.max(1, Math.round((new Date(data.aiPausedUntil).getTime() - Date.now()) / 60_000))
        : null;
      toast({
        title: !data.aiPaused
          ? 'IA retomada'
          : minutosAte
            ? `IA pausada por ${formatarDuracao(minutosAte)}`
            : 'IA pausada até você retomar',
        description: data.aiPaused
          ? 'A IA não responde este cliente enquanto estiver pausada.'
          : 'A IA voltou a responder automaticamente.',
      });
    },
    onError: (error, _req, context) => {
      for (const [key, data] of context?.snapshot ?? []) queryClient.setQueryData(key, data);
      toast({ title: 'Erro', description: getErrorMessage(error), variant: 'destructive' });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const sendDocumentMessage = {
    mutate: (params: { conversationId: string; fileUrl: string; fileName: string; fileSize: number; mimeType: string }) =>
      sendMediaMessage.mutate({ ...params, mediaType: 'document' }),
    isPending: sendMediaMessage.isPending,
  };

  return {
    conversations,
    isLoading,
    getConversationMessages,
    getUnreadCount,
    loadOlderMessages,
    loadInitialMessages,
    conversationMessages,
    updateConversation: updateConversation.mutate,
    transferConversation: transferConversation.mutate,
    transferToDepartment: transferToDepartment.mutate,
    pickupConversation: pickupConversation.mutate,
    closeConversation: closeConversation.mutate,
    reopenConversation: reopenConversation.mutate,
    sendMessage: sendMessage.mutate,
    sendAudioMessage,
    sendMediaMessage: sendMediaMessage.mutate,
    sendDocumentMessage: sendDocumentMessage.mutate,
    isSendingMedia: sendMediaMessage.isPending,
    isSendingDocument: sendDocumentMessage.isPending,
    addTag: addTag.mutate,
    removeTag: removeTag.mutate,
    deleteMessage: deleteMessage.mutate,
    deleteManyMessages: deleteManyMessages.mutate,
    isDeletingMessages: deleteManyMessages.isPending,
    lastTransferEvent,
    forwardMessage: forwardMessage.mutate,
    isForwarding: forwardMessage.isPending,
    transcribeMessage: transcribeMessage.mutate,
    isTranscribing: transcribeMessage.isPending,
    /** Per-message: usar isso em vez do `isTranscribing` global pra UI granular */
    isTranscribingMessage: (messageId: string) => transcribingIds.has(messageId),
    realtimeStatus,
    usePolling,
    manualRefresh,
    addMessageToConversation,
    /** Pausar/retomar a IA da conversa (ver AIPauseRequest). */
    setAIPause: setAIPause.mutate,
    isChangingAIPause: setAIPause.isPending,
    /** Tempo padrao de pausa da empresa em minutos (0 = sem prazo). null enquanto carrega. */
    aiPauseDefaultMinutes: aiPauseDefaultMinutes ?? null,
    /** Refetch em andamento (busca/filtro novo), sem esconder a lista atual. */
    isFetchingConversations,
  };
}
