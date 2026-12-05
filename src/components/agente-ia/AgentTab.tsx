'use client';

import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import Link from 'next/link';
import { ArrowRight, Key, ListChecks, MessageSquareText, SlidersHorizontal, Sparkles, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SimpleAgentConfig } from '@/components/ai/SimpleAgentConfig';
import { APIKeysSubTab } from '@/components/super-admin/company-details/ai-config/APIKeysSubTab';
import { SituacaoCard } from '@/components/situacao/SituacaoCard';
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import { useAIConfigurations } from '@/hooks/useAIConfigurations';
import { BehaviorTab } from './BehaviorTab';
import { PersonalidadeTab } from './PersonalidadeTab';
import { IaLigadaCard } from './IaLigadaCard';
import { CabecalhoPrompt } from './CabecalhoPrompt';
import { ResumoTecnicoCard } from './ResumoTecnicoCard';
import { ToolsTab } from './ToolsTab';
import { useTipoNegocio } from '@/hooks/useTipoNegocio';

type SubTabId = 'prompt' | 'personality' | 'tools' | 'behavior' | 'providers';

interface SubTab {
  id: SubTabId;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

interface Props {
  /** Conexão (WhatsApp) aberta. */
  inboxId: string;
  companyId: string;
  /** Agente de IA desta conexão. */
  agentId: string;
  /**
   * Super admin: a parte técnica (Provedores e "Configurações técnicas") fica
   * em Detalhes › Módulos e integrações › IA por conexão; aqui ele vê o resumo
   * com o atalho para lá.
   */
  isSuperAdmin: boolean;
  /** "Provedores": admin da empresa com a permissão de integrações. */
  canProviders: boolean;
  /** "Configurações técnicas" do Comportamento: admin da empresa com a permissão de ajustes. */
  canTechnical: boolean;
  /** Ferramentas (integrações e MCP com chaves): só o administrador (v1.91). Padrão: liberado. */
  canTools?: boolean;
}

/**
 * Aba "Agente de IA" de uma conexão: Prompt · Personalidade · Ferramentas ·
 * Comportamento · Provedores. Os painéis já abertos continuam montados (só escondidos) para
 * que o que a pessoa digitou não se perca ao trocar de sub-aba.
 */
export function AgentTab({ inboxId, companyId, agentId, isSuperAdmin, canProviders, canTechnical, canTools = true }: Props) {
  const { setDirty } = useUnsavedChanges();
  // Mesmo dado do card "IA ligada" (cache do React Query): sem consulta extra.
  const { configurations } = useAIConfigurations({ companyId, agentId });
  const iaDesligada = configurations?.[0]?.is_active === false;

  // Comercial (SDR): a qualificação do lead e os especialistas ficam no CRM
  // (valem para a empresa toda); aqui fica só o atalho para lá.
  const { comercial } = useTipoNegocio();

  const subTabs: SubTab[] = [
    { id: 'prompt', label: 'Prompt', icon: MessageSquareText },
    { id: 'personality', label: 'Personalidade', icon: Sparkles },
    ...(canTools ? [{ id: 'tools' as const, label: 'Ferramentas', icon: Wrench }] : []),
    { id: 'behavior', label: 'Comportamento', icon: SlidersHorizontal },
    ...(canProviders && !isSuperAdmin ? [{ id: 'providers' as const, label: 'Provedores', icon: Key }] : []),
  ];

  const [ativa, setAtiva] = useState<SubTabId>('prompt');
  const [abertas, setAbertas] = useState<ReadonlySet<SubTabId>>(() => new Set<SubTabId>(['prompt']));

  const trocar = (valor: string) => {
    const id = subTabs.find((t) => t.id === valor)?.id;
    if (!id) return;
    setAtiva(id);
    setAbertas((atual) => (atual.has(id) ? atual : new Set([...atual, id])));
  };

  // Aviso de "alterações não salvas": junta os formulários desta aba num só
  // sinal e só liga/desliga o aviso global quando o conjunto muda de estado.
  const sujos = useRef<Record<string, boolean>>({});
  const avisarAlteracao = useCallback(
    (chave: string, sujo: boolean) => {
      const antes = Object.values(sujos.current).some(Boolean);
      sujos.current[chave] = sujo;
      const depois = Object.values(sujos.current).some(Boolean);
      if (antes !== depois) setDirty(depois);
    },
    [setDirty]
  );
  const avisarPrompt = useCallback((sujo: boolean) => avisarAlteracao('prompt', sujo), [avisarAlteracao]);
  const avisarComportamento = useCallback((sujo: boolean) => avisarAlteracao('behavior', sujo), [avisarAlteracao]);
  const avisarPersonalidade = useCallback((sujo: boolean) => avisarAlteracao('personality', sujo), [avisarAlteracao]);

  useEffect(() => {
    const registro = sujos.current;
    return () => {
      // Saiu da aba: não deixa o aviso preso por causa de um formulário que sumiu.
      if (Object.values(registro).some(Boolean)) setDirty(false);
    };
  }, [setDirty]);

  return (
    <div className="space-y-4">
      {/* Liga/desliga geral da IA neste WhatsApp */}
      <IaLigadaCard companyId={companyId} agentId={agentId} />

      {/* Situação deste WhatsApp: o que impede a IA de atender (ou "Tudo funcionando").
          IA desligada: o card acima já diz; aqui só aparece outro problema, se houver. */}
      <SituacaoCard inboxId={inboxId} ocultarSeOk={iaDesligada} />

      {/* Super admin: resumo da parte técnica + atalho para Detalhes (IA por conexão). */}
      {isSuperAdmin && <ResumoTecnicoCard inboxId={inboxId} companyId={companyId} agentId={agentId} />}

      {comercial && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 p-3 sm:p-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <ListChecks className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">Qualificação do lead e especialistas ficam no CRM</p>
              <p className="text-xs text-muted-foreground">
                Perguntas, fora do perfil e para quem a IA passa o lead: CRM › Oportunidades. Valem para todos os WhatsApp da
                empresa.
              </p>
            </div>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0 gap-1">
            <Link href="/app/crm?funil=eventos&regras=1">
              Ajustar no CRM
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        </div>
      )}

      <Tabs value={ativa} onValueChange={trocar} className="space-y-4">
        <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto p-1">
          {subTabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="shrink-0 gap-2 px-3 py-2 sm:px-4">
              <t.icon className="h-4 w-4 shrink-0" />
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {subTabs.map((t) => (
          <TabsContent key={t.id} value={t.id} forceMount className="mt-0 data-[state=inactive]:hidden">
            {abertas.has(t.id) && (
              <>
                {t.id === 'prompt' && (
                  <div className="space-y-4">
                    <CabecalhoPrompt companyId={companyId} agentId={agentId} />
                    <SimpleAgentConfig
                      companyId={companyId}
                      agentId={agentId}
                      onDirtyChange={avisarPrompt}
                    />
                  </div>
                )}
                {t.id === 'personality' && (
                  <PersonalidadeTab companyId={companyId} agentId={agentId} onDirtyChange={avisarPersonalidade} />
                )}
                {t.id === 'tools' && <ToolsTab inboxId={inboxId} agentId={agentId} />}
                {t.id === 'behavior' && (
                  <BehaviorTab
                    companyId={companyId}
                    agentId={agentId}
                    showTechnical={canTechnical && !isSuperAdmin}
                    onDirtyChange={avisarComportamento}
                  />
                )}
                {t.id === 'providers' && (
                  <div className="space-y-4">
                    <p className="text-sm text-muted-foreground">
                      Chaves e modelo de IA. Normalmente só o suporte mexe aqui.
                    </p>
                    <APIKeysSubTab companyId={companyId} agentId={agentId} />
                  </div>
                )}
              </>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
