'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Star } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api/client';
import { formatarHorario } from './ai-pause';

interface CamposDaConversa {
  evaluation_status?: string | null;
  evaluation_end_reason?: string | null;
  resume_url_expires_at?: string | null;
}

/** Avaliação (n8n) dona da conversa agora: a IA principal espera até o prazo. */
export function avaliacaoEmAndamento(c: CamposDaConversa, agora: number = Date.now()): boolean {
  if (c.evaluation_status !== 'ativa' || !c.resume_url_expires_at) return false;
  const prazo = new Date(c.resume_url_expires_at).getTime();
  return Number.isFinite(prazo) && prazo > agora;
}

interface Props {
  conversationId: string;
  conversation: CamposDaConversa;
}

/**
 * "Em avaliação até 14:30": enquanto a pesquisa de avaliação conversa com o
 * cliente, a IA principal fica de fora. A equipe pode encerrar e devolver o
 * cliente para a IA na hora.
 */
export function AvaliacaoEmAndamento({ conversationId, conversation }: Props) {
  const queryClient = useQueryClient();
  const [enviando, setEnviando] = useState(false);
  const agora = Date.now();
  const ate = conversation.resume_url_expires_at ? formatarHorario(conversation.resume_url_expires_at, agora) : '';
  const salva = conversation.evaluation_end_reason === 'avaliacao_salva';

  const encerrar = async () => {
    setEnviando(true);
    try {
      const res = await apiFetch(`/api/conversations/${conversationId}/avaliacao`, { method: 'POST' });
      if (!res.ok) throw new Error('falha');
      toast.success('Avaliação encerrada. A IA volta a atender este cliente.');
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch {
      toast.error('Não foi possível encerrar a avaliação.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="rounded-md border border-violet-500/30 bg-violet-500/10 px-2.5 py-2 space-y-1.5">
      <p className="text-[13px] font-medium text-violet-800 dark:text-violet-300 flex items-center gap-1.5">
        <Star className="h-3.5 w-3.5 shrink-0" />
        Em avaliação
      </p>
      <p className="text-[12px] text-violet-800/80 dark:text-violet-300/80">
        {salva
          ? `Avaliação salva · a IA volta às ${ate}`
          : `A pesquisa está conversando com o cliente. A IA volta quando ela terminar, ou às ${ate}.`}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="h-7 max-lg:h-10 text-[12px] bg-background"
        onClick={encerrar}
        disabled={enviando}
      >
        {enviando && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
        Encerrar avaliação
      </Button>
    </div>
  );
}
