import { apiFetch } from '@/lib/api/client';
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  CalendarDays,
  CheckCircle2,
  CircleDashed,
  Copy,
  Eye,
  EyeOff,
  HardDrive,
  Loader2,
  Plug,
  Save,
  Settings as SettingsIcon,
  Sparkles,
  Workflow,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { EmailDiagnosticoCard } from '@/components/super-admin/EmailDiagnosticoCard';

interface SystemSetting {
  key: string;
  grupo?: string;
  label: string;
  description: string;
  is_secret: boolean;
  placeholder?: string;
  value: string | null;
  has_value: boolean;
  updated_at: string | null;
}

interface Subgrupo {
  grupo: string;
  titulo?: string;
  ajuda?: string;
}

interface Grupo {
  id: string;
  titulo: string;
  descricao: string;
  Icone: LucideIcon;
  subgrupos: Subgrupo[];
}

/** Como a página se organiza (v1.99): um cartão por assunto. */
const GRUPOS: Grupo[] = [
  {
    id: 'reserve_maya',
    titulo: 'Reserve Maya',
    descricao: 'Ligação da IA e da Agenda da Casa com o Reserve Maya. Valem para todos os restaurantes.',
    Icone: Plug,
    subgrupos: [
      {
        grupo: 'reserve_maya_mcp',
        titulo: 'MCP da IA (reservas)',
        ajuda: 'A IA consulta vaga e faz reservas por aqui. Em cada WhatsApp: Agente de IA › Ferramentas › "Usar o MCP do Reserve Maya".',
      },
      {
        grupo: 'reserve_maya_calendario',
        titulo: 'Calendário oficial',
        ajuda: 'O Chat lê os dias abertos e fechados e as faixas de horário, e recebe um aviso quando o calendário muda. Vazio = desligado.',
      },
    ],
  },
  {
    id: 'openai',
    titulo: 'OpenAI',
    descricao: 'Chave usada quando o restaurante não tem chave própria.',
    Icone: Sparkles,
    subgrupos: [{ grupo: 'openai' }],
  },
  {
    id: 'n8n',
    titulo: 'n8n (motor antigo de IA)',
    descricao: 'Só para os agentes que ainda respondem pelo n8n.',
    Icone: Workflow,
    subgrupos: [{ grupo: 'n8n' }],
  },
  {
    id: 'armazenamento',
    titulo: 'Armazenamento de arquivos (Backblaze B2)',
    descricao: 'Onde ficam as mídias das conversas e os arquivos da base de conhecimento.',
    Icone: HardDrive,
    subgrupos: [{ grupo: 'armazenamento' }],
  },
];

type EstadoTeste = 'ok' | 'erro' | 'pendente' | 'desligado';
interface LinhaTeste {
  estado: EstadoTeste;
  mensagem: string;
}
interface ResultadoReserveMaya {
  mcp: LinhaTeste;
  calendario: LinhaTeste;
  aviso: LinhaTeste;
}

function IconeEstado({ estado }: { estado: EstadoTeste }) {
  if (estado === 'ok') return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />;
  if (estado === 'erro') return <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />;
  return <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />;
}

export default function SystemSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  // Tracks que campos secretos o user editou: pra nao mandar a mascara de volta
  const [editedSecrets, setEditedSecrets] = useState<Record<string, boolean>>({});

  const { data: settings, isLoading } = useQuery<SystemSetting[]>({
    queryKey: ['system-settings'],
    queryFn: async () => {
      const res = await apiFetch('/api/admin/system-settings');
      if (!res.ok) throw new Error('Falha ao buscar settings');
      return res.json();
    },
  });

  // Inicializa o estado do form quando dados chegam
  useEffect(() => {
    if (!settings) return;
    const initial: Record<string, string> = {};
    for (const s of settings) {
      initial[s.key] = s.value || '';
    }
    setValues(initial);
    setEditedSecrets({});
  }, [settings]);

  // Algo mudou e ainda não foi salvo? (os testes usam o que está salvo)
  const naoSalvo = useMemo(
    () => (settings || []).some((s) => (s.is_secret ? !!editedSecrets[s.key] : (values[s.key] || '') !== (s.value || ''))),
    [settings, values, editedSecrets]
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Pra campos secretos: so manda se foi editado nesta sessao.
      // Senao a mascara "••••xyz" iria sobrescrever o valor real no banco.
      const toSave = (settings || [])
        .map((s) => {
          if (s.is_secret && !editedSecrets[s.key]) {
            return null;
          }
          return { key: s.key, value: values[s.key] || null };
        })
        .filter((x): x is { key: string; value: string | null } => x !== null);

      const res = await apiFetch('/api/admin/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: toSave }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Falha ao salvar');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['system-settings'] });
      toast({ title: 'Configurações salvas', description: 'Alterações entram em vigor imediatamente.' });
    },
    onError: (e: Error) => {
      toast({ title: 'Erro ao salvar', description: e.message, variant: 'destructive' });
    },
  });

  const handleChange = (key: string, value: string, isSecret: boolean) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (isSecret) setEditedSecrets((prev) => ({ ...prev, [key]: true }));
  };

  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; details?: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const handleTestOpenAI = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiFetch('/api/admin/system-settings/test-openai');
      const data = await res.json();
      const details =
        data.length !== undefined
          ? `key ...${data.last_chars} (${data.length} chars${data.has_whitespace ? ', COM whitespace' : ''})`
          : undefined;
      setTestResult({
        ok: !!data.ok,
        message: data.message || (data.ok ? 'OK' : 'Falha'),
        details,
      });
    } catch (e) {
      setTestResult({ ok: false, message: e instanceof Error ? e.message : 'Erro de rede' });
    } finally {
      setTesting(false);
    }
  };

  // v1.99: teste das três ligações com o Reserve Maya (MCP, calendário, aviso).
  const [testeRM, setTesteRM] = useState<ResultadoReserveMaya | null>(null);
  const [testandoRM, setTestandoRM] = useState(false);
  const testarReserveMaya = async () => {
    setTestandoRM(true);
    setTesteRM(null);
    try {
      const res = await apiFetch('/api/admin/system-settings/test-reserve-maya');
      if (!res.ok) throw new Error('Não foi possível testar agora.');
      setTesteRM((await res.json()) as ResultadoReserveMaya);
    } catch (e) {
      toast({ title: 'Erro ao testar', description: e instanceof Error ? e.message : 'Erro de rede', variant: 'destructive' });
    } finally {
      setTestandoRM(false);
    }
  };

  const enderecoDoAviso = typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/calendar-sync` : '';
  const copiarEnderecoDoAviso = async () => {
    try {
      await navigator.clipboard.writeText(enderecoDoAviso);
      toast({ title: 'Endereço copiado', description: 'Cole no Reserve Maya em MAYA_CHAT_WEBHOOK_URL.' });
    } catch {
      toast({ title: 'Não consegui copiar', description: enderecoDoAviso });
    }
  };

  const toggleReveal = (key: string) => {
    setRevealed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const doGrupo = (grupo: string) => (settings || []).filter((s) => s.grupo === grupo);
  const conhecidos = new Set(GRUPOS.flatMap((g) => g.subgrupos.map((sg) => sg.grupo)));
  const outros = (settings || []).filter((s) => !s.grupo || !conhecidos.has(s.grupo));

  const campo = (s: SystemSetting) => {
    const isSecretMasked = s.is_secret && !editedSecrets[s.key] && !revealed[s.key];
    return (
      <div key={s.key} className="space-y-2">
        <Label htmlFor={s.key} className="font-medium">
          {s.label}
          {s.has_value && <span className="ml-2 text-xs font-normal text-emerald-600">• configurado</span>}
        </Label>
        <div className="flex gap-2">
          <Input
            id={s.key}
            type={s.is_secret && !revealed[s.key] && !editedSecrets[s.key] ? 'password' : 'text'}
            placeholder={s.placeholder}
            value={isSecretMasked && s.has_value ? '' : values[s.key] || ''}
            onChange={(e) => handleChange(s.key, e.target.value, s.is_secret)}
            className="font-mono text-sm"
            autoComplete="off"
          />
          {s.is_secret && (
            <Button type="button" variant="outline" size="icon" onClick={() => toggleReveal(s.key)} title={revealed[s.key] ? 'Esconder' : 'Revelar'}>
              {revealed[s.key] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{s.description}</p>
        {s.is_secret && s.has_value && !editedSecrets[s.key] && (
          <p className="text-[11px] italic text-muted-foreground">Deixe em branco para manter o valor atual.</p>
        )}
      </div>
    );
  };

  const botaoSalvar = (
    <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
      {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
      Salvar
    </Button>
  );

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold">
            <SettingsIcon className="h-7 w-7" />
            Configurações do Sistema
          </h1>
          <p className="mt-1 text-muted-foreground">Endereços e chaves globais, por assunto. Valem na hora, sem reiniciar o servidor.</p>
        </div>
        {botaoSalvar}
      </div>

      {GRUPOS.map((g) => {
        const temCampos = g.subgrupos.some((sg) => doGrupo(sg.grupo).length > 0);
        if (!temCampos) return null;
        return (
          <Card key={g.id}>
            <CardHeader className="pb-4">
              <CardTitle className="flex items-center gap-2 text-lg">
                <g.Icone className="h-5 w-5 text-primary" />
                {g.titulo}
              </CardTitle>
              <CardDescription>{g.descricao}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {g.subgrupos.map((sg, i) => {
                const campos = doGrupo(sg.grupo);
                if (!campos.length) return null;
                return (
                  <section key={sg.grupo} className={cn('space-y-4', i > 0 && 'border-t pt-6')}>
                    {sg.titulo && (
                      <div className="space-y-1">
                        <h3 className="text-sm font-semibold">{sg.titulo}</h3>
                        {sg.ajuda && <p className="text-xs text-muted-foreground">{sg.ajuda}</p>}
                      </div>
                    )}
                    {campos.map(campo)}

                    {/* O endereço que o Reserve Maya chama: para colar lá. */}
                    {sg.grupo === 'reserve_maya_calendario' && (
                      <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                        <Label className="flex items-center gap-1.5 font-medium">
                          <CalendarDays className="h-4 w-4 text-muted-foreground" />
                          Endereço do aviso (cole no Reserve Maya em MAYA_CHAT_WEBHOOK_URL)
                        </Label>
                        <div className="flex gap-2">
                          <Input readOnly value={enderecoDoAviso} className="font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
                          <Button type="button" variant="outline" size="icon" onClick={copiarEnderecoDoAviso} title="Copiar">
                            <Copy className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}

              {/* Testes do grupo, com os valores salvos. */}
              {g.id === 'reserve_maya' && (
                <div className="space-y-3 border-t pt-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="outline" size="sm" onClick={testarReserveMaya} disabled={testandoRM}>
                      {testandoRM ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Zap className="mr-2 h-4 w-4" />}
                      Testar Reserve Maya
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {naoSalvo ? 'Há alterações não salvas: o teste usa os valores salvos.' : 'Usa os valores salvos. Nada é alterado.'}
                    </span>
                  </div>
                  {testeRM && (
                    <ul className="space-y-2 rounded-md border p-3 text-sm">
                      {(
                        [
                          ['MCP da IA', testeRM.mcp],
                          ['Calendário (consulta)', testeRM.calendario],
                          ['Calendário (aviso de mudança)', testeRM.aviso],
                        ] as const
                      ).map(([nome, linha]) => (
                        <li key={nome} className="flex gap-2">
                          <IconeEstado estado={linha.estado} />
                          <span>
                            <span className="font-medium">{nome}:</span> {linha.mensagem}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {g.id === 'openai' && (
                <div className="space-y-2 border-t pt-5">
                  <Button variant="outline" size="sm" onClick={handleTestOpenAI} disabled={testing}>
                    {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Zap className="mr-2 h-4 w-4" />}
                    Testar chave da OpenAI
                  </Button>
                  {testResult && (
                    <div
                      className={cn(
                        'rounded-md border p-3 text-sm',
                        testResult.ok
                          ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/20'
                          : 'border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/20'
                      )}
                    >
                      <div className="flex items-center gap-2">
                        {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="h-4 w-4 shrink-0 text-rose-600" />}
                        <span className="font-medium">{testResult.message}</span>
                      </div>
                      {testResult.details && <p className="mt-1 font-mono text-xs text-muted-foreground">{testResult.details}</p>}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}

      {outros.length > 0 && (
        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="text-lg">Outros</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">{outros.map(campo)}</CardContent>
        </Card>
      )}

      <div className="flex justify-end">{botaoSalvar}</div>

      {/* SMTP vem do ambiente, nao do banco: aqui so status e teste. */}
      <EmailDiagnosticoCard />

      <Card className="border-dashed">
        <CardContent className="space-y-2 pt-6 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">Ordem de resolução</p>
          <ol className="list-inside list-decimal space-y-1">
            <li>Valor configurado aqui (DB)</li>
            <li>Variável de ambiente (legado: em breve descontinuado)</li>
            <li>Default no código</li>
          </ol>
          <p className="pt-2">Cache: 60 segundos. Quando você salva aqui, o cache é invalidado imediatamente.</p>
        </CardContent>
      </Card>
    </div>
  );
}
