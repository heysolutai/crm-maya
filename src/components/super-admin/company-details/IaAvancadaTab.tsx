'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Bot, Inbox as InboxIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiFetch } from '@/lib/api/client';
import { rotuloDoCanal } from '@/lib/channels/rotulo';
import type { ChannelType } from '@/lib/channels/types';
import { useImpersonation } from '@/hooks/useImpersonation';
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import { useTipoNegocioAdmin } from '@/hooks/useTipoNegocioAdmin';
import { MotorDaConexaoCard } from './MotorDaConexaoCard';
import { APIKeysSubTab } from './ai-config/APIKeysSubTab';
import { FollowUpsSubTab } from './ai-config/FollowUpsSubTab';

interface Props {
  companyId: string;
  companyName: string;
}

/** O que esta tela usa de GET /api/agents (as conexões da empresa). */
interface Conexao {
  id: string;
  display_name: string;
  phone_number: string | null;
  channel_type: ChannelType;
  ai_agent_id: string | null;
  pendente?: boolean;
}

type Aba = 'motor' | 'modelo' | 'followup';

/**
 * Detalhes › Módulos e integrações › IA por conexão: o que é técnico e de cada conexão (o agente dela):
 * quem responde (n8n ou Maestro), modelo e chaves, follow-up.
 *
 * Antes isso ficava na página "Configurações de IA", que sempre editava o
 * agente mais recente da empresa, sem dizer qual. Aqui a conexão é escolhida
 * no topo e tudo vale só para ela. Prompt, FAQ e comportamento do dia a dia
 * ficam no agente da conexão (o atalho abre direto lá).
 */
export function IaAvancadaTab({ companyId, companyName }: Props) {
  const router = useRouter();
  const { startImpersonation } = useImpersonation();
  const { confirmIfDirty } = useUnsavedChanges();
  const { tipo } = useTipoNegocioAdmin(companyId);
  const comercial = tipo === 'comercial';

  const { data: conexoes, isLoading, isError } = useQuery<Conexao[]>({
    queryKey: ['super-admin-conexoes', companyId],
    queryFn: async () => {
      const res = await apiFetch(`/api/agents?companyId=${encodeURIComponent(companyId)}`);
      if (!res.ok) throw new Error('Falha ao carregar as conexões');
      const data: unknown = await res.json();
      return Array.isArray(data) ? (data as Conexao[]) : [];
    },
    enabled: !!companyId,
  });

  // ?conexao= vem do atalho "Ajustar em Detalhes" do agente da conexão.
  const conexaoDoLink = useSearchParams().get('conexao');
  const [inboxId, setInboxId] = useState<string | null>(null);
  const [aba, setAba] = useState<Aba>('motor');

  // Começa pela conexão do link; senão, pela primeira que já tem a IA preparada.
  useEffect(() => {
    if (!conexoes?.length) return;
    if (inboxId && conexoes.some((c) => c.id === inboxId)) return;
    const doLink = conexoes.find((c) => c.id === conexaoDoLink);
    setInboxId((doLink ?? conexoes.find((c) => c.ai_agent_id) ?? conexoes[0]).id);
  }, [conexoes, inboxId, conexaoDoLink]);

  const selecionada = useMemo(() => conexoes?.find((c) => c.id === inboxId) ?? null, [conexoes, inboxId]);
  const agentId = selecionada?.ai_agent_id ?? null;

  const nomeDaConexao = (c: Conexao) => {
    const numero = c.pendente ? 'sem número ainda' : c.phone_number;
    const canal = rotuloDoCanal(c.channel_type, comercial).label;
    return [c.display_name, numero, canal].filter(Boolean).join(' · ');
  };

  const abrirComoEmpresa = (destino: string) => {
    confirmIfDirty(() => {
      startImpersonation(companyId, companyName);
      router.push(destino);
    });
  };

  const cabecalho = (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <Bot className="mt-0.5 h-4 w-4 shrink-0" />
      Quem responde, modelo de IA e follow-up de cada conexão. Prompt, perguntas e respostas e comportamento ficam no
      agente da conexão.
    </p>
  );

  if (isLoading) {
    return (
      <div className="space-y-6">
        {cabecalho}
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-6">
        {cabecalho}
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            Não foi possível carregar as conexões desta empresa. Tente de novo em instantes.
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!conexoes?.length) {
    return (
      <div className="space-y-6">
        {cabecalho}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <InboxIcon className="h-10 w-10 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Esta empresa ainda não tem conexão. A IA nasce junto com a conexão: crie uma em Conexões.
            </p>
            <Button variant="outline" onClick={() => abrirComoEmpresa('/app/inboxes')}>
              Entrar como a empresa e abrir Conexões
              <ArrowRight className="ml-2 h-4 w-4" />
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {cabecalho}

      <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor="ia-avancada-conexao">Conexão</Label>
          <Select
            value={inboxId ?? undefined}
            onValueChange={(v) => {
              if (v === inboxId) return;
              confirmIfDirty(() => setInboxId(v));
            }}
          >
            <SelectTrigger id="ia-avancada-conexao" className="bg-background">
              <SelectValue placeholder="Escolha a conexão" />
            </SelectTrigger>
            <SelectContent>
              {conexoes.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {nomeDaConexao(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selecionada && (
          <Button
            variant="outline"
            className="shrink-0"
            onClick={() => abrirComoEmpresa(`/app/inboxes/${selecionada.id}?aba=agent`)}
          >
            Abrir o agente desta conexão
            <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
        )}
      </div>

      {selecionada && !agentId ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            A IA ainda não foi preparada para esta conexão. Abra a conexão para preparar o agente.
          </CardContent>
        </Card>
      ) : agentId ? (
        <Tabs
          value={aba}
          onValueChange={(v) => {
            if (v === aba) return;
            confirmIfDirty(() => setAba(v as Aba));
          }}
          className="space-y-4"
        >
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="motor">Quem responde</TabsTrigger>
            <TabsTrigger value="modelo">Modelo e chaves</TabsTrigger>
            <TabsTrigger value="followup">Follow-up</TabsTrigger>
          </TabsList>
          {/* key = agente: trocar de conexão recomeça os formulários com os dados dela. */}
          <TabsContent value="motor">
            {aba === 'motor' && <MotorDaConexaoCard key={agentId} companyId={companyId} agentId={agentId} />}
          </TabsContent>
          <TabsContent value="modelo">
            {aba === 'modelo' && <APIKeysSubTab key={agentId} companyId={companyId} agentId={agentId} />}
          </TabsContent>
          <TabsContent value="followup">
            {aba === 'followup' && <FollowUpsSubTab key={agentId} companyId={companyId} agentId={agentId} />}
          </TabsContent>
        </Tabs>
      ) : null}
    </div>
  );
}
