'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, Loader2, Lock, MessageSquareQuote, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAlterarAgenda, useAlterarCategoria, type Categoria, type OperacaoAgenda, type RegraDaTela, type TipoRegra } from '@/hooks/useAgenda';
import { avisosDaRegra } from '@/lib/agenda/regras';
import { corDaCategoria, DIAS_LETRA, DIAS_NOME, exemploDoTexto } from './visual';

export type ModoDoFormulario = 'criar' | 'editar' | 'duplicar';

interface Props {
  aberto: boolean;
  modo: ModoDoFormulario;
  /** Regra de origem (editar ou duplicar). */
  regra: RegraDaTela | null;
  /** Criar já num dia (clique no calendário). */
  dataInicial: string | null;
  categorias: Categoria[];
  hoje: string;
  onFechar: () => void;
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

function estadoInicial(regra: RegraDaTela | null, dataInicial: string | null): Estado {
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
function problema(e: Estado, hoje: string, criando: boolean): string | null {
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

/** Rótulo pequeno de cada bloco do formulário. */
function Rotulo({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </Label>
  );
}

export function FormularioDeRegra({ aberto, modo, regra, dataInicial, categorias, hoje, onFechar }: Props) {
  const [e, setE] = useState<Estado>(() => estadoInicial(regra, dataInicial));
  const [erro, setErro] = useState<string | null>(null);
  const [novaCategoria, setNovaCategoria] = useState<string | null>(null);
  const salvar = useAlterarAgenda();
  const criarCategoria = useAlterarCategoria();

  // Cada abertura começa do zero (ou da regra escolhida).
  useEffect(() => {
    if (!aberto) return;
    setE(estadoInicial(regra, dataInicial));
    setErro(null);
    setNovaCategoria(null);
  }, [aberto, regra, dataInicial]);

  const set = (patch: Partial<Estado>) => {
    setE((atual) => ({ ...atual, ...patch }));
    setErro(null);
  };
  const criando = modo !== 'editar';
  const bloqueio = problema(e, hoje, criando);
  const original = useMemo(() => JSON.stringify(estadoInicial(regra, dataInicial)), [regra, dataInicial]);
  const semMudanca = modo === 'editar' && JSON.stringify(e) === original;
  const texto = e.texto.trim();
  // Mesmos avisos do MCP (horário, fechado, vaga, reserva...): aparecem enquanto digita e não impedem salvar.
  const avisos = useMemo(
    () =>
      texto
        ? avisosDaRegra({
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

  const enviar = () => {
    if (bloqueio) return setErro(bloqueio);
    if (semMudanca) return onFechar();
    salvar.mutate(operacao(e, modo, regra), {
      onSuccess: () => {
        toast.success(modo === 'editar' ? 'Regra atualizada' : 'Regra criada');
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
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível criar a categoria.'),
      }
    );
  };

  const titulo = modo === 'editar' ? 'Editar regra' : modo === 'duplicar' ? 'Duplicar regra' : 'Nova regra';

  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && onFechar()}>
      <DialogContent className="max-h-[92vh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <DialogHeader className="space-y-1 border-b px-6 py-5 text-left">
          <DialogTitle className="text-xl">{titulo}</DialogTitle>
          <DialogDescription>
            {modo === 'duplicar' ? 'Ajuste o dia ou a categoria da cópia.' : 'O que a IA informa aos clientes, e em quais datas.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 px-6 py-5">
          {/* Categoria */}
          <div className="space-y-2.5">
            <Rotulo>Categoria</Rotulo>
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
                  Nova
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
                    aria-label="Nome da nova categoria"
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
          </div>

          {/* Quando vale */}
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
              <Input type="date" aria-label="Dia" value={e.data} min={criando ? hoje : undefined} onChange={(ev) => set({ data: ev.target.value })} />
            )}

            {e.tipo === 'periodo' && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <span className="text-xs text-muted-foreground">De</span>
                  <Input type="date" aria-label="Início do período" value={e.inicio} onChange={(ev) => set({ inicio: ev.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <span className="text-xs text-muted-foreground">Até</span>
                  <Input type="date" aria-label="Fim do período" value={e.fim} min={e.inicio || undefined} onChange={(ev) => set({ fim: ev.target.value })} />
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
                {e.vigencia && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <span className="text-xs text-muted-foreground">A partir de</span>
                      <Input type="date" aria-label="Início da vigência" value={e.inicio} onChange={(ev) => set({ inicio: ev.target.value })} />
                    </div>
                    <div className="space-y-1.5">
                      <span className="text-xs text-muted-foreground">Até (opcional)</span>
                      <Input type="date" aria-label="Fim da vigência" value={e.fim} min={e.inicio || undefined} onChange={(ev) => set({ fim: ev.target.value })} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Texto para o cliente */}
          <div className="space-y-2.5">
            <Rotulo htmlFor="agenda-texto">Texto para o cliente</Rotulo>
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
            {avisos.length > 0 && (
              <div role="status" className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-50 px-3.5 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                {avisos.map((a) => (
                  <p key={a} className="flex gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{a.charAt(0).toUpperCase() + a.slice(1)}</span>
                  </p>
                ))}
                <p className="pl-6 text-xs opacity-80">Se estiver certo assim, pode salvar.</p>
              </div>
            )}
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
          <Button onClick={enviar} disabled={salvar.isPending}>
            {salvar.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {modo === 'editar' ? 'Salvar' : 'Criar regra'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
