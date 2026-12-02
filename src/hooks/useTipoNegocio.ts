import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { useEffectiveCompanyId } from './useEffectiveCompanyId';
import { tipoNegocio, type TipoNegocio } from '@/lib/tipoNegocio';

/** Chave do cache: o super-admin invalida ao trocar o tipo de uma empresa. */
export const CHAVE_TIPO_NEGOCIO = 'tipo-negocio';

/**
 * Tipo de negocio da empresa aberta (Restaurante / Comercial). Enquanto
 * carrega (ou se falhar) vale "restaurante": a tela de sempre, nada some.
 */
export function useTipoNegocio(): { tipo: TipoNegocio; comercial: boolean; carregando: boolean } {
  const { effectiveCompanyId: companyId } = useEffectiveCompanyId();
  const { data, isLoading } = useQuery({
    queryKey: [CHAVE_TIPO_NEGOCIO, companyId],
    queryFn: async (): Promise<TipoNegocio> => {
      const res = await apiFetch('/api/company-settings');
      if (!res.ok) return 'restaurante';
      return tipoNegocio(await res.json());
    },
    enabled: !!companyId,
    staleTime: 5 * 60 * 1000,
  });
  const tipo = data ?? 'restaurante';
  return { tipo, comercial: tipo === 'comercial', carregando: isLoading };
}
