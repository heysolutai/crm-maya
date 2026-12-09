import { Bot, CheckCircle2, Hand, Star, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';
import { quemAtende, ROTULO_ATENDIMENTO, type Atendimento, type EstadoAtendimento } from '@/lib/conversas/atendimento';
import { formatarHorario } from './ai-pause';
import type { Conversation } from './types';

/** "Quem atende" de uma conversa da lista (a mesma regra do filtro e da contagem). */
export function atendimentoDaConversa(conv: Conversation, agora: number = Date.now()): Atendimento {
  return quemAtende(
    {
      status: conv.status,
      transferida: !!(conv.transferred_to || conv.transferred_user),
      avaliacaoAtiva: conv.evaluation_status === 'ativa',
      iaDaConexao: conv.ia_conexao ?? null,
      pausa: conv.client
        ? { pausada: conv.client.ai_paused, ate: conv.client.ai_paused_until, por: conv.client.ai_paused_by }
        : null,
    },
    agora
  );
}

/** Cor e ícone de cada estado (os mesmos nos chips do filtro). */
export const ESTILO_ATENDIMENTO: Record<EstadoAtendimento, { classe: string; ponto: string; Icone: typeof Bot }> = {
  ia: { classe: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', ponto: 'bg-emerald-500', Icone: Bot },
  aguardando: { classe: 'bg-amber-500/15 text-amber-800 dark:text-amber-300', ponto: 'bg-amber-500', Icone: Hand },
  equipe: { classe: 'bg-blue-500/10 text-blue-700 dark:text-blue-300', ponto: 'bg-blue-500', Icone: UserRound },
  avaliacao: { classe: 'bg-violet-500/10 text-violet-700 dark:text-violet-300', ponto: 'bg-violet-500', Icone: Star },
  encerrada: { classe: 'bg-muted text-muted-foreground', ponto: 'bg-gray-400', Icone: CheckCircle2 },
};

/**
 * Selo da linha da conversa: quem está atendendo agora, com o porquê no
 * passar do mouse (e o nome de quem assumiu, quando é alguém da equipe).
 */
export function SeloAtendimento({ conv, agora = Date.now(), className }: { conv: Conversation; agora?: number; className?: string }) {
  const a = atendimentoDaConversa(conv, agora);
  const estilo = ESTILO_ATENDIMENTO[a.estado];
  const nome = conv.transferred_user?.full_name?.trim();
  const rotulo = a.estado === 'equipe' && nome ? nome : ROTULO_ATENDIMENTO[a.estado];
  const ate = a.pausadaAte ? ` até ${formatarHorario(a.pausadaAte, agora)}` : '';
  const porque = [a.motivo ? `${a.motivo}${ate}` : null, a.estado === 'equipe' && nome ? 'Com a equipe' : null].filter(Boolean).join(' · ');
  return (
    <span
      className={cn('inline-flex h-4 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] font-medium', estilo.classe, className)}
      title={porque || ROTULO_ATENDIMENTO[a.estado]}
      aria-label={`${rotulo}${porque ? `: ${porque}` : ''}`}
    >
      <estilo.Icone className="h-3 w-3" aria-hidden />
      <span className="max-w-[140px] truncate">{rotulo}</span>
    </span>
  );
}
