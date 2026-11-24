'use client';

import { useMemo, useState } from 'react';
import { CalendarDays, Copy, Lock, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import type { Categoria, RegraDaTela } from '@/hooks/useAgenda';
import { corDaCategoria } from './visual';

interface Props {
  regras: RegraDaTela[];
  categorias: Categoria[];
  podeEditar: boolean;
  /** Regra com a chave "ativa" sendo salva (fica travada). */
  salvandoId: string | null;
  onNova: () => void;
  onEditar: (r: RegraDaTela) => void;
  onDuplicar: (r: RegraDaTela) => void;
  onRemover: (r: RegraDaTela) => void;
  onAtiva: (r: RegraDaTela, ativa: boolean) => void;
}

const TODAS = '__todas__';
/** Ordem na lista: data específica, período, toda semana (a prioridade de cada dia). */
const ORDEM_TIPO = { data: 0, periodo: 1, semanal: 2 } as const;

export function ListaDeRegras({ regras, categorias, podeEditar, salvandoId, onNova, onEditar, onDuplicar, onRemover, onAtiva }: Props) {
  const [filtro, setFiltro] = useState<string>(TODAS);
  const [encerradas, setEncerradas] = useState(false);

  const comRegras = useMemo(() => categorias.filter((c) => regras.some((r) => r.categoria === c.chave)), [categorias, regras]);
  const visiveis = useMemo(() => {
    const ordem = new Map(categorias.map((c, i) => [c.chave, i]));
    return regras
      .filter((r) => (filtro === TODAS || r.categoria === filtro) && (encerradas || !r.vencida))
      .sort(
        (a, b) =>
          (ordem.get(a.categoria) ?? 99) - (ordem.get(b.categoria) ?? 99) ||
          ORDEM_TIPO[a.tipo] - ORDEM_TIPO[b.tipo] ||
          (a.inicio ?? '').localeCompare(b.inicio ?? '')
      );
  }, [regras, categorias, filtro, encerradas]);
  const qtdEncerradas = regras.filter((r) => r.vencida).length;

  if (regras.length === 0) {
    return (
      <EmptyState
        icon={CalendarDays}
        title="Nenhuma regra ainda"
        description="Cadastre o que muda conforme a data: valor de entrada, rodízio, atração ou DJ. A IA informa exatamente o que estiver aqui."
        actionLabel={podeEditar ? 'Nova regra' : undefined}
        onAction={podeEditar ? onNova : undefined}
        className="rounded-xl border border-dashed"
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label="Filtrar por categoria" className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
          {[{ chave: TODAS, nome: 'Todas' }, ...comRegras].map((c) => {
            const ativo = filtro === c.chave;
            return (
              <button
                key={c.chave}
                type="button"
                aria-pressed={ativo}
                onClick={() => setFiltro(c.chave)}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  ativo ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
                )}
              >
                {c.chave !== TODAS && <span className={cn('h-1.5 w-1.5 rounded-full', corDaCategoria(c.chave, categorias).ponto)} />}
                {c.nome}
              </button>
            );
          })}
        </div>
        {qtdEncerradas > 0 && (
          <div className="flex items-center gap-2">
            <Switch id="agenda-encerradas" checked={encerradas} onCheckedChange={setEncerradas} />
            <Label htmlFor="agenda-encerradas" className="text-sm font-normal text-muted-foreground">
              Mostrar encerradas ({qtdEncerradas})
            </Label>
          </div>
        )}
      </div>

      {visiveis.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">Nenhuma regra com esse filtro.</p>
      ) : (
        <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border/80 bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.08)] dark:shadow-none">
          {visiveis.map((r) => {
            const cor = corDaCategoria(r.categoria, categorias);
            const apagada = !r.ativa || r.vencida;
            return (
              <li key={r.id} className="flex items-stretch gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30 sm:gap-4">
                <span className={cn('w-1 shrink-0 rounded-full', cor.ponto, apagada && 'opacity-30')} aria-hidden />
                <div className={cn('min-w-0 flex-1 space-y-1', apagada && 'opacity-60')}>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className={cn('inline-flex items-center rounded-full px-2 py-px text-[11px] font-medium ring-1 ring-inset', cor.etiqueta)}>
                      {r.nomeCategoria}
                    </span>
                    <span>{r.quando}</span>
                    {r.vencida && <span className="rounded-full bg-muted px-2 py-px text-[11px] font-medium">Encerrada</span>}
                    {!r.ativa && !r.vencida && <span className="rounded-full bg-muted px-2 py-px text-[11px] font-medium">Desativada</span>}
                  </p>
                  <p className="truncate text-sm font-medium">{r.textoCliente}</p>
                  {r.notaInterna && (
                    <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                      <Lock className="h-3 w-3 shrink-0" />
                      <span className="truncate">{r.notaInterna}</span>
                    </p>
                  )}
                </div>
                {podeEditar && (
                  <div className="flex shrink-0 items-center gap-1">
                    {!r.vencida && (
                      <Switch
                        checked={r.ativa}
                        disabled={salvandoId === r.id}
                        onCheckedChange={(v) => onAtiva(r, v)}
                        aria-label={r.ativa ? 'Desativar regra' : 'Ativar regra'}
                      />
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" aria-label="Mais ações">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onClick={() => onEditar(r)}>
                          <Pencil className="mr-2 h-4 w-4" />
                          Editar
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onDuplicar(r)}>
                          <Copy className="mr-2 h-4 w-4" />
                          Duplicar
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => onRemover(r)}>
                          <Trash2 className="mr-2 h-4 w-4" />
                          Remover
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {podeEditar && (
        <Button variant="outline" onClick={onNova} className="w-full sm:w-auto">
          <Plus className="mr-2 h-4 w-4" />
          Nova regra
        </Button>
      )}
    </div>
  );
}
