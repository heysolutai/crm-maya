"use client";

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, Bot, Briefcase, FileText, Info, Loader2, Save } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAIConfigurations, type Prompts } from '@/hooks/useAIConfigurations';
import { AIPromptsEditor } from '@/components/ai/AIPromptsEditor';
import { GuiaSDR } from '@/components/agente-ia/GuiaSDR';
import { CampoSaudacao } from '@/components/ai/CampoSaudacao';
import { useSyncedDraft } from '@/components/agente-ia/useSyncedDraft';
import { cn } from '@/lib/utils';
import {
  CAMPOS_COMERCIAL,
  DEFAULT_FORM_COMERCIAL,
  buildPromptComercial,
  normalizarFormComercial,
  textoDoFormularioComercial,
  type CampoComercial,
  type FormComercial,
} from '@/lib/agentComercialConfig';

interface Props {
  companyId: string;
  agentId?: string;
  onDirtyChange?: (dirty: boolean) => void;
}

type Modo = 'simples' | 'avancado';

const MODOS: { value: Modo; label: string; hint: string; icon: typeof Bot }[] = [
  { value: 'simples', label: 'Modo simples', hint: 'Preencha o básico: a gente monta o texto da IA', icon: Bot },
  { value: 'avancado', label: 'Prompt avançado', hint: 'Escreva você mesmo o texto inteiro da IA', icon: FileText },
];

type PromptsComercial = Prompts & { simple_comercial?: unknown };

const limpar = (t: string | undefined) => (t ?? '').replace(/\r\n/g, '\n').trim();

function Secao({ titulo, separada, children }: { titulo: string; separada?: boolean; children: ReactNode }) {
  return (
    <section className={cn('space-y-4', separada && 'border-t pt-6')}>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</h4>
      {children}
    </section>
  );
}

/** Campo do formulário: rótulo, explicação, exemplo e limite vêm de CAMPOS_COMERCIAL (a mesma fonte do MCP). */
function Campo({
  campo,
  valor,
  onChange,
  rows,
  opcional = true,
}: {
  campo: CampoComercial;
  valor: string;
  onChange: (v: string) => void;
  /** Sem rows: campo de uma linha. */
  rows?: number;
  opcional?: boolean;
}) {
  const info = CAMPOS_COMERCIAL[campo];
  const id = `comercial-${campo}`;
  const pertoDoLimite = valor.length > info.max * 0.8;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {info.rotulo} {opcional && <span className="font-normal text-muted-foreground">(opcional)</span>}
      </Label>
      {rows ? (
        <Textarea id={id} rows={rows} maxLength={info.max} placeholder={`Ex.: ${info.exemplo}`} value={valor} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} maxLength={info.max} placeholder={`Ex.: ${info.exemplo}`} value={valor} onChange={(e) => onChange(e.target.value)} />
      )}
      <div className="flex items-start justify-between gap-3 text-xs text-muted-foreground">
        <p>{info.paraQueServe}</p>
        {pertoDoLimite && (
          <span className="shrink-0 tabular-nums">
            {valor.length}/{info.max}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Agente de IA › Prompt da empresa Comercial (SDR), v1.111.
 *
 * Modo simples: campos curtos e o sistema monta o texto da IA (como no
 * restaurante). Prompt avançado: o texto inteiro, com o modelo "Estrutura de
 * SDR". Só um vale de cada vez. Quem já tinha texto escrito continua no
 * avançado até escolher o simples e salvar (com confirmação).
 */
export function ComercialAgentConfig({ companyId, agentId, onDirtyChange }: Props) {
  const { configurations, updateConfiguration, updateConfigurationAsync, isUpdating } = useAIConfigurations(
    agentId ? { companyId, agentId } : companyId
  );
  const config = configurations?.[0];
  const prompts = config?.prompts as PromptsComercial | undefined;

  const [confirmarOpen, setConfirmarOpen] = useState(false);
  const [modoEscolhido, setModoEscolhido] = useState<Modo | null>(null);

  const server = useMemo<FormComercial>(() => {
    if (!config) return DEFAULT_FORM_COMERCIAL;
    const salvo = normalizarFormComercial(prompts?.simple_comercial);
    return { ...salvo, companyName: salvo.companyName || config.name || '' };
  }, [config, prompts?.simple_comercial]);
  const [form, setForm, alterado] = useSyncedDraft<FormComercial>(server);

  useEffect(() => {
    onDirtyChange?.(alterado);
  }, [alterado, onDirtyChange]);

  const set = (patch: Partial<FormComercial>) => setForm((f) => ({ ...f, ...patch }));

  /** O texto que vale hoje foi escrito fora deste formulário (avançado, suporte, modelo)? */
  const textoVeioDeFora = (): boolean => {
    const atual = limpar(prompts?.prompt_completo);
    if (!atual) return false;
    const salvo = prompts?.simple_comercial;
    if (!salvo || typeof salvo !== 'object') return true;
    return !textoDoFormularioComercial(normalizarFormComercial(salvo), atual);
  };

  const salvar = () => {
    if (!config) return;
    const novos = { simple_comercial: form, prompt_completo: buildPromptComercial(form) } as PromptsComercial;
    updateConfiguration({ id: config.id, updates: { prompts: novos } });
  };

  const handleSave = () => {
    if (!config) return;
    if (textoVeioDeFora()) {
      setConfirmarOpen(true);
      return;
    }
    salvar();
  };

  if (!config) return null;

  const deFora = textoVeioDeFora();
  const modo: Modo = modoEscolhido ?? (deFora ? 'avancado' : 'simples');
  const temTextoSalvo = !!limpar(prompts?.prompt_completo);
  const emUso: Modo | null = temTextoSalvo ? (deFora ? 'avancado' : 'simples') : null;

  const seletorDeModo = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div role="radiogroup" aria-label="Como configurar a IA" className="inline-flex rounded-lg bg-muted p-1">
        {MODOS.map((m) => (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={modo === m.value}
            title={m.hint}
            onClick={() => setModoEscolhido(m.value)}
            className={cn(
              'inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              modo === m.value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <m.icon className="h-4 w-4 shrink-0" />
            {m.label}
            {emUso === m.value && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-label="em uso" />}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {emUso ? (
          <>
            <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 align-middle" aria-hidden />
            Em uso. Só um modo vale de cada vez: salvar um substitui o texto do outro.
          </>
        ) : (
          'Nenhum texto salvo ainda: a IA usa um texto padrão curto.'
        )}
      </p>
    </div>
  );

  // O que vai em outro lugar (o mesmo mapa do modo simples do restaurante).
  const ondeFicaOResto = (
    <Alert>
      <Info className="h-4 w-4" />
      <AlertDescription className="space-y-1">
        <p>Aqui você diz quem a IA é e o que a empresa oferece. O resto tem lugar próprio:</p>
        <ul className="list-disc space-y-0.5 pl-5">
          <li>Tom de voz, tamanho das respostas, postura de venda e insistência: aba <strong>Personalidade</strong>.</li>
          <li>
            Perguntas obrigatórias, fora do perfil e para quem passar o lead:{' '}
            <Link href="/app/crm?funil=eventos&regras=1" className="font-medium underline underline-offset-2">
              CRM › Oportunidades › Qualificação e especialistas
            </Link>
            .
          </li>
          <li>Preços, planos e dúvidas frequentes: <strong>Perguntas e respostas</strong>.</li>
        </ul>
      </AlertDescription>
    </Alert>
  );

  if (modo === 'avancado') {
    return (
      <div className="space-y-4">
        {seletorDeModo}
        <Alert>
          <Info className="h-4 w-4" />
          <AlertDescription>
            Aqui você escreve o texto da IA do seu jeito (quem ela é, a oferta, o jeito de conversar, de qualificar e de responder
            objeções). O sistema soma sozinho as regras do WhatsApp, o roteiro de qualificação e encaminhamento (CRM › Oportunidades ›
            &quot;Qualificação e especialistas&quot;) e a data de hoje. Se voltar para o modo simples e salvar o formulário, este texto é
            substituído.
          </AlertDescription>
        </Alert>
        <GuiaSDR
          textoAtual={prompts?.prompt_completo ?? ''}
          salvando={isUpdating}
          onUsar={async (texto) => {
            await updateConfigurationAsync({ id: config.id, updates: { prompts: { prompt_completo: texto } } });
          }}
        />
        <AIPromptsEditor
          key={`${config.id}:${config.updated_at}`}
          companyId={companyId}
          agentId={agentId}
          comercial
          variant="simple"
          showVariablesCard
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {seletorDeModo}
      {deFora && (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            O texto que a IA usa hoje foi escrito no prompt avançado. Se você salvar este formulário, ele será trocado por um texto
            novo, montado com o que está preenchido aqui.
          </AlertDescription>
        </Alert>
      )}
      {ondeFicaOResto}
      <Card>
        <CardContent className="space-y-6 p-4 sm:p-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <Briefcase className="h-5 w-5 text-primary" />
            </span>
            <div>
              <h3 className="text-base font-semibold">Configurar a IA comercial</h3>
              <p className="text-sm text-muted-foreground">Preencha o básico: a gente monta o resto pra você.</p>
            </div>
          </div>

          <Secao titulo="Como a IA se apresenta">
            <div className="grid gap-4 sm:grid-cols-2">
              <Campo campo="aiName" valor={form.aiName} onChange={(aiName) => set({ aiName })} opcional={false} />
              <Campo campo="companyName" valor={form.companyName} onChange={(companyName) => set({ companyName })} opcional={false} />
            </div>
            <CampoSaudacao
              id="comercial-greeting"
              rotulo={CAMPOS_COMERCIAL.greeting.rotulo}
              paraQueServe={CAMPOS_COMERCIAL.greeting.paraQueServe}
              exemplo={CAMPOS_COMERCIAL.greeting.exemplo}
              max={CAMPOS_COMERCIAL.greeting.max}
              valor={form.greeting}
              onChange={(greeting) => set({ greeting })}
            />
          </Secao>

          <Secao titulo="O que a empresa oferece" separada>
            <Campo campo="offer" rows={2} valor={form.offer} onChange={(offer) => set({ offer })} />
            <Campo campo="about" rows={4} valor={form.about} onChange={(about) => set({ about })} />
          </Secao>

          <Secao titulo="Conversa de venda" separada>
            <Campo campo="qualify" rows={3} valor={form.qualify} onChange={(qualify) => set({ qualify })} />
            <Campo campo="objections" rows={4} valor={form.objections} onChange={(objections) => set({ objections })} />
          </Secao>

          <Secao titulo="Regras" separada>
            <Campo campo="links" rows={3} valor={form.links} onChange={(links) => set({ links })} />
            <Campo campo="limitations" rows={4} valor={form.limitations} onChange={(limitations) => set({ limitations })} />
            <Campo campo="instructions" rows={3} valor={form.instructions} onChange={(instructions) => set({ instructions })} />
          </Secao>

          <div className="flex items-center justify-end border-t pt-2">
            <Button onClick={handleSave} disabled={isUpdating} className="w-full sm:w-auto">
              {isUpdating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Salvar configuração
            </Button>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmarOpen}
        onOpenChange={setConfirmarOpen}
        title="Substituir o texto atual da IA?"
        description="O texto que a IA usa hoje foi escrito no prompt avançado (por você, pelo modelo ou pelo suporte). Se você salvar, ele será trocado por um texto novo, montado com o que está preenchido aqui. O texto antigo fica no histórico."
        confirmLabel="Salvar mesmo assim"
        cancelLabel="Voltar"
        onConfirm={salvar}
      />
    </div>
  );
}
