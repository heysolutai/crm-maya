import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { useEffectiveCompanyId } from './useEffectiveCompanyId';
import type { QualificacaoComercial } from '@/lib/comercial/qualificacao';

interface RespostaQualificacao {
  tipo: 'restaurante' | 'comercial';
  qualificacao: QualificacaoComercial;
  padrao: QualificacaoComercial;
  salva: boolean;
}

/** Qualificacao do lead (modo Comercial): ler e salvar. */
export function useQualificacao() {
  const { effectiveCompanyId: companyId } = useEffectiveCompanyId();
  const queryClient = useQueryClient();
  const chave = ['qualificacao-comercial', companyId];

  const query = useQuery({
    queryKey: chave,
    queryFn: async (): Promise<RespostaQualificacao> => {
      const res = await apiFetch('/api/comercial/qualificacao');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as { error?: string }).error || 'Não foi possível carregar a qualificação.');
      return body as RespostaQualificacao;
    },
    enabled: !!companyId,
  });

  const salvar = useMutation({
    mutationFn: async (q: QualificacaoComercial) => {
      const res = await apiFetch('/api/comercial/qualificacao', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(q),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; problemas?: { mensagem: string }[] };
      if (!res.ok) throw new Error(body.problemas?.[0]?.mensagem || body.error || 'Não foi possível salvar.');
      return body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chave });
      // O roteiro da IA muda com a qualificação: a prévia "Ver o que a IA recebe" também.
      queryClient.invalidateQueries({ queryKey: ['ai-prompt-preview'] });
    },
  });

  return { query, salvar };
}
