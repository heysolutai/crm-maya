'use client';

import type { ReactNode } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { usePodeConfigurarIA } from '@/hooks/usePodeConfigurarIA';

/**
 * Telas de configuração da IA (Conexões, Agenda da Casa) abertas pelo
 * endereço: só administrador ou gerente liberado (v1.91). O servidor confere
 * de novo em cada rota.
 */
export function ExigeConfigIA({ children }: { children: ReactNode }) {
  const { pode, carregando } = usePodeConfigurarIA();

  if (carregando) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!pode) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Acesso restrito"
        description="Só o administrador, ou o gerente liberado para configurar a IA, abre esta tela."
        className="rounded-lg border border-dashed"
      />
    );
  }

  return <>{children}</>;
}
