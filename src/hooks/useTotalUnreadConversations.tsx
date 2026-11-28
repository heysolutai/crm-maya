import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffectiveCompanyId } from '@/hooks/useEffectiveCompanyId';
import { assinarTempoReal, type EstadoTempoReal } from '@/lib/realtime-client';

/** Eventos que mudam o numero de conversas nao lidas. */
const MUDAM_NAO_LIDAS = new Set(['message:new', 'message:update', 'conversation:read', 'conversation:update']);

/**
 * Conversas com mensagem nao lida (o numero no menu "Atendimentos").
 *
 * Atualiza pelo tempo real: a cada evento que mexe nas nao lidas, recarrega
 * (uma vez por rajada). Antes perguntava ao servidor a cada 3 segundos, em toda
 * aba aberta. Sem tempo real, volta a perguntar (a cada 10s); com ele, so uma
 * conferencia de seguranca por minuto.
 */
export function useTotalUnreadConversations() {
  const { effectiveCompanyId } = useEffectiveCompanyId();
  const queryClient = useQueryClient();
  const [estado, setEstado] = useState<EstadoTempoReal>('disconnected');
  const pendente = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!effectiveCompanyId) return;
    const chave = ['total-unread-conversations', effectiveCompanyId];
    const sair = assinarTempoReal(effectiveCompanyId, {
      estado: (novo) => setEstado(novo),
      evento: (e) => {
        if (!MUDAM_NAO_LIDAS.has(e.type) || pendente.current) return;
        pendente.current = setTimeout(() => {
          pendente.current = null;
          queryClient.invalidateQueries({ queryKey: chave });
        }, 1_500);
      },
    });
    return () => {
      sair();
      if (pendente.current) {
        clearTimeout(pendente.current);
        pendente.current = null;
      }
    };
  }, [effectiveCompanyId, queryClient]);

  return useQuery({
    queryKey: ['total-unread-conversations', effectiveCompanyId],
    queryFn: async () => {
      if (!effectiveCompanyId) return 0;

      const res = await apiFetch(`/api/total-unread?companyId=${effectiveCompanyId}`);
      if (!res.ok) {
        console.error('[UnreadCount] Error fetching unread count');
        return 0;
      }

      const data = await res.json();
      return data.count || 0;
    },
    enabled: !!effectiveCompanyId,
    refetchInterval: estado === 'connected' ? 60_000 : 10_000,
    staleTime: 10_000,
  });
}
