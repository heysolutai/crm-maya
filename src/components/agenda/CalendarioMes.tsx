'use client';

import { Asterisk, ChevronLeft, ChevronRight, Lock, Plus, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { CalendarioNaTela, Categoria, DiaDoCalendario } from '@/hooks/useAgenda';
import { corDaCategoria, DIAS_CURTOS, nomeDoMes, somarMeses } from './visual';

interface Props {
  mes: string;
  mesAtual: string;
  hoje: string;
  dias: DiaDoCalendario[] | null;
  categorias: Categoria[];
  onMes: (mes: string) => void;
  onDia: (dia: DiaDoCalendario) => void;
  /** v1.99: calendário oficial do Reserve Maya (dias fechados). */
  reserveMaya?: CalendarioNaTela;
}

/** Itens que cabem na célula antes do "+N". */
const MAX_NA_CELULA = 3;
/** Até onde dá para navegar (meses à frente). */
const MESES_A_FRENTE = 18;

/**
 * Calendário do mês: cada dia mostra o que a IA informa naquele dia, já
 * resolvido (a regra que vale). Dias passados ficam apagados e sem conteúdo.
 * Dia com mudança "só neste dia" ganha a marca ✱ (v1.98).
 */
export function CalendarioMes({ mes, mesAtual, hoje, dias, categorias, onMes, onDia, reserveMaya }: Props) {
  const primeiroDiaDaSemana = new Date(`${mes}-01T12:00:00Z`).getUTCDay();
  const podeVoltar = mes > mesAtual;
  const podeAvancar = mes < somarMeses(mesAtual, MESES_A_FRENTE);
  const usadas = new Set((dias ?? []).flatMap((d) => d.itens.map((i) => i.categoria)));
  const legenda = categorias.filter((c) => usadas.has(c.chave));
  const comProgramacao = (dias ?? []).filter((d) => d.data >= hoje && d.itens.length > 0).length;
  const temMudanca = (dias ?? []).some((d) => d.data >= hoje && d.excecoes.length > 0);
  const fechadoNoRM = (data: string) => reserveMaya?.dias[data]?.aberto === false;
  const temFechado = (dias ?? []).some((d) => d.data >= hoje && fechadoNoRM(d.data));
  // v1.102: eventos especiais do Reserve Maya nos dias abertos.
  const eventosNoRM = (data: string) => (reserveMaya?.dias[data]?.aberto ? reserveMaya.dias[data].eventos ?? [] : []);
  const temEvento = (dias ?? []).some((d) => d.data >= hoje && eventosNoRM(d.data).length > 0);

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">{nomeDoMes(mes)}</h2>
          {dias !== null && (
            <p className="text-xs text-muted-foreground">
              {comProgramacao === 0
                ? 'Nenhum dia com programação'
                : `${comProgramacao} ${comProgramacao === 1 ? 'dia' : 'dias'} com programação`}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {mes !== mesAtual && (
            <Button variant="ghost" size="sm" className="h-8" onClick={() => onMes(mesAtual)}>
              Hoje
            </Button>
          )}
          <div className="flex items-center rounded-lg border bg-card shadow-sm">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-r-none"
              onClick={() => onMes(somarMeses(mes, -1))}
              disabled={!podeVoltar}
              aria-label="Mês anterior"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="h-4 w-px bg-border" aria-hidden />
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-l-none"
              onClick={() => onMes(somarMeses(mes, 1))}
              disabled={!podeAvancar}
              aria-label="Próximo mês"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border/80 bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.08)] dark:shadow-none">
        <div className="grid grid-cols-7 border-b border-border/80 bg-muted/50">
          {DIAS_CURTOS.map((d) => (
            <div key={d} className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-px bg-border/70">
          {Array.from({ length: primeiroDiaDaSemana }, (_, i) => (
            <div key={`vazio-${i}`} className="bg-card bg-gradient-to-b from-muted/30 to-muted/30" aria-hidden />
          ))}

          {dias === null
            ? Array.from({ length: 30 }, (_, i) => (
                <div key={`carregando-${i}`} className="min-h-[64px] bg-card p-2 sm:min-h-[112px]">
                  <Skeleton className="h-5 w-5 rounded-full" />
                </div>
              ))
            : dias.map((dia) => {
                const passado = dia.data < hoje;
                const ehHoje = dia.data === hoje;
                const numero = Number(dia.data.slice(8));
                const extras = dia.itens.length - MAX_NA_CELULA;
                const mudou = !passado && dia.excecoes.length > 0;
                const fechado = !passado && fechadoNoRM(dia.data);
                const motivo = reserveMaya?.dias[dia.data]?.motivo ?? null;
                const eventos = passado ? [] : eventosNoRM(dia.data);
                return (
                  <button
                    key={dia.data}
                    type="button"
                    disabled={passado}
                    onClick={() => onDia(dia)}
                    aria-label={`${dia.rotulo}${dia.itens.length ? `: ${dia.itens.map((i) => i.texto).join(', ')}` : ', sem programação'}${mudou ? ' (com mudança só neste dia)' : ''}${fechado ? ' (fechado no Reserve Maya)' : ''}${eventos.length ? ` (evento no Reserve Maya: ${eventos.map((e) => e.nome).join(', ')})` : ''}`}
                    className={cn(
                      'group relative flex min-h-[64px] flex-col gap-1.5 p-1.5 text-left transition-colors sm:min-h-[112px] sm:p-2',
                      'focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                      // Fundo opaco (bg-card) com o tom por cima em degradê: transparente direto, somaria com a cor das linhas da grade.
                      'bg-card bg-gradient-to-b',
                      passado
                        ? 'cursor-default from-muted/50 to-muted/50'
                        : ehHoje
                          ? 'from-primary/[0.09] to-primary/[0.02] hover:from-primary/[0.13] hover:to-primary/[0.04]'
                          : 'from-transparent to-transparent hover:from-primary/[0.06] hover:to-primary/[0.02]'
                    )}
                  >
                    <span className="flex items-center justify-between">
                      <span
                        className={cn(
                          'grid h-6 w-6 place-items-center rounded-full text-xs font-medium tabular-nums transition-colors',
                          ehHoje && 'bg-primary font-semibold text-primary-foreground shadow-sm',
                          !ehHoje && !passado && 'text-foreground/80 group-hover:text-foreground',
                          passado && 'text-muted-foreground/45'
                        )}
                      >
                        {numero}
                      </span>
                      {mudou && (
                        <span title="Mudança só neste dia" className="grid h-5 w-5 place-items-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                          <Asterisk className="h-3.5 w-3.5" aria-hidden />
                        </span>
                      )}
                      {!passado && !mudou && (
                        <Plus
                          className="hidden h-3.5 w-3.5 text-muted-foreground/70 opacity-0 transition-opacity group-hover:opacity-100 sm:block"
                          aria-hidden
                        />
                      )}
                    </span>

                    {fechado && (
                      <span
                        title={motivo ? `Fechado no Reserve Maya: ${motivo}` : 'Fechado no Reserve Maya'}
                        className="inline-flex w-fit max-w-full items-center gap-1 truncate rounded-[5px] bg-muted px-1.5 py-[3px] text-[11px] font-medium leading-tight text-muted-foreground"
                      >
                        <Lock className="h-3 w-3 shrink-0" aria-hidden />
                        <span className="hidden truncate sm:inline">{motivo || 'Fechado'}</span>
                      </span>
                    )}
                    {eventos.length > 0 && (
                      <span
                        title={`Evento no Reserve Maya: ${eventos.map((e) => `${e.nome}${e.inicio ? ` (${e.inicio})` : ''}`).join(', ')}`}
                        className="inline-flex w-fit max-w-full items-center gap-1 truncate rounded-[5px] bg-sky-100 px-1.5 py-[3px] text-[11px] font-medium leading-tight text-sky-900 dark:bg-sky-500/15 dark:text-sky-200"
                      >
                        <Star className="h-3 w-3 shrink-0" aria-hidden />
                        <span className="hidden truncate sm:inline">
                          {eventos[0].nome}
                          {eventos.length > 1 ? ` +${eventos.length - 1}` : ''}
                        </span>
                      </span>
                    )}
                    {!passado && dia.itens.length > 0 && (
                      <span className={cn('contents', fechado && '[&>*]:opacity-40')}>
                        {/* Celular: só as bolinhas das categorias. */}
                        <span className="flex flex-wrap gap-1 px-0.5 sm:hidden">
                          {dia.itens.map((i) => (
                            <span key={i.categoria} className={cn('h-1.5 w-1.5 rounded-full', corDaCategoria(i.categoria, categorias).ponto)} />
                          ))}
                        </span>
                        {/* Tela maior: um bloco suave por categoria. */}
                        <span className="hidden min-w-0 flex-col gap-1 sm:flex">
                          {dia.itens.slice(0, MAX_NA_CELULA).map((i) => (
                            <span
                              key={i.categoria}
                              className={cn(
                                'truncate rounded-[5px] border-l-2 px-1.5 py-[3px] text-[11px] font-medium leading-tight',
                                corDaCategoria(i.categoria, categorias).bloco
                              )}
                            >
                              {i.texto}
                            </span>
                          ))}
                          {extras > 0 && <span className="px-1 text-[11px] font-medium text-muted-foreground">+{extras} mais</span>}
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}

          {/* Completa a última semana (sem buraco no fim da grade). */}
          {dias !== null &&
            Array.from({ length: (7 - ((primeiroDiaDaSemana + dias.length) % 7)) % 7 }, (_, i) => (
              <div key={`fim-${i}`} className="bg-card bg-gradient-to-b from-muted/30 to-muted/30" aria-hidden />
            ))}
        </div>
      </div>

      {(legenda.length > 0 || temMudanca || temFechado || temEvento) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {legenda.map((c) => (
            <span
              key={c.chave}
              className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset', corDaCategoria(c.chave, categorias).etiqueta)}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', corDaCategoria(c.chave, categorias).ponto)} />
              {c.nome}
            </span>
          ))}
          {temEvento && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-medium text-sky-900 ring-1 ring-inset ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-200">
              <Star className="h-3 w-3" aria-hidden />
              Evento no Reserve Maya
            </span>
          )}
          {temFechado && (
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-inset ring-border">
              <Lock className="h-3 w-3" aria-hidden />
              Fechado no Reserve Maya
            </span>
          )}
          {temMudanca && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-inset ring-amber-500/20 dark:bg-amber-500/15 dark:text-amber-200">
              <Asterisk className="h-3 w-3" aria-hidden />
              Mudança só neste dia
            </span>
          )}
        </div>
      )}
    </div>
  );
}
