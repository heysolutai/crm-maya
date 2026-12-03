'use client';

import { useRouter } from 'next/navigation';
import { ArrowRight, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAIConfigurations } from '@/hooks/useAIConfigurations';
import { useImpersonation } from '@/hooks/useImpersonation';
import { DEFAULT_BEHAVIOR_SETTINGS, getModelLabel } from '@/lib/aiConfig';

interface Props {
  inboxId: string;
  companyId: string;
  agentId: string;
}

/**
 * Só para o super admin, no agente da conexão: o resumo da parte técnica e o
 * atalho para ajustá-la em Detalhes › Módulos e integrações › IA por conexão (já nesta conexão). A
 * parte técnica (quem responde, webhook, criatividade, áudio, modelo e chaves)
 * fica lá; aqui fica o que é do agente (prompt, ferramentas, comportamento).
 * O admin da empresa com permissão continua vendo tudo aqui, como antes.
 */
export function ResumoTecnicoCard({ inboxId, companyId, agentId }: Props) {
  const router = useRouter();
  const { stopImpersonation } = useImpersonation();
  const { configurations } = useAIConfigurations({ companyId, agentId });
  const config = configurations?.[0];
  if (!config) return null;

  const maestro = config.engine === 'maestro';
  const modelo = getModelLabel(config.behavior_settings?.preferred_model || DEFAULT_BEHAVIOR_SETTINGS.preferred_model);

  const ajustar = () => {
    // Mesmo caminho do "Sair" do modo empresa: volta a ser super admin e abre Detalhes.
    stopImpersonation();
    router.push(
      `/super-admin/companies/${encodeURIComponent(companyId)}?tab=ia&conexao=${encodeURIComponent(inboxId)}`
    );
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed p-3 sm:p-4">
      <div className="flex min-w-0 items-start gap-2.5">
        <Wrench className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            Responde por: {maestro ? 'Maestro' : 'n8n'}
            {maestro && <span className="font-normal text-muted-foreground"> · Modelo: {modelo}</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {maestro
              ? 'Quem responde, modelo, chaves e follow-up desta conexão ficam em Detalhes › Módulos e integrações › IA por conexão.'
              : 'O fluxo do n8n monta o prompt e responde. Quem responde, webhook e follow-up ficam em Detalhes › Módulos e integrações › IA por conexão.'}
          </p>
        </div>
      </div>
      <Button variant="outline" size="sm" className="shrink-0 gap-1" onClick={ajustar}>
        Ajustar em Detalhes
        <ArrowRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
