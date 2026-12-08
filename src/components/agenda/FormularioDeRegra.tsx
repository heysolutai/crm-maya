'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, CalendarDays, Check, ExternalLink, Info, Loader2, Lock, MessageSquareQuote, Plus, X } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DateInputBR } from '@/components/ui/date-input-br';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAlterarAgenda, useAlterarCategoria, type Categoria, type OperacaoAgenda, type RegraDaTela, type TipoRegra } from '@/hooks/useAgenda';
import {
  alertasDaRegra,
  dataValida,
  diaDaSemana,
  LINK_RESERVE_MAYA,
  proximasDatas,
  regrasEmConflito,
  resolverDia,
  rotuloDoDia,
  sugerirAssunto,
  type RegraAgenda,
} from '@/lib/agenda/regras';
import { Input } from '@/components/ui/input';
import { corDaCategoria, DIAS_CURTOS, DIAS_LETRA, DIAS_NOME, dicaDaCategoria, exemploDoTexto } from './visual';

/** mudar-dia (v1.98): a regra de sempre muda só numa data (categoria e dia já escolhidos). */
export type ModoDoFormulario = 'criar' | 'editar' | 'duplicar' | 'mudar-dia';

interface Props {
  aberto: boolean;
  modo: ModoDoFormulario;
  /** Regra de origem (editar ou duplicar) ou a regra de sempre (mudar-dia). */
  regra: RegraDaTela | null;
  /** Criar já num dia (clique no calendário) ou o dia da mudança (mudar-dia). */
  dataInicial: string | null;
  /** Todas as regras: prévia do que vale no dia escolhido. */
  regras: RegraDaTela[];
  categorias: Categoria[];
  hoje: string;
  onFechar: () => void;
  /** v1.104: no choque de assunto, "É o mesmo assunto? Editar a regra existente". */
  onEditarRegra?: (regra: RegraDaTela) => void;
}

interface Estado {
  categoria: string;
  tipo: TipoRegra;
  data: string;
  inicio: string;
  fim: string;
  dias: number[];
  /** Toda semana: limitar a um período. */
  vigencia: boolean;
  texto: string;
  nota: string;
  ativa: boolean;
}

const TIPOS: { valor: TipoRegra; rotulo: string }[] = [
  { valor: 'data', rotulo: 'Um dia' },
  { valor: 'periodo', rotulo: 'Período' },
  { valor: 'semanal', rotulo: 'Toda semana' },
];

function estadoInicial(regra: RegraDaTela | null, dataInicial: string | null, modo: ModoDoFormulario): Estado {
  if (modo === 'mudar-dia' && regra) {
    // Já na categoria da regra de sempre, no dia escolhido, com o texto dela para ajustar.
    return { categoria: regra.categoria, tipo: 'data', data: dataInicial ?? '', inicio: '', fim: '', dias: [], vigencia: false, texto: regra.textoCliente, nota: '', ativa: true };
  }
  if (regra) {
    return {
      categoria: regra.categoria,
      tipo: regra.tipo,
      data: regra.tipo === 'data' ? regra.inicio ?? '' : '',
      inicio: regra.tipo !== 'data' ? regra.inicio ?? '' : '',
      fim: regra.fim ?? '',
      dias: regra.diasSemana,
      vigencia: regra.tipo === 'semanal' && !!(regra.inicio || regra.fim),
      texto: regra.textoCliente,
      nota: regra.notaInterna ?? '',
      ativa: regra.ativa,
    };
  }
  return { categoria: 'entrada', tipo: 'data', data: dataInicial ?? '', inicio: '', fim: '', dias: [], vigencia: false, texto: '', nota: '', ativa: true };
}

/** Problema que impede salvar (null = pode). */
function problema(e: Estado, hoje: string, criando: boolean, deSempre: RegraDaTela | null): string | null {
  if (deSempre && e.texto.trim() === deSempre.textoCliente.trim()) {
    return 'O texto está igual ao de sempre. Escreva o que muda neste dia (ou use “Não vale neste dia” no painel do dia).';
  }
  if (!e.categoria) return 'Escolha a categoria.';
  if (e.tipo === 'data') {
    if (!e.data) return 'Escolha o dia.';
    if (criando && e.data < hoje) return 'Esse dia já passou.';
  } else if (e.tipo === 'periodo') {
    if (!e.inicio || !e.fim) return 'Escolha o início e o fim do período.';
    if (e.inicio > e.fim) return 'O início vem depois do fim.';
    if (criando && e.fim < hoje) return 'Esse período já passou.';
  } else {
    if (!e.dias.length) return 'Escolha pelo menos um dia da semana.';
    if (e.vigencia && e.inicio && e.fim && e.inicio > e.fim) return 'O início vem depois do fim.';
  }
  if (!e.texto.trim()) return 'Escreva o que a IA vai informar.';
  return null;
}

function operacao(e: Estado, modo: ModoDoFormulario, regra: RegraDaTela | null): OperacaoAgenda {
  const quando =
    e.tipo === 'data'
      ? { data: e.data }
      : e.tipo === 'periodo'
        ? { inicio: e.inicio, fim: e.fim }
        : { dias_semana: [...e.dias].sort((a, b) => a - b), inicio: e.vigencia ? e.inicio || null : null, fim: e.vigencia ? e.fim || null : null };
  const campos = {
    categoria: e.categoria,
    tipo: e.tipo,
    ...quando,
    texto_cliente: e.texto.trim(),
    nota_interna: e.nota.trim() || null,
    ativa: e.ativa,
  };
  return modo === 'editar' && regra ? { acao: 'editar', id: regra.id, versao: regra.versao, ...campos } : { acao: 'criar', ...campos };
}

/** Regra da tela no formato das funções da agenda (a versão é o updatedAt). */
const comoRegra = (r: RegraDaTela): RegraAgenda => ({
  id: r.id,
  categoria: r.categoria,
  tipo: r.tipo,
  inicio: r.inicio,
  fim: r.fim,
  diasSemana: r.diasSemana,
  textoCliente: r.textoCliente,
  notaInterna: r.notaInterna,
  ativa: r.ativa,
  atualizadaEm: r.versao,
});

/** "2026-12-15" -> "ter 15/12" */
const dataCurta = (iso: string) => `${DIAS_CURTOS[diaDaSemana(iso)]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Rótulo pequeno de cada bloco do formulário. */
function Rotulo({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </Label>
  );
}

export function FormularioDeRegra({ aberto, modo, regra, dataInicial, regras, categorias, hoje, onFechar, onEditarRegra }: Props) {
  const [e, setE] = useState<Estado>(() => estadoInicial(regra, dataInicial, modo));
  const [erro, setErro] = useState<string | null>(null);
  const [novaCategoria, setNovaCategoria] = useState<string | null>(null);
  /** Nome do assunto novo no choque (null = a sugestão tirada do texto). */
  const [nomeAssunto, setNomeAssunto] = useState<string | null>(null);
  const salvar = useAlterarAgenda();
  const criarCategoria = useAlterarCategoria();

  // Cada abertura começa do zero (ou da regra escolhida).
  useEffect(() => {
    if (!aberto) return;
    setE(estadoInicial(regra, dataInicial, modo));
    setErro(null);
    setNovaCategoria(null);
    setNomeAssunto(null);
  }, [aberto, regra, dataInicial, modo]);

  const set = (patch: Partial<Estado>) => {
    setE((atual) => ({ ...atual, ...patch }));
    setErro(null);
  };
  const criando = modo !== 'editar';
  const mudarDia = modo === 'mudar-dia' && !!regra;
  const deSempre = mudarDia ? regra : null;

  // v1.101: dia fechado no Reserve Maya só para consulta. Avisa assim que a
  // data é escolhida; o servidor confere de novo ao salvar (e recusa).
  const dataParaConferir = aberto && e.tipo === 'data' && dataValida(e.data) ? e.data : null;
  const { data: diaRM } = useQuery({
    queryKey: ['agenda-dia-reserve-maya', dataParaConferir],
    queryFn: async (): Promise<{ fechado: boolean; motivo: string | null }> => {
      const res = await apiFetch(`/api/agenda/dia-reserve-maya?data=${encodeURIComponent(dataParaConferir ?? '')}`);
      if (!res.ok) return { fechado: false, motivo: null };
      return res.json();
    },
    enabled: !!dataParaConferir,
    staleTime: 60_000,
  });
  const fechadoNoRM = !!dataParaConferir && !!diaRM?.fechado;
  // Desativar ou mexer só na nota de uma regra antiga continua livre (o mesmo critério do servidor).
  const programacaoNova =
    e.tipo === 'data' &&
    e.ativa &&
    !!e.texto.trim() &&
    (modo !== 'editar' || !regra || regra.tipo !== 'data' || e.data !== (regra.inicio ?? '') || e.texto.trim() !== regra.textoCliente.trim() || !regra.ativa);
  const fraseFechado = `Este dia está fechado no Reserve Maya${diaRM?.motivo ? ` (${diaRM.motivo})` : ''}. Para cadastrar programação, abra o dia lá primeiro.`;
  // v1.104: choque de assunto (a mesma conta do servidor, feita aqui antes de salvar).
  // Cada assunto tem uma resposta por dia: a saída é um assunto próprio, em um clique.
  const choque = useMemo(() => {
    if (mudarDia || !e.ativa || !e.texto.trim() || !e.categoria) return null;
    const nova = {
      id: modo === 'editar' ? regra?.id : undefined,
      categoria: e.categoria,
      tipo: e.tipo,
      inicio: e.tipo === 'data' ? e.data || null : e.tipo === 'periodo' ? e.inicio || null : e.vigencia ? e.inicio || null : null,
      fim: e.tipo === 'periodo' ? e.fim || null : e.tipo === 'semanal' && e.vigencia ? e.fim || null : null,
      diasSemana: e.tipo === 'semanal' ? e.dias : [],
      textoCliente: e.texto,
      notaInterna: null,
      ativa: true,
    };
    const [primeira] = regrasEmConflito(nova, regras.map(comoRegra));
    return primeira ? regras.find((r) => r.id === primeira.id) ?? null : null;
  }, [mudarDia, e, modo, regra?.id, regras]);
  const sugestaoDeAssunto = sugerirAssunto(e.texto);
  const nomeDoAssuntoNovo = (nomeAssunto ?? sugestaoDeAssunto).trim();
  const nomeDoAssuntoAtual = categorias.find((c) => c.chave === e.categoria)?.nome ?? e.categoria;

  const bloqueio =
    problema(e, hoje, criando, deSempre) ??
    (fechadoNoRM && programacaoNova ? fraseFechado : null) ??
    (choque ? 'Esse assunto já tem uma regra nesses dias. Salve num assunto próprio ou edite a regra existente.' : null);
  const original = useMemo(() => JSON.stringify(estadoInicial(regra, dataInicial, modo)), [regra, dataInicial, modo]);
  const semMudanca = modo === 'editar' && JSON.stringify(e) === original;
  const texto = e.texto.trim();
  // Mesmos alertas do MCP (dia fechado, vaga, reserva...): aparecem enquanto digita e não impedem salvar.
  const alertas = useMemo(
    () =>
      texto
        ? alertasDaRegra({
            categoria: e.categoria,
            tipo: e.tipo,
            inicio: e.vigencia ? e.inicio || null : null,
            fim: e.vigencia ? e.fim || null : null,
            diasSemana: e.tipo === 'semanal' ? e.dias : [],
            textoCliente: texto,
          })
        : [],
    [texto, e.categoria, e.tipo, e.vigencia, e.inicio, e.fim, e.dias]
  );
  const conflito = alertas.find((a) => a.tipo === 'reservas');
  const outrosAlertas = alertas.filter((a) => a.tipo !== 'reservas');
  const dica = dicaDaCategoria(e.categoria);

  // Toda semana: as próximas datas, para conferir antes de salvar.
  const proximas = useMemo(
    () =>
      e.tipo === 'semanal' && e.dias.length
        ? proximasDatas({ tipo: 'semanal', inicio: e.vigencia ? e.inicio || null : null, fim: e.vigencia ? e.fim || null : null, diasSemana: e.dias }, hoje, 4)
        : [],
    [e.tipo, e.dias, e.vigencia, e.inicio, e.fim, hoje]
  );

  // Um dia: o que mais vale nesse dia (sem a própria regra, na edição).
  const doDia = useMemo(() => {
    if (e.tipo !== 'data' || mudarDia || !dataValida(e.data)) return null;
    const outras = regras.filter((r) => !(modo === 'editar' && r.id === regra?.id)).map(comoRegra);
    const itens = resolverDia(outras, e.data, categorias).itens;
    return {
      noLugarDe: itens.find((i) => i.categoria === e.categoria && i.tipo !== 'data') ?? null,
      outrasCategorias: itens.filter((i) => i.categoria !== e.categoria),
    };
  }, [e.tipo, e.data, e.categoria, mudarDia, regras, modo, regra?.id, categorias]);

  const enviar = () => {
    if (bloqueio) return setErro(bloqueio);
    if (semMudanca) return onFechar();
    salvar.mutate(operacao(e, modo, regra), {
      onSuccess: () => {
        toast.success(deSempre ? `Mudança salva só para ${rotuloDoDiaEscolhido.split(', ')[1] ?? 'este dia'}` : modo === 'editar' ? 'Regra atualizada' : 'Regra criada');
        onFechar();
      },
      onError: (err) => setErro(err instanceof Error ? err.message : 'Não foi possível salvar.'),
    });
  };

  const adicionarCategoria = () => {
    const nome = (novaCategoria ?? '').trim();
    if (nome.length < 2) return;
    criarCategoria.mutate(
      { acao: 'criar', nome },
      {
        onSuccess: (r) => {
          set({ categoria: r.chave });
          setNovaCategoria(null);
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível criar o assunto.'),
      }
    );
  };

  // v1.104: choque de assunto -> cria o assunto novo e já salva a regra nele.
  const criarAssuntoESalvar = () => {
    const nome = nomeDoAssuntoNovo;
    if (nome.length < 2) return setErro('Dê um nome ao assunto novo (pelo menos 2 letras).');
    const semChoque = problema(e, hoje, criando, deSempre) ?? (fechadoNoRM && programacaoNova ? fraseFechado : null);
    if (semChoque) return setErro(semChoque);
    criarCategoria.mutate(
      { acao: 'criar', nome },
      {
        onSuccess: (r) => {
          set({ categoria: r.chave });
          salvar.mutate(operacao({ ...e, categoria: r.chave }, modo, regra), {
            onSuccess: () => {
              toast.success(`Salvo no assunto “${nome}”`);
              onFechar();
            },
            onError: (err) => setErro(err instanceof Error ? err.message : 'Não foi possível salvar.'),
          });
        },
        onError: (err) => setErro(err instanceof Error ? err.message : 'Não foi possível criar o assunto.'),
      }
    );
  };

  const rotuloDoDiaEscolhido = dataValida(e.data) ? rotuloDoDia(e.data) : '';
  const titulo = mudarDia
    ? `Mudar só em ${rotuloDoDiaEscolhido.split(', ')[1] ?? ''}`
    : modo === 'editar'
      ? 'Editar regra'
      : modo === 'duplicar'
        ? 'Duplicar regra'
        : 'Nova regra';

  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && onFechar()}>
      <DialogContent className="max-h-[92vh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <DialogHeader className="space-y-1 border-b px-6 py-5 text-left">
          <DialogTitle className="text-xl">{titulo}</DialogTitle>
          <DialogDescription>
            {deSempre
              ? `Nos outros dias continua “${deSempre.textoCliente}” (${deSempre.quando}).`
              : modo === 'duplicar'
                ? 'Ajuste o dia ou a categoria da cópia.'
                : 'O que a IA conta ao cliente em cada data.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 px-6 py-5">
          {/* v1.101: a data escolhida está fechada no Reserve Maya. */}
          {fechadoNoRM && (
            <div role="alert" className="flex gap-3 rounded-lg border border-l-4 border-amber-500/40 border-l-amber-500 bg-amber-50 px-3.5 py-3 text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-1 text-sm">
                <p className="font-semibold leading-snug">Dia fechado no Reserve Maya{diaRM?.motivo ? ` · ${diaRM.motivo}` : ''}</p>
                <p className="leading-snug">A IA diz que a casa estará fechada nesse dia. Para cadastrar programação, abra o dia no Reserve Maya primeiro.</p>
                <a
                  href={LINK_RESERVE_MAYA}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 pt-0.5 font-medium underline underline-offset-2 hover:no-underline"
                >
                  Abrir o Reserve Maya
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              </div>
            </div>
          )}

          {/* Mudar só neste dia: categoria e dia já escolhidos (só o texto muda). */}
          {deSempre && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-muted/30 px-4 py-3 text-sm">
              <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', corDaCategoria(deSempre.categoria, categorias).etiqueta)}>
                <span className={cn('h-1.5 w-1.5 rounded-full', corDaCategoria(deSempre.categoria, categorias).ponto)} />
                {deSempre.nomeCategoria}
              </span>
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <CalendarDays className="h-3.5 w-3.5" />
                Só em {rotuloDoDiaEscolhido}
              </span>
            </div>
          )}

          {/* O que cabe aqui (e o que é do calendário de reservas). */}
          {!deSempre && (
          <div className="space-y-1.5 rounded-xl border bg-muted/30 px-4 py-3 text-[13px] leading-snug">
            <p className="flex gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              <span>
                <span className="font-medium">Use para:</span>{' '}
                <span className="text-muted-foreground">valor de entrada, rodízio, atração, promoção ou aviso.</span>
              </span>
            </p>
            <p className="flex gap-2">
              <X className="mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" aria-hidden />
              <span>
                <span className="font-medium">Não use para:</span>{' '}
                <span className="text-muted-foreground">
                  horários, dias fechados, vagas e reservas, com ou sem pagamento antecipado. Isso fica no{' '}
                </span>
                <a href={LINK_RESERVE_MAYA} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-2 hover:underline">
                  Reserve Maya
                </a>
                .
              </span>
            </p>
          </div>
          )}

          {/* Assunto (no código: categoria). v1.104: "Assunto" deixa claro que é uma resposta por dia. */}
          {!deSempre && (
          <div className="space-y-2.5">
            <Rotulo>Assunto</Rotulo>
            <div className="flex flex-wrap gap-2">
              {categorias.map((c) => {
                const ativo = e.categoria === c.chave;
                const cor = corDaCategoria(c.chave, categorias);
                return (
                  <button
                    key={c.chave}
                    type="button"
                    aria-pressed={ativo}
                    onClick={() => set({ categoria: c.chave })}
                    className={cn(
                      'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      ativo ? cn('shadow-sm', cor.escolhida) : 'border-border bg-background text-foreground/80 hover:border-foreground/25 hover:text-foreground'
                    )}
                  >
                    <span className={cn('h-2 w-2 rounded-full', cor.ponto)} />
                    {c.nome}
                  </button>
                );
              })}
              {novaCategoria === null ? (
                <button
                  type="button"
                  onClick={() => setNovaCategoria('')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-dashed px-3.5 text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Novo
                </button>
              ) : (
                <div className="flex h-9 items-center gap-1 rounded-full border pl-3.5 pr-1">
                  <input
                    autoFocus
                    value={novaCategoria}
                    maxLength={40}
                    onChange={(ev) => setNovaCategoria(ev.target.value)}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') {
                        ev.preventDefault();
                        adicionarCategoria();
                      }
                      if (ev.key === 'Escape') setNovaCategoria(null);
                    }}
                    placeholder="Ex.: Happy hour"
                    className="w-32 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    aria-label="Nome do novo assunto"
                  />
                  <Button type="button" size="sm" className="h-7 rounded-full px-3" onClick={adicionarCategoria} disabled={criarCategoria.isPending || (novaCategoria ?? '').trim().length < 2}>
                    {criarCategoria.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Criar'}
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-7 w-7 rounded-full" onClick={() => setNovaCategoria(null)} aria-label="Cancelar">
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Cada assunto tem uma resposta por dia. Dois valores no mesmo dia (ex.: almoço e brunch)? Use dois assuntos, ou escreva os dois no
              mesmo texto.
            </p>
            {dica && <p className="text-xs text-muted-foreground">{dica}</p>}
          </div>
          )}

          {/* Quando vale */}
          {!deSempre && (
          <div className="space-y-3">
            <Rotulo>Quando vale</Rotulo>
            <div role="radiogroup" aria-label="Quando vale" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              {TIPOS.map((t) => {
                const ativo = e.tipo === t.valor;
                return (
                  <button
                    key={t.valor}
                    type="button"
                    role="radio"
                    aria-checked={ativo}
                    onClick={() => set({ tipo: t.valor })}
                    className={cn(
                      'min-h-9 rounded-md px-2 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      ativo ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {t.rotulo}
                  </button>
                );
              })}
            </div>

            {e.tipo === 'data' && (
              <div>
                <Label htmlFor="agenda-dia" className="sr-only">
                  Dia
                </Label>
                <DateInputBR id="agenda-dia" value={e.data} min={criando ? hoje : undefined} onChange={(ev) => set({ data: ev.target.value })} />
                {doDia?.noLugarDe && (
                  <p className="mt-2 flex gap-2 text-xs text-muted-foreground">
                    <Info className="mt-px h-3.5 w-3.5 shrink-0" />
                    <span>
                      Neste dia, esta regra fica no lugar de “{doDia.noLugarDe.texto}”. Nos outros dias, a de sempre continua.
                    </span>
                  </p>
                )}
                {doDia && doDia.outrasCategorias.length > 0 && (
                  <div role="status" className="mt-2 space-y-2 rounded-lg border border-sky-500/25 bg-sky-50/70 px-3.5 py-3 text-sm text-sky-950 dark:bg-sky-500/[0.07] dark:text-sky-100">
                    <p className="leading-snug">
                      Neste dia também aparece{' '}
                      {doDia.outrasCategorias.map((i, n) => (
                        <span key={i.categoria}>
                          {n > 0 && (n === doDia.outrasCategorias.length - 1 ? ' e ' : ', ')}“{i.texto}” ({i.nomeCategoria})
                        </span>
                      ))}
                      . Os textos aparecem juntos para o cliente. Se a ideia é trocar um deles, use a mesma categoria.
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {doDia.outrasCategorias.slice(0, 3).map((i) => (
                        <Button key={i.categoria} type="button" variant="outline" size="sm" className="h-7 bg-background" onClick={() => set({ categoria: i.categoria })}>
                          Usar {i.nomeCategoria}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {e.tipo === 'periodo' && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="agenda-periodo-inicio" className="text-xs font-normal text-muted-foreground">
                    De
                  </Label>
                  <DateInputBR id="agenda-periodo-inicio" value={e.inicio} onChange={(ev) => set({ inicio: ev.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="agenda-periodo-fim" className="text-xs font-normal text-muted-foreground">
                    Até
                  </Label>
                  <DateInputBR id="agenda-periodo-fim" value={e.fim} min={e.inicio || undefined} onChange={(ev) => set({ fim: ev.target.value })} />
                </div>
              </div>
            )}

            {e.tipo === 'semanal' && (
              <div className="space-y-3">
                <div className="flex justify-between gap-1.5 sm:justify-start">
                  {DIAS_LETRA.map((letra, i) => {
                    const ativo = e.dias.includes(i);
                    return (
                      <button
                        key={i}
                        type="button"
                        aria-pressed={ativo}
                        aria-label={DIAS_NOME[i]}
                        title={DIAS_NOME[i]}
                        onClick={() => set({ dias: ativo ? e.dias.filter((d) => d !== i) : [...e.dias, i] })}
                        className={cn(
                          'grid h-10 w-10 place-items-center rounded-full border text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          ativo ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border text-foreground/80 hover:border-primary/40 hover:text-foreground'
                        )}
                      >
                        {letra}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2">
                  <Switch id="agenda-vigencia" checked={e.vigencia} onCheckedChange={(v) => set({ vigencia: v })} />
                  <Label htmlFor="agenda-vigencia" className="text-sm font-normal">
                    Só durante um período
                  </Label>
                </div>
                {proximas.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">Próximas datas:</span> {proximas.map(dataCurta).join(', ')}…
                  </p>
                )}
                {e.vigencia && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="agenda-vigencia-inicio" className="text-xs font-normal text-muted-foreground">
                        A partir de
                      </Label>
                      <DateInputBR id="agenda-vigencia-inicio" value={e.inicio} onChange={(ev) => set({ inicio: ev.target.value })} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="agenda-vigencia-fim" className="text-xs font-normal text-muted-foreground">
                        Até (opcional)
                      </Label>
                      <DateInputBR id="agenda-vigencia-fim" value={e.fim} min={e.inicio || undefined} onChange={(ev) => set({ fim: ev.target.value })} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {/* Texto para o cliente */}
          <div className="space-y-2.5">
            <Rotulo htmlFor="agenda-texto">{deSempre ? 'O que a IA informa neste dia' : 'Texto para o cliente'}</Rotulo>
            <Textarea
              id="agenda-texto"
              rows={2}
              maxLength={500}
              value={e.texto}
              onChange={(ev) => set({ texto: ev.target.value })}
              placeholder={exemploDoTexto(e.categoria)}
              className="resize-none"
            />
            <p className="text-xs text-muted-foreground">Escreva só o valor ou a atração, um assunto por regra. A IA repete exatamente assim.</p>
            {conflito && (
              <div
                role="status"
                className="flex gap-3 rounded-lg border border-l-4 border-amber-500/40 border-l-amber-500 bg-amber-50 px-3.5 py-3 text-amber-950 shadow-sm dark:bg-amber-500/10 dark:text-amber-100"
              >
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="min-w-0 space-y-1 text-sm">
                  <p className="font-semibold leading-snug">{conflito.titulo}</p>
                  <p className="leading-snug">{conflito.texto}</p>
                  <a
                    href={LINK_RESERVE_MAYA}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 pt-0.5 font-medium underline underline-offset-2 hover:no-underline"
                  >
                    Ajustar no Reserve Maya
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  </a>
                </div>
              </div>
            )}
            {outrosAlertas.map((a) => (
              <p key={a.tipo} role="status" className="flex gap-2 text-xs text-amber-800 dark:text-amber-300">
                <Info className="mt-px h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="font-medium">{a.titulo}.</span> {a.texto}
                </span>
              </p>
            ))}
            {texto && (
              <div className="flex gap-2.5 rounded-lg border border-primary/15 bg-primary/[0.04] px-3.5 py-3 text-sm">
                <MessageSquareQuote className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0 space-y-0.5">
                  <p className="break-words">
                    <span className="text-primary">A IA informa: </span>“{texto}”
                  </p>
                  <p className="text-xs text-muted-foreground">Completo e sem mudar nada. A frase de abertura é dela (ex.: “Na sexta, 27/11, …”).</p>
                </div>
              </div>
            )}
          </div>

          {/* Nota interna */}
          <div className="space-y-2.5">
            <Rotulo htmlFor="agenda-nota">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="h-3 w-3" />
                Nota interna <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
              </span>
            </Rotulo>
            <Textarea
              id="agenda-nota"
              rows={2}
              maxLength={500}
              value={e.nota}
              onChange={(ev) => set({ nota: ev.target.value })}
              placeholder="Algo que a IA precisa saber, mas não deve contar"
              className="resize-none"
            />
            <p className="text-xs text-muted-foreground">A IA lê esta nota, mas não conta ao cliente. Não escreva nada que seria grave o cliente ver.</p>
          </div>

          {modo === 'editar' && (
            <div className="flex items-center justify-between rounded-lg border px-4 py-3">
              <div>
                <p className="text-sm font-medium">Valendo</p>
                <p className="text-xs text-muted-foreground">Desligada, a IA deixa de informar, sem apagar.</p>
              </div>
              <Switch checked={e.ativa} onCheckedChange={(v) => set({ ativa: v })} aria-label="Regra valendo" />
            </div>
          )}

          {/* v1.104: choque de assunto, com a saída em um clique. */}
          {choque && (
            <div role="alert" className="space-y-3 rounded-lg border border-l-4 border-amber-500/40 border-l-amber-500 bg-amber-50 px-3.5 py-3 text-sm text-amber-950 dark:bg-amber-500/10 dark:text-amber-100">
              <p className="leading-snug">
                <span className="font-semibold">“{choque.textoCliente.length > 70 ? `${choque.textoCliente.slice(0, 69).trimEnd()}…` : choque.textoCliente}”</span> já
                vale em <span className="font-semibold">“{nomeDoAssuntoAtual}”</span> nesses dias ({choque.quando}). Cada assunto tem uma resposta por dia.
              </p>
              <div className="space-y-1.5">
                <p className="font-medium">É outro assunto? Salve num assunto próprio:</p>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={nomeAssunto ?? sugestaoDeAssunto}
                    onChange={(ev) => setNomeAssunto(ev.target.value)}
                    maxLength={40}
                    placeholder="Ex.: Happy Hour"
                    aria-label="Nome do assunto novo"
                    className="h-9 w-56 bg-background"
                  />
                  <Button
                    type="button"
                    size="sm"
                    className="h-9"
                    onClick={criarAssuntoESalvar}
                    disabled={criarCategoria.isPending || salvar.isPending || nomeDoAssuntoNovo.length < 2}
                  >
                    {criarCategoria.isPending || salvar.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
                    Criar assunto e salvar
                  </Button>
                </div>
              </div>
              {onEditarRegra && (
                <button
                  type="button"
                  onClick={() => onEditarRegra(choque)}
                  className="text-xs font-medium underline underline-offset-2 hover:no-underline"
                >
                  É o mesmo assunto? Editar a regra existente ›
                </button>
              )}
            </div>
          )}

          {erro && (
            <div role="alert" className="flex gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{erro}</p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 border-t px-6 py-4 sm:gap-0">
          <Button variant="ghost" onClick={onFechar} disabled={salvar.isPending}>
            Cancelar
          </Button>
          <Button onClick={enviar} disabled={salvar.isPending || (fechadoNoRM && programacaoNova) || !!choque}>
            {salvar.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {conflito
              ? modo === 'editar'
                ? 'Salvar mesmo assim'
                : 'Criar mesmo assim'
              : deSempre
                ? 'Salvar mudança'
                : modo === 'editar'
                  ? 'Salvar'
                  : 'Criar regra'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
