'use client';

import { useEffect, useMemo, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  Plus,
  Save,
  Sparkles,
  Trash2,
  UserRoundCheck,
  UserX,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useQualificacao } from '@/hooks/useQualificacao';
import {
  LIMITES_QUALIFICACAO as L,
  QUALIFICACAO_PADRAO,
  normalizarCampo,
  type PerguntaQualificacao,
  type QualificacaoComercial,
} from '@/lib/comercial/qualificacao';
import { useSyncedDraft } from '@/components/agente-ia/useSyncedDraft';
import { cn } from '@/lib/utils';

interface Props {
  /** Avisa quando há alterações ainda não salvas (aviso ao fechar a gaveta). */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Um bloco da tela, com ícone, título e explicação curta. */
function Bloco({ icone: Icone, titulo, dica, children }: { icone: typeof Sparkles; titulo: string; dica: string; children: ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <Icone className="h-5 w-5 text-primary" />
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold">{titulo}</h3>
            <p className="text-sm text-muted-foreground">{dica}</p>
          </div>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

/** O caminho do lead, em 4 passos, para quem configura entender a ordem. */
const PASSOS = [
  { icone: Sparkles, titulo: 'Interesse', texto: 'O primeiro sinal de interesse abre o card em Em qualificação.' },
  { icone: ListChecks, titulo: 'Qualificação', texto: 'A IA faz as perguntas, uma por vez, e pula o que o lead já contou.' },
  { icone: MessageCircleQuestion, titulo: 'Dúvidas', texto: 'Dúvida vem primeiro. Sem resposta na base, fica anotada para o especialista.' },
  { icone: UserRoundCheck, titulo: 'Especialista', texto: 'Com as obrigatórias e o "sim" do lead, pede os dados e encaminha.' },
];

function Caminho() {
  return (
    <ol className="grid gap-2 sm:grid-cols-4">
      {PASSOS.map((p, i) => (
        <li key={p.titulo} className="rounded-xl border bg-background p-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">{i + 1}</span>
            <p.icone className="h-4 w-4 text-primary" aria-hidden />
            {p.titulo}
          </div>
          <p className="mt-1.5 text-xs leading-snug text-muted-foreground">{p.texto}</p>
        </li>
      ))}
    </ol>
  );
}

function Contador({ valor, max }: { valor: string; max: number }) {
  if (valor.length <= max * 0.8) return null;
  return (
    <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
      {valor.length}/{max}
    </span>
  );
}

/** Uma pergunta de qualificação: nome do dado, como perguntar e se é obrigatória. */
function LinhaPergunta({
  p,
  i,
  total,
  repetida,
  onChange,
  onMover,
  onRemover,
}: {
  p: PerguntaQualificacao;
  i: number;
  total: number;
  repetida: boolean;
  onChange: (patch: Partial<PerguntaQualificacao>) => void;
  onMover: (direcao: -1 | 1) => void;
  onRemover: () => void;
}) {
  return (
    <li className={cn('rounded-xl border bg-background p-3 sm:p-4', p.obrigatoria && 'border-primary/30')}>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <div className="space-y-1.5">
          <Label htmlFor={`rotulo-${i}`} className="text-xs">
            Nome do dado
          </Label>
          <Input
            id={`rotulo-${i}`}
            value={p.rotulo}
            maxLength={L.rotulo}
            placeholder="Ex.: Porte da empresa"
            onChange={(e) => onChange({ rotulo: e.target.value })}
            aria-invalid={repetida || !p.rotulo.trim()}
          />
          {repetida && <p className="text-xs text-destructive">Já existe uma pergunta com este nome.</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`pergunta-${i}`} className="text-xs">
            Como perguntar <span className="font-normal text-muted-foreground">(a IA adapta ao tom)</span>
          </Label>
          <Input
            id={`pergunta-${i}`}
            value={p.pergunta}
            maxLength={L.pergunta}
            placeholder="Ex.: Quantas pessoas trabalham na sua empresa?"
            onChange={(e) => onChange({ pergunta: e.target.value })}
          />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <Switch checked={p.obrigatoria} onCheckedChange={(v) => onChange({ obrigatoria: v })} aria-label="Obrigatória" />
          {p.obrigatoria ? (
            <span className="font-medium">Obrigatória: sem ela, não encaminha</span>
          ) : (
            <span className="text-muted-foreground">Desejável: pergunta se a conversa permitir</span>
          )}
        </label>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={i === 0} onClick={() => onMover(-1)} aria-label="Subir">
            <ArrowUp className="h-4 w-4" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={i === total - 1} onClick={() => onMover(1)} aria-label="Descer">
            <ArrowDown className="h-4 w-4" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={onRemover} aria-label="Remover pergunta">
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Área rolável da gaveta (mesmo respiro das outras abas). */
function Area({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 overflow-y-auto bg-muted/20 px-6 py-6">
      <div className="mx-auto max-w-3xl space-y-4">{children}</div>
    </div>
  );
}

/**
 * CRM › Oportunidades › Qualificação e especialistas › 1. Qualificação (só
 * empresa Comercial): quando o lead vira oportunidade, as perguntas de
 * qualificação e o fora do perfil. Os especialistas são a aba ao lado. Vale
 * para todos os WhatsApp da empresa.
 */
export function QualificacaoEditor({ onDirtyChange }: Props) {
  const { query, salvar } = useQualificacao();

  const server = useMemo<QualificacaoComercial>(() => query.data?.qualificacao ?? QUALIFICACAO_PADRAO, [query.data]);
  const [form, setForm, alterado] = useSyncedDraft<QualificacaoComercial>(server);

  useEffect(() => {
    onDirtyChange?.(alterado);
  }, [alterado, onDirtyChange]);

  const set = (patch: Partial<QualificacaoComercial>) => setForm((f) => ({ ...f, ...patch }));
  const setPergunta = (i: number, patch: Partial<PerguntaQualificacao>) =>
    setForm((f) => ({ ...f, perguntas: f.perguntas.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const mover = (i: number, d: -1 | 1) =>
    setForm((f) => {
      const lista = [...f.perguntas];
      const j = i + d;
      if (j < 0 || j >= lista.length) return f;
      [lista[i], lista[j]] = [lista[j], lista[i]];
      return { ...f, perguntas: lista };
    });

  const repetidas = useMemo(() => {
    const vistos = new Map<string, number>();
    form.perguntas.forEach((p) => {
      const n = normalizarCampo(p.rotulo);
      if (n) vistos.set(n, (vistos.get(n) ?? 0) + 1);
    });
    return new Set([...vistos.entries()].filter(([, n]) => n > 1).map(([k]) => k));
  }, [form.perguntas]);

  const invalido = form.perguntas.some((p) => !p.rotulo.trim()) || repetidas.size > 0;
  const obrigatorias = form.perguntas.filter((p) => p.obrigatoria).length;

  const salvarForm = async () => {
    try {
      await salvar.mutateAsync({
        ...form,
        perguntas: form.perguntas.map((p) => ({ ...p, rotulo: p.rotulo.trim(), pergunta: p.pergunta.trim() })),
      });
      toast.success('Qualificação salva. A IA já usa as novas regras.');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (query.isLoading) {
    return (
      <Area>
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      </Area>
    );
  }
  if (query.isError) {
    return (
      <Area>
        <p className="py-10 text-center text-sm text-muted-foreground">{(query.error as Error).message}</p>
      </Area>
    );
  }

  return (
    <Area>
      <Card>
        <CardContent className="space-y-3 p-4 sm:p-6">
          <div>
            <h3 className="text-base font-semibold">Como a IA conduz o lead</h3>
            <p className="text-sm text-muted-foreground">
              O prompt do Agente de IA cuida do jeito de conversar. Aqui ficam as regras de quando registrar, qualificar e
              encaminhar. O sistema confere as perguntas obrigatórias antes de passar para o especialista.
            </p>
          </div>
          <Caminho />
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Vale para todos os WhatsApp da empresa, com &quot;Qualificar e encaminhar leads&quot; ligado em Agente de IA ›
            Ferramentas. Para conversar com a IA e conferir, use a aba Testar a IA aqui do lado.
          </p>
        </CardContent>
      </Card>

      <Bloco icone={Sparkles} titulo="Quando o lead vira oportunidade" dica="O primeiro sinal de interesse abre o card do lead em CRM › Oportunidades › Em qualificação. Ninguém é avisado ainda.">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="q-interesse">Conta como interesse</Label>
              <Contador valor={form.interesse} max={L.texto} />
            </div>
            <Textarea
              id="q-interesse"
              rows={4}
              maxLength={L.texto}
              value={form.interesse}
              placeholder={`Ex.: ${QUALIFICACAO_PADRAO.interesse}`}
              onChange={(e) => set({ interesse: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="q-nao-interesse">Não conta como interesse</Label>
              <Contador valor={form.naoInteresse} max={L.texto} />
            </div>
            <Textarea
              id="q-nao-interesse"
              rows={4}
              maxLength={L.texto}
              value={form.naoInteresse}
              placeholder={`Ex.: ${QUALIFICACAO_PADRAO.naoInteresse}`}
              onChange={(e) => set({ naoInteresse: e.target.value })}
            />
          </div>
        </div>
      </Bloco>

      <Bloco
        icone={ListChecks}
        titulo="Perguntas de qualificação"
        dica="A IA pergunta uma por vez, no tom do seu prompt, e pula o que o lead já contou. As respostas ficam no card. Quanto mais qualificado, melhor o encaminhamento."
      >
        {form.perguntas.length ? (
          <ol className="space-y-3">
            {form.perguntas.map((p, i) => (
              <LinhaPergunta
                key={i}
                p={p}
                i={i}
                total={form.perguntas.length}
                repetida={repetidas.has(normalizarCampo(p.rotulo))}
                onChange={(patch) => setPergunta(i, patch)}
                onMover={(d) => mover(i, d)}
                onRemover={() => setForm((f) => ({ ...f, perguntas: f.perguntas.filter((_, j) => j !== i) }))}
              />
            ))}
          </ol>
        ) : (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            Sem perguntas: a IA só entende o que o lead procura e encaminha quando ele aceitar falar com o especialista.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {obrigatorias
              ? `${obrigatorias} obrigatória${obrigatorias === 1 ? '' : 's'}: sem ${obrigatorias === 1 ? 'ela' : 'elas'}, a IA não consegue encaminhar (a não ser que o lead peça o especialista).`
              : 'Nenhuma obrigatória: a IA encaminha quando o lead aceitar.'}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={form.perguntas.length >= L.perguntas}
            onClick={() => set({ perguntas: [...form.perguntas, { rotulo: '', pergunta: '', obrigatoria: false }] })}
          >
            <Plus className="mr-1.5 h-4 w-4" />
            Adicionar pergunta
          </Button>
        </div>
      </Bloco>

      <Bloco
        icone={UserX}
        titulo="Fora do perfil"
        dica="Quando o lead não é o público atendido, a IA leva o card para Fora do perfil e se despede. Em branco, a IA nunca desqualifica sozinha."
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="q-fora">Fora do perfil quando</Label>
              <Contador valor={form.foraDoPerfil} max={L.texto} />
            </div>
            <Textarea
              id="q-fora"
              rows={4}
              maxLength={L.texto}
              value={form.foraDoPerfil}
              placeholder="Ex.: empresa com menos de 5 funcionários, ou fora do Brasil."
              onChange={(e) => set({ foraDoPerfil: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="q-fora-msg">Mensagem de despedida</Label>
              <Contador valor={form.mensagemForaDoPerfil} max={L.mensagem} />
            </div>
            <Textarea
              id="q-fora-msg"
              rows={4}
              maxLength={L.mensagem}
              value={form.mensagemForaDoPerfil}
              onChange={(e) => set({ mensagemForaDoPerfil: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              A IA adapta ao contexto sem mudar o sentido. <code>{'{nome}'}</code> vira o primeiro nome do lead;{' '}
              <code>{'{empresa}'}</code>, o nome da empresa.
            </p>
          </div>
        </div>
      </Bloco>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-3 rounded-xl border bg-background/95 p-3 shadow-sm backdrop-blur">
        {alterado && <span className="mr-auto text-sm text-muted-foreground">Alterações não salvas</span>}
        {invalido && <span className="text-sm text-destructive">Dê um nome único a cada pergunta.</span>}
        <Button onClick={salvarForm} disabled={!alterado || invalido || salvar.isPending}>
          {salvar.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          Salvar qualificação
        </Button>
      </div>
    </Area>
  );
}
