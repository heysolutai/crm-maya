'use client';

import type { ReactNode } from 'react';
import { CalendarDays, CalendarX2, ChevronRight, Clock, ExternalLink, Loader2, Lock, MessageSquareQuote, PenLine, Pencil, Plus, Star, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { Categoria, DiaDaAgenda, DiaDoCalendario, DiaReserveMayaNaTela, ExcecaoDoDia, RegraDaTela } from '@/hooks/useAgenda';
import { LINK_RESERVE_MAYA } from '@/lib/agenda/regras';
import { corDaCategoria } from './visual';

interface Props {
  dia: DiaDoCalendario | null;
  regras: RegraDaTela[];
  categorias: Categoria[];
  podeEditar: boolean;
  /** Id da regra com uma ação rápida em andamento (fica travada, com o giro). */
  ocupado: string | null;
  onFechar: () => void;
  /** Editar a regra inteira (a de sempre muda em todas as datas). */
  onEditar: (regra: RegraDaTela) => void;
  /** Abre o formulário "Mudar só neste dia" já preenchido. */
  onMudarDia: (deSempre: RegraDaTela, data: string) => void;
  /** A regra de sempre não vale nesta data. */
  onNaoVale: (deSempre: RegraDaTela, data: string) => void;
  /** Apaga a mudança deste dia: a regra de sempre volta a valer. */
  onVoltarAoNormal: (mudanca: RegraDaTela) => void;
  onAdicionar: (data: string) => void;
  /** v1.99: o dia no calendário oficial do Reserve Maya (null = sem informação). */
  reserveMaya?: DiaReserveMayaNaTela | null;
}

/** "terça-feira, 15/12" -> "15/12" */
const diaMes = (dia: DiaDaAgenda) => dia.rotulo.split(', ')[1] ?? dia.rotulo;

type FaixaRM = DiaReserveMayaNaTela['faixas'][number];
type EventoRM = DiaReserveMayaNaTela['eventos'][number];

const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Pagamento antecipado, com o valor quando houver. */
const pagamento = (exige: boolean, valor: number | null) =>
  exige ? (valor !== null ? `pagamento antecipado de ${reais(valor)} por pessoa` : 'pagamento antecipado') : null;

/** "aceita reserva · até 16 pessoas · pagamento antecipado de R$ 50,00 por pessoa" */
function regrasDaFaixa(f: FaixaRM): string {
  return [f.aceitaReservas ? 'aceita reserva' : 'sem reserva', f.maxGrupo ? `até ${f.maxGrupo} pessoas` : null, pagamento(f.exigePagamento, f.valorPorPessoa)]
    .filter(Boolean)
    .join(' · ');
}

/** "esgotado · até 15 pessoas · não aceita as reservas normais" */
function regrasDoEvento(ev: EventoRM): string {
  return [
    ev.esgotado ? 'esgotado' : null,
    ev.maxGrupo ? `até ${ev.maxGrupo} pessoas` : null,
    pagamento(ev.exigePagamento, ev.valorPorPessoa),
    ev.aceitaReservasNormais ? null : 'não aceita as reservas normais',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** " · 20:00" ou " · 20:00 às 23:00" */
const horaDoEvento = (ev: EventoRM) => (ev.inicio ? (ev.fim && ev.fim !== ev.inicio ? ` · ${ev.inicio} às ${ev.fim}` : ` · ${ev.inicio}`) : '');

/** Etiqueta da categoria (a mesma cor do calendário). */
function Etiqueta({ categoria, nome, categorias, apagada }: { categoria: string; nome: string; categorias: Categoria[]; apagada?: boolean }) {
  const cor = corDaCategoria(categoria, categorias);
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', cor.etiqueta, apagada && 'opacity-60')}>
      <span className={cn('h-1.5 w-1.5 rounded-full', cor.ponto)} />
      {nome}
    </span>
  );
}

function Selo({ children, tom }: { children: ReactNode; tom: 'mudanca' | 'nao_vale' }) {
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-[11px] font-medium',
        tom === 'mudanca' ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200' : 'bg-muted text-muted-foreground'
      )}
    >
      {children}
    </span>
  );
}

/**
 * O que vale num dia e de onde veio cada informação. Cada item traz as ações
 * daquele dia (v1.98): a regra de sempre pode mudar ou deixar de valer só aqui,
 * sem mexer nas outras datas; a mudança volta ao normal num clique.
 */
export function PainelDoDia({ dia, regras, categorias, podeEditar, ocupado, onFechar, onEditar, onMudarDia, onNaoVale, onVoltarAoNormal, onAdicionar, reserveMaya }: Props) {
  const titulo = dia ? dia.rotulo.charAt(0).toUpperCase() + dia.rotulo.slice(1) : '';
  // v1.101: dia fechado no Reserve Maya fica só para consulta (nada para adicionar ou mudar aqui).
  const fechadoRM = !!reserveMaya && !reserveMaya.aberto;
  const podeMexer = podeEditar && !fechadoRM;
  // v1.103: dia aberto com evento do Reserve Maya. Se o evento não permite
  // reservas normais e nenhuma faixa aceita reserva, o painel resume numa linha.
  const eventosRM = reserveMaya?.aberto ? reserveMaya.eventos ?? [] : [];
  const soOEvento =
    eventosRM.some((ev) => !ev.aceitaReservasNormais) && !!reserveMaya?.faixas.length && reserveMaya.faixas.every((f) => !f.aceitaReservas);
  const temNota = !!dia?.itens.some((i) => i.notaInterna);
  const regra = (id: string) => regras.find((r) => r.id === id);
  const nomeDe = (chave: string) => categorias.find((c) => c.chave === chave)?.nome ?? chave;
  const ordem = new Map(categorias.map((c, i) => [c.chave, i]));

  // Itens que valem + categorias caladas ("Não vale neste dia"), na ordem das categorias.
  type Entrada = { tipo: 'item'; item: DiaDaAgenda['itens'][number] } | { tipo: 'nao_vale'; excecao: ExcecaoDoDia };
  const entradas: Entrada[] = dia
    ? [
        ...dia.itens.map((item): Entrada => ({ tipo: 'item', item })),
        ...dia.excecoes.filter((e) => e.naoVale).map((excecao): Entrada => ({ tipo: 'nao_vale', excecao })),
      ].sort(
        (a, b) =>
          (ordem.get(a.tipo === 'item' ? a.item.categoria : a.excecao.categoria) ?? 999) -
          (ordem.get(b.tipo === 'item' ? b.item.categoria : b.excecao.categoria) ?? 999)
      )
    : [];

  const girando = (id: string | undefined) => !!id && ocupado === id;

  return (
    <Sheet open={!!dia} onOpenChange={(v) => !v && onFechar()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 border-b px-6 py-5 text-left">
          <SheetTitle className="text-xl">{titulo}</SheetTitle>
          <SheetDescription>O que a IA informa aos clientes neste dia.</SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-5">
          {/* v1.99: o funcionamento oficial do dia, lido do Reserve Maya. */}
          {dia && reserveMaya && !reserveMaya.aberto && (
            <div role="status" className="flex gap-2.5 rounded-xl border bg-muted/40 px-4 py-3 text-sm">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 space-y-1">
                <p className="font-medium">
                  Fechado no Reserve Maya{reserveMaya.motivo ? ` · ${reserveMaya.motivo}` : ''}
                </p>
                <p className="text-xs text-muted-foreground">
                  A IA diz que a casa estará fechada e não informa a programação deste dia.
                </p>
                <a
                  href={LINK_RESERVE_MAYA}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium underline underline-offset-2 hover:no-underline"
                >
                  Para abrir este dia, altere no Reserve Maya
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              </div>
            </div>
          )}
          {/* v1.102: o dia aberto no Reserve Maya, com os eventos especiais e as regras de cada faixa. */}
          {dia && reserveMaya?.aberto && (reserveMaya.horarioPortas || reserveMaya.faixas.length > 0 || (reserveMaya.eventos ?? []).length > 0) && (
            <div className="space-y-2.5 rounded-xl border px-4 py-3 text-sm">
              <p className="flex items-center gap-2 font-medium">
                <Clock className="h-4 w-4 text-muted-foreground" />
                No Reserve Maya{reserveMaya.horarioPortas ? ` · portas ${reserveMaya.horarioPortas}` : ''}
              </p>
              {(reserveMaya.eventos ?? []).map((ev) => (
                <div key={`${ev.nome}-${ev.inicio ?? ''}`} className="ml-6 space-y-0.5 rounded-lg bg-sky-50 px-3 py-2 dark:bg-sky-500/10">
                  <p className="flex items-center gap-1.5 font-medium">
                    <Star className="h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-300" />
                    {ev.nome}
                    {horaDoEvento(ev)}
                  </p>
                  {regrasDoEvento(ev) && <p className="text-xs text-muted-foreground">{regrasDoEvento(ev)}</p>}
                  {ev.mensagem && <p className="text-xs">{ev.mensagem}</p>}
                </div>
              ))}
              {soOEvento ? (
                <p className="pl-6 text-xs font-medium text-foreground/80">Sem reservas normais neste dia: dia exclusivo para o evento.</p>
              ) : (
                reserveMaya.faixas.map((f) => (
                  <div key={`${f.inicio}-${f.fim}`} className="space-y-0.5 pl-6 text-xs text-muted-foreground">
                    <p>
                      <span className="font-medium text-foreground/80">
                        Faixa de horário {f.inicio} às {f.fim}
                      </span>{' '}
                      · {regrasDaFaixa(f)}
                    </p>
                    {f.observacoes && <p>{f.observacoes}</p>}
                  </div>
                ))
              )}
              <p className="pl-6 text-[11px] text-muted-foreground">
                Valor, vagas e reserva são do Reserve Maya. Aqui você completa com a programação do dia (atração, promoção).
              </p>
            </div>
          )}
          {dia && entradas.length === 0 && !fechadoRM && (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-muted/20 px-4 py-10 text-center">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-muted text-muted-foreground">
                <CalendarDays className="h-5 w-5" />
              </span>
              {eventosRM.length > 0 ? (
                <>
                  <p className="text-sm font-medium">Nada da Agenda neste dia</p>
                  <p className="text-xs text-muted-foreground">
                    A IA já informa o evento do Reserve Maya ({eventosRM.map((ev) => ev.nome).join(', ')}). Aqui você só completa, se quiser, com a
                    atração ou a promoção do dia.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium">Nada cadastrado para este dia</p>
                  <p className="text-xs text-muted-foreground">Sem programação, a IA informa só os dados de sempre da casa.</p>
                </>
              )}
            </div>
          )}

          {dia &&
            entradas.map((entrada) => {
              // ── A regra de sempre não vale neste dia ──
              if (entrada.tipo === 'nao_vale') {
                const { excecao } = entrada;
                const mudanca = regra(excecao.regraId);
                return (
                  <div key={`nv-${excecao.categoria}`} className="space-y-3 rounded-xl border border-dashed bg-muted/20 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Etiqueta categoria={excecao.categoria} nome={nomeDe(excecao.categoria)} categorias={categorias} apagada />
                      <Selo tom="nao_vale">Não vale neste dia</Selo>
                    </div>
                    {excecao.substitui ? (
                      <>
                        <p className="text-[15px] font-medium leading-snug text-muted-foreground line-through decoration-muted-foreground/50">
                          {excecao.substitui.texto}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          A regra de sempre ({excecao.substitui.quando}) não vale em {diaMes(dia)}. A IA não informa nada desta categoria hoje.
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground">A regra de sempre desta categoria não existe mais. Pode voltar ao normal.</p>
                    )}
                    {podeMexer && mudanca && (
                      <Button variant="outline" size="sm" className="h-8" disabled={girando(mudanca.id)} onClick={() => onVoltarAoNormal(mudanca)}>
                        {girando(mudanca.id) ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1.5 h-3.5 w-3.5" />}
                        Voltar ao normal
                      </Button>
                    )}
                  </div>
                );
              }

              const { item } = entrada;
              const origem = regra(item.regraId);
              const cor = corDaCategoria(item.categoria, categorias);
              const mudancaDoDia = item.tipo === 'data' ? dia.excecoes.find((e) => e.regraId === item.regraId && !e.naoVale) : undefined;
              const deSempre = item.tipo !== 'data';

              return (
                <div key={item.categoria} className={cn('space-y-3 rounded-xl border border-l-[3px] p-4 shadow-sm', cor.cartao, fechadoRM && 'opacity-60')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Etiqueta categoria={item.categoria} nome={item.nomeCategoria} categorias={categorias} />
                    {item.tipo === 'data' && <Selo tom="mudanca">Só neste dia</Selo>}
                  </div>
                  <p className="text-[15px] font-medium leading-snug">{item.texto}</p>
                  {item.notaInterna && (
                    <p className="flex gap-2 text-xs text-muted-foreground">
                      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{item.notaInterna}</span>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {fechadoRM ? (
                      <>Não vale: dia fechado no Reserve Maya</>
                    ) : mudancaDoDia?.substitui ? (
                      <>
                        No lugar de “{mudancaDoDia.substitui.texto}” <span className="text-foreground/70">({mudancaDoDia.substitui.quando})</span>
                      </>
                    ) : deSempre ? (
                      <>Vale {origem?.quando ?? (item.tipo === 'semanal' ? 'toda semana' : 'no período')}</>
                    ) : (
                      <>Vale só em {diaMes(dia)}</>
                    )}
                  </p>

                  {podeMexer && origem && deSempre && (
                    <div className="space-y-2 border-t border-border/60 pt-3">
                      <div className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" className="h-8" disabled={girando(origem.id)} onClick={() => onMudarDia(origem, dia.data)}>
                          <PenLine className="mr-1.5 h-3.5 w-3.5" />
                          Mudar só neste dia
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 text-muted-foreground" disabled={girando(origem.id)} onClick={() => onNaoVale(origem, dia.data)}>
                          {girando(origem.id) ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CalendarX2 className="mr-1.5 h-3.5 w-3.5" />}
                          Não vale neste dia
                        </Button>
                      </div>
                      <button
                        type="button"
                        onClick={() => onEditar(origem)}
                        className="inline-flex items-center gap-0.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      >
                        Editar a regra {origem.tipo === 'periodo' ? 'do período' : `de ${origem.quando}`} em todas as datas
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {podeMexer && origem && !deSempre && (
                    <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3">
                      <Button variant="outline" size="sm" className="h-8" onClick={() => onEditar(origem)}>
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        Editar
                      </Button>
                      {mudancaDoDia?.substitui && (
                        <Button variant="ghost" size="sm" className="h-8 text-muted-foreground" disabled={girando(origem.id)} onClick={() => onVoltarAoNormal(origem)}>
                          {girando(origem.id) ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1.5 h-3.5 w-3.5" />}
                          Voltar ao normal
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

          {dia && dia.itens.length > 0 && !fechadoRM && (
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

        {podeMexer && dia && (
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
