'use client';

import { CalendarDays, Lock, MessageSquareQuote, Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { Categoria, DiaDaAgenda, RegraDaTela } from '@/hooks/useAgenda';
import { corDaCategoria } from './visual';

interface Props {
  dia: DiaDaAgenda | null;
  regras: RegraDaTela[];
  categorias: Categoria[];
  podeEditar: boolean;
  onFechar: () => void;
  onEditar: (regra: RegraDaTela) => void;
  onAdicionar: (data: string) => void;
}

const TIPO: Record<string, string> = { data: 'Data específica', periodo: 'Período', semanal: 'Toda semana' };

/** O que vale num dia e de onde veio cada informação. */
export function PainelDoDia({ dia, regras, categorias, podeEditar, onFechar, onEditar, onAdicionar }: Props) {
  const titulo = dia ? dia.rotulo.charAt(0).toUpperCase() + dia.rotulo.slice(1) : '';
  const temNota = !!dia?.itens.some((i) => i.notaInterna);

  return (
    <Sheet open={!!dia} onOpenChange={(v) => !v && onFechar()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 border-b px-6 py-5 text-left">
          <SheetTitle className="text-xl">{titulo}</SheetTitle>
          <SheetDescription>O que a IA informa aos clientes neste dia.</SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-5">
          {dia && dia.itens.length === 0 && (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-muted/20 px-4 py-10 text-center">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-muted text-muted-foreground">
                <CalendarDays className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium">Nada cadastrado para este dia</p>
              <p className="text-xs text-muted-foreground">Sem programação, a IA informa só os dados de sempre da casa.</p>
            </div>
          )}

          {dia?.itens.map((item) => {
            const regra = regras.find((r) => r.id === item.regraId);
            const cor = corDaCategoria(item.categoria, categorias);
            return (
              <div key={item.categoria} className={cn('space-y-3 rounded-xl border border-l-[3px] p-4 shadow-sm', cor.cartao)}>
                <div className="flex items-start justify-between gap-3">
                  <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', cor.etiqueta)}>
                    <span className={cn('h-1.5 w-1.5 rounded-full', cor.ponto)} />
                    {item.nomeCategoria}
                  </span>
                  {podeEditar && regra && (
                    <Button variant="ghost" size="sm" className="-mr-2 -mt-1 h-8 text-muted-foreground" onClick={() => onEditar(regra)}>
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Editar
                    </Button>
                  )}
                </div>
                <p className="text-[15px] font-medium leading-snug">{item.texto}</p>
                {item.notaInterna && (
                  <p className="flex gap-2 text-xs text-muted-foreground">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{item.notaInterna}</span>
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Vem de: <span className="text-foreground/80">{regra?.quando ?? TIPO[item.tipo]}</span>
                  <span className="mx-1.5 text-border">•</span>
                  {TIPO[item.tipo]}
                </p>
              </div>
            );
          })}

          {dia && dia.itens.length > 0 && (
            <div className="rounded-xl border border-primary/15 bg-primary/[0.04] p-4">
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-primary">
                <MessageSquareQuote className="h-3.5 w-3.5" />
                Como a IA informa
              </p>
              <p className="text-sm leading-relaxed">
                Abre com uma frase dela, ligada ao que o cliente perguntou, e passa cada texto acima completo, sem mudar nada.
                {temNota && ' A nota interna ela lê, mas não conta.'}
              </p>
            </div>
          )}
        </div>

        {podeEditar && dia && (
          <div className="border-t px-6 py-4">
            <Button className="w-full" variant="outline" onClick={() => onAdicionar(dia.data)}>
              <Plus className="mr-2 h-4 w-4" />
              Adicionar para este dia
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
