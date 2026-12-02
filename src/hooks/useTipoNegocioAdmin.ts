import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import type { TipoNegocio } from '@/lib/tipoNegocio';
import { CHAVE_TIPO_NEGOCIO } from './useTipoNegocio';

interface TipoDaEmpresa {
  companyId: string;
  tipo: TipoNegocio;
  /** A empresa ja tem cards no CRM: trocar o tipo mantem as regras de encaminhamento. */
  temCards: boolean;
}

interface TrocaDoTipo {
  companyId: string;
  tipo: TipoNegocio;
  mudou: boolean;
  /** As regras de encaminhamento foram trocadas pelas padrao do novo tipo. */
  regrasTrocadas: boolean;
}

export const CHAVE_TIPO_NEGOCIO_ADMIN = 'admin-tipo-negocio';

async function mensagemDeErro(res: Response, padrao: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error || padrao;
}

/**
 * Tipo de negocio de UMA empresa, pelo super-admin (GET/PATCH
 * /api/admin/tipo-negocio). Diferente do useTipoNegocio, que le a empresa do
 * login/personificacao: aqui vale o companyId informado (tela da empresa,
 * assistente de configuracao).
 */
export function useTipoNegocioAdmin(companyId: string | undefined) {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: [CHAVE_TIPO_NEGOCIO_ADMIN, companyId],
    queryFn: async (): Promise<TipoDaEmpresa> => {
      const res = await apiFetch(`/api/admin/tipo-negocio?companyId=${encodeURIComponent(companyId ?? '')}`);
      if (!res.ok) throw new Error(await mensagemDeErro(res, 'Não foi possível carregar o tipo de negócio.'));
      return (await res.json()) as TipoDaEmpresa;
    },
    enabled: !!companyId,
  });

  const trocar = useMutation({
    mutationFn: async (tipo: TipoNegocio): Promise<TrocaDoTipo> => {
      const res = await apiFetch('/api/admin/tipo-negocio', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, tipo }),
      });
      if (!res.ok) throw new Error(await mensagemDeErro(res, 'Não foi possível trocar o tipo de negócio.'));
      return (await res.json()) as TrocaDoTipo;
    },
    onSuccess: async () => {
      // O tipo muda menu, ferramentas, regras, funil, prompt e checklist: tudo relê.
      await Promise.all(
        [
          [CHAVE_TIPO_NEGOCIO_ADMIN, companyId],
          [CHAVE_TIPO_NEGOCIO],
          ['company', companyId],
          ['companies'],
          ['super-admin-metrics'],
          ['setup-checklist', companyId],
          ['solicitacoes-regras'],
          ['solicitacoes'],
          ['company-integrations'],
          ['ai-tools'],
          ['ai-prompt-preview'],
          ['maestro-playground'],
        ].map((queryKey) => qc.invalidateQueries({ queryKey }))
      );
    },
  });

  return {
    tipo: query.data?.tipo ?? null,
    temCards: query.data?.temCards ?? false,
    carregando: query.isLoading,
    erro: query.error as Error | null,
    trocar: trocar.mutateAsync,
    trocando: trocar.isPending,
  };
}
