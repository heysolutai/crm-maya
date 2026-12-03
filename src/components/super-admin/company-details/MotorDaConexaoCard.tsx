'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Save, Workflow } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Slider } from '@/components/ui/slider';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAIConfigurations, type AgentEngine, type AIConfiguration } from '@/hooks/useAIConfigurations';
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import { useSyncedDraft } from '@/components/agente-ia/useSyncedDraft';
import { DEFAULT_BEHAVIOR_SETTINGS } from '@/lib/aiConfig';

interface Props {
  companyId: string;
  agentId: string;
}

interface Draft {
  motor: AgentEngine;
  webhookUrl: string;
  criatividade: number;
  audio: number;
}

function limitar(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Mesma leitura da caixa "Configurações técnicas" do Agente de IA › Comportamento. */
function doServidor(config: AIConfiguration | undefined): Draft {
  const b = { ...DEFAULT_BEHAVIOR_SETTINGS, ...(config?.behavior_settings ?? {}) };
  return {
    motor: config?.engine === 'maestro' ? 'maestro' : 'n8n',
    webhookUrl: config?.n8n_webhook_url ?? '',
    criatividade: limitar(b.temperature ?? DEFAULT_BEHAVIOR_SETTINGS.temperature, 0.01, 1),
    audio: limitar(b.audio_response_percentage ?? 0, 0, 1),
  };
}

const NOME_MOTOR: Record<AgentEngine, string> = { n8n: 'n8n', maestro: 'Maestro' };

/**
 * Detalhes › IA avançada › Quem responde: n8n ou Maestro, o webhook do n8n e
 * os ajustes do modelo, de UMA conexão (o agente dela). Grava nos mesmos
 * campos do agente que a tela do canal já usa (engine, n8n_webhook_url,
 * behavior_settings.temperature e .audio_response_percentage) e manda só o
 * que mudou. Trocar quem responde pede confirmação, porque muda quem fala com
 * os clientes desta conexão na hora.
 */
export function MotorDaConexaoCard({ companyId, agentId }: Props) {
  const { configurations, isLoading, updateConfiguration, isUpdating } = useAIConfigurations({ companyId, agentId });
  const config = configurations?.[0];
  const { setDirty } = useUnsavedChanges();
  const [confirmarTroca, setConfirmarTroca] = useState(false);

  const server = useMemo(() => doServidor(config), [config]);
  const [draft, setDraft, alterado] = useSyncedDraft<Draft>(server);

  useEffect(() => {
    setDirty(alterado);
  }, [alterado, setDirty]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const trocouMotor = draft.motor !== server.motor;

  const gravar = () => {
    if (!config) return;
    const updates: Partial<AIConfiguration> = {};
    if (trocouMotor) updates.engine = draft.motor;
    const url = draft.webhookUrl.trim();
    if (url !== server.webhookUrl.trim()) updates.n8n_webhook_url = url || null;
    if (draft.criatividade !== server.criatividade || draft.audio !== server.audio) {
      // A rota troca o behavior_settings inteiro: parte do que está salvo e muda só os dois ajustes.
      updates.behavior_settings = {
        ...config.behavior_settings,
        temperature: draft.criatividade,
        audio_response_percentage: draft.audio,
      };
    }
    if (Object.keys(updates).length === 0) return;
    updateConfiguration({ id: config.id, updates });
  };

  const salvar = () => {
    if (trocouMotor) setConfirmarTroca(true);
    else gravar();
  };

  if (isLoading) return <Skeleton className="h-72 w-full" />;

  if (!config) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          A IA ainda não foi preparada para esta conexão.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Workflow className="h-5 w-5 text-primary" />
          Quem responde
        </CardTitle>
        <CardDescription>
          Quem atende as mensagens desta conexão e os ajustes do modelo. Vale só para esta conexão.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <RadioGroup
          value={draft.motor}
          onValueChange={(v) => set({ motor: v === 'maestro' ? 'maestro' : 'n8n' })}
          className="grid gap-2 sm:grid-cols-2"
        >
          <Label htmlFor="ia-avancada-motor-n8n" className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal">
            <RadioGroupItem id="ia-avancada-motor-n8n" value="n8n" className="mt-0.5" />
            <span>
              <span className="block text-sm font-medium">n8n</span>
              <span className="block text-xs text-muted-foreground">O fluxo do n8n monta o prompt e responde</span>
            </span>
          </Label>
          <Label htmlFor="ia-avancada-motor-maestro" className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal">
            <RadioGroupItem id="ia-avancada-motor-maestro" value="maestro" className="mt-0.5" />
            <span>
              <span className="block text-sm font-medium">Maestro</span>
              <span className="block text-xs text-muted-foreground">A IA do próprio CRM responde, com o prompt do agente</span>
            </span>
          </Label>
        </RadioGroup>

        {draft.motor === 'n8n' && (
          <div className="space-y-2">
            <Label htmlFor="ia-avancada-webhook">URL do webhook do n8n</Label>
            <Input
              id="ia-avancada-webhook"
              type="url"
              value={draft.webhookUrl}
              onChange={(e) => set({ webhookUrl: e.target.value })}
              placeholder="https://seu-n8n.com/webhook/..."
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">Em branco, usa o endereço padrão do sistema.</p>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="ia-avancada-criatividade">Criatividade da IA</Label>
            <span className="shrink-0 text-sm font-medium tabular-nums">{draft.criatividade.toFixed(2)}</span>
          </div>
          <Slider
            id="ia-avancada-criatividade"
            min={0.01}
            max={1}
            step={0.01}
            value={[draft.criatividade]}
            onValueChange={([v]) => set({ criatividade: v })}
          />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Mais direta</span>
            <span>Mais criativa</span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="ia-avancada-audio">Respostas em áudio</Label>
            <span className="shrink-0 text-sm font-medium tabular-nums">{Math.round(draft.audio * 100)}%</span>
          </div>
          <Slider
            id="ia-avancada-audio"
            min={0}
            max={1}
            step={0.1}
            value={[draft.audio]}
            onValueChange={([v]) => set({ audio: v })}
          />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Só texto</span>
            <span>Só áudio</span>
          </div>
        </div>

        <div className="flex justify-end border-t pt-4">
          <Button onClick={salvar} disabled={isUpdating || !alterado} className="w-full sm:w-auto">
            {isUpdating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Salvar
          </Button>
        </div>
      </CardContent>

      <ConfirmDialog
        open={confirmarTroca}
        onOpenChange={setConfirmarTroca}
        title={`Passar esta conexão para o ${NOME_MOTOR[draft.motor]}?`}
        description={`A partir de agora, as mensagens dos clientes desta conexão passam a ser respondidas pelo ${NOME_MOTOR[draft.motor]} (hoje: ${NOME_MOTOR[server.motor]}). As outras conexões não mudam.`}
        confirmLabel={`Sim, usar o ${NOME_MOTOR[draft.motor]}`}
        onConfirm={gravar}
      />
    </Card>
  );
}
