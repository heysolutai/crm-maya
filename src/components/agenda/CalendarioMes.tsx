'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { Categoria, DiaDaAgenda } from '@/hooks/useAgenda';
import { corDaCategoria, DIAS_CURTOS, nomeDoMes, somarMeses } from './visual';

interface Props {
  mes: string;
  mesAtual: string;
  hoje: string;
  dias: DiaDaAgenda[] | null;
  categorias: Categoria[];
  onMes: (mes: string) => void;
  onDia: (dia: DiaDaAgenda) => void;
}

/** Itens que cabem na célula antes do "+N". */
const MAX_NA_CELULA = 3;
/** Até onde dá para navegar (meses à frente). */
const MESES_A_FRENTE = 18;

/**
 * Calendário do mês: cada dia mostra o que a IA informa naquele dia, já
 * resolvido (a regra que vale). Dias passados ficam apagados e sem conteúdo.
 */
export function CalendarioMes({ mes, mesAtual, hoje, dias, categorias, onMes, onDia }: Props) {
  const primeiroDiaDaSemana = new Date(`${mes}-01T12:00:00Z`).getUTCDay();
  const podeVoltar = mes > mesAtual;
  const podeAvancar = mes < somarMeses(mesAtual, MESES_A_FRENTE);
  const usadas = new Set((dias ?? []).flatMap((d) => d.itens.map((i) => i.categoria)));
  const legenda = categorias.filter((c) => usadas.has(c.chave));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">{nomeDoMes(mes)}</h2>
        <div className="flex items-center gap-1">
          {mes !== mesAtual && (
            <Button variant="ghost" size="sm" onClick={() => onMes(mesAtual)}>
              Hoje
            </Button>
          )}
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onMes(somarMeses(mes, -1))} disabled={!podeVoltar} aria-label="Mês anterior">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onMes(somarMeses(mes, 1))} disabled={!podeAvancar} aria-label="Próximo mês">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-border shadow-sm">
        <div className="grid grid-cols-7 gap-px">
          {DIAS_CURTOS.map((d) => (
            <div key={d} className="bg-muted/50 px-2 py-2 text-center text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {d}
            </div>
          ))}

          {Array.from({ length: primeiroDiaDaSemana }, (_, i) => (
            <div key={`vazio-${i}`} className="bg-muted/20" aria-hidden />
          ))}

          {dias === null
            ? Array.from({ length: 30 }, (_, i) => (
                <div key={`carregando-${i}`} className="min-h-[64px] bg-card p-2 sm:min-h-[108px]">
                  <Skeleton className="h-4 w-5" />
                </div>
              ))
            : dias.map((dia) => {
                const passado = dia.data < hoje;
                const ehHoje = dia.data === hoje;
                const numero = Number(dia.data.slice(8));
                const extras = dia.itens.length - MAX_NA_CELULA;
                return (
                  <button
                    key={dia.data}
                    type="button"
                    disabled={passado}
                    onClick={() => onDia(dia)}
                    aria-label={`${dia.rotulo}${dia.itens.length ? `: ${dia.itens.map((i) => i.texto).join(', ')}` : ', sem programação'}`}
                    className={cn(
                      'group flex min-h-[64px] flex-col gap-1.5 bg-card p-1.5 text-left transition-colors sm:min-h-[108px] sm:p-2',
                      'focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      passado ? 'cursor-default bg-muted/30' : 'hover:bg-muted/40'
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-6 w-6 place-items-center rounded-full text-xs font-medium tabular-nums',
                        ehHoje && 'bg-primary text-primary-foreground',
                        passado && 'text-muted-foreground/50'
                      )}
                    >
                      {numero}
                    </span>

                    {!passado && dia.itens.length > 0 && (
                      <>
                        {/* Celular: só as bolinhas das categorias. */}
                        <span className="flex flex-wrap gap-1 sm:hidden">
                          {dia.itens.map((i) => (
                            <span key={i.categoria} className={cn('h-1.5 w-1.5 rounded-full', corDaCategoria(i.categoria, categorias).ponto)} />
                          ))}
                        </span>
                        {/* Tela maior: o texto de cada categoria. */}
                        <span className="hidden min-w-0 flex-col gap-1 sm:flex">
                          {dia.itens.slice(0, MAX_NA_CELULA).map((i) => (
                            <span key={i.categoria} className="flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-foreground/80">
                              <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', corDaCategoria(i.categoria, categorias).ponto)} />
                              <span className="truncate">{i.texto}</span>
                            </span>
                          ))}
                          {extras > 0 && <span className="pl-3 text-[11px] text-muted-foreground">+{extras}</span>}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}

          {/* Completa a última semana (sem buraco no fim da grade). */}
          {dias !== null &&
            Array.from({ length: (7 - ((primeiroDiaDaSemana + dias.length) % 7)) % 7 }, (_, i) => (
              <div key={`fim-${i}`} className="bg-muted/20" aria-hidden />
            ))}
        </div>
      </div>

      {legenda.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {legenda.map((c) => (
            <span key={c.chave} className="inline-flex items-center gap-1.5">
              <span className={cn('h-2 w-2 rounded-full', corDaCategoria(c.chave, categorias).ponto)} />
              {c.nome}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
