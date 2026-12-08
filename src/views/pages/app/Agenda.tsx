'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarDays, Info, Plus, RefreshCw, Sparkles, Tags } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import { useAgendaDoMes, useAlterarAgenda, type RegraDaTela } from '@/hooks/useAgenda';
import { CalendarioMes } from '@/components/agenda/CalendarioMes';
import { FormularioDeRegra, type ModoDoFormulario } from '@/components/agenda/FormularioDeRegra';
import { ListaDeRegras } from '@/components/agenda/ListaDeRegras';
import { PainelDoDia } from '@/components/agenda/PainelDoDia';
import { OrganizarAssuntos } from '@/components/agenda/OrganizarAssuntos';
import { hojeSP } from '@/components/agenda/visual';
import { LINK_RESERVE_MAYA, naoVale } from '@/lib/agenda/regras';

type Aba = 'calendario' | 'regras';

interface EstadoDoFormulario {
  aberto: boolean;
  modo: ModoDoFormulario;
  regra: RegraDaTela | null;
  data: string | null;
}

/**
 * Agenda da casa: o que a IA informa em cada data (entrada, rodízio, atração,
 * avisos do dia). O dono mantém aqui; a IA consulta pela ferramenta
 * consultar_agenda. Horário, vaga e reserva ficam no Reserve Maya.
 */
export default function Agenda() {
  const hoje = hojeSP();
  const mesAtual = hoje.slice(0, 7);
  const [mes, setMes] = useState(mesAtual);
  const [aba, setAba] = useState<Aba>('calendario');
  const [diaAberto, setDiaAberto] = useState<string | null>(null);
  const [form, setForm] = useState<EstadoDoFormulario>({ aberto: false, modo: 'criar', regra: null, data: null });
  const [remover, setRemover] = useState<RegraDaTela | null>(null);
  const [salvandoId, setSalvandoId] = useState<string | null>(null);
  /** Ação rápida do painel do dia ou da lista em andamento (id da regra). */
  const [ocupado, setOcupado] = useState<string | null>(null);
  /** v1.104: janela "Organizar assuntos". */
  const [organizarAberto, setOrganizarAberto] = useState(false);

  const { data, isLoading, isError, refetch, isFetching } = useAgendaDoMes(mes);
  const alterar = useAlterarAgenda();

  const regras = data?.regras ?? [];
  const categorias = data?.categorias ?? [];
  const dia = data?.dias.find((d) => d.data === diaAberto) ?? null;
  const ativas = regras.filter((r) => !r.vencida).length;

  const abrir = (modo: ModoDoFormulario, regra: RegraDaTela | null = null, dataDoDia: string | null = null) =>
    setForm({ aberto: true, modo, regra, data: dataDoDia });

  const alternarAtiva = (r: RegraDaTela, ativa: boolean) => {
    setSalvandoId(r.id);
    alterar.mutate(
      { acao: 'editar', id: r.id, versao: r.versao, ativa },
      {
        onSuccess: () => toast.success(ativa ? 'Regra ativada' : 'Regra desativada', { duration: 1500 }),
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar.'),
        onSettled: () => setSalvandoId(null),
      }
    );
  };

  /** "2026-12-15" -> "15/12" */
  const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

  // A regra de sempre não vale nesta data: regra de data sem texto (v1.98).
  const naoValeNoDia = (deSempre: RegraDaTela, dataDoDia: string) => {
    setOcupado(deSempre.id);
    alterar.mutate(
      { acao: 'criar', categoria: deSempre.categoria, tipo: 'data', data: dataDoDia, texto_cliente: '', nao_vale: true },
      {
        onSuccess: () => toast.success(`“${deSempre.textoCliente}” não vale em ${diaMes(dataDoDia)}`),
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar.'),
        onSettled: () => setOcupado(null),
      }
    );
  };

  // Apaga a mudança do dia: a regra de sempre volta a valer naquela data.
  const voltarAoNormal = (mudanca: RegraDaTela) => {
    setOcupado(mudanca.id);
    alterar.mutate(
      { acao: 'remover', id: mudanca.id, versao: mudanca.versao },
      {
        onSuccess: () => toast.success(`Voltou ao normal em ${mudanca.inicio ? diaMes(mudanca.inicio) : 'este dia'}`),
        onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar.'),
        onSettled: () => setOcupado(null),
      }
    );
  };

  const confirmarRemocao = async () => {
    if (!remover) return;
    try {
      await alterar.mutateAsync({ acao: 'remover', id: remover.id, versao: remover.versao });
      toast.success('Regra removida');
      setRemover(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível remover.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight md:text-3xl">
            <CalendarDays className="h-7 w-7 shrink-0 text-primary" />
            Agenda da Casa
          </h1>
          <p className="mt-1 text-muted-foreground">O que a IA informa em cada data: valor de entrada, rodízio, atração e avisos do dia.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setOrganizarAberto(true)} disabled={!data}>
            <Tags className="mr-2 h-4 w-4" />
            Organizar assuntos
          </Button>
          <Button onClick={() => abrir('criar')} disabled={!data}>
            <Plus className="mr-2 h-4 w-4" />
            Nova regra
          </Button>
        </div>
      </div>

      <div className="flex gap-2.5 rounded-xl border border-sky-500/20 bg-sky-50/70 px-4 py-3 text-sm text-sky-900 dark:bg-sky-500/[0.07] dark:text-sky-200">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-300" />
        <div className="space-y-1">
          <p>
            <span className="font-medium">Aqui:</span> o que tem em cada dia, como atração, DJ, promoções e valores do dia.
          </p>
          <p>
            <span className="font-medium">No{' '}
            <a href={LINK_RESERVE_MAYA} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:no-underline">
              Reserve Maya
            </a>
            :</span> funcionamento, faixas de horário, dias fechados, reservas e eventos com pagamento antecipado.
            {data?.reserveMaya?.situacao === 'ok' && ' Os dias fechados de lá aparecem neste calendário.'}
          </p>
        </div>
      </div>

      {data && !data.iaConsulta && (
        <div className="flex gap-2.5 rounded-xl border border-amber-500/30 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            A IA ainda não consulta esta agenda. Ligue <strong>Consultar a Agenda da Casa</strong> em{' '}
            <Link href="/app/inboxes" className="font-medium underline underline-offset-2">
              Conexões
            </Link>{' '}
            › WhatsApp › Agente de IA › Ferramentas.
          </p>
        </div>
      )}

      {isError && !data ? (
        <EmptyState
          icon={RefreshCw}
          title="Não foi possível carregar a agenda"
          description="Confira a conexão e tente de novo."
          actionLabel="Tentar de novo"
          onAction={() => refetch()}
          className="rounded-xl border border-dashed"
        />
      ) : (
        <>
          <div role="tablist" aria-label="Visão da agenda" className="inline-flex gap-1 rounded-lg bg-muted p-1">
            {(
              [
                { valor: 'calendario', rotulo: 'Calendário' },
                { valor: 'regras', rotulo: `Regras${ativas ? ` (${ativas})` : ''}` },
              ] as { valor: Aba; rotulo: string }[]
            ).map((t) => {
              const ativo = aba === t.valor;
              return (
                <button
                  key={t.valor}
                  type="button"
                  role="tab"
                  aria-selected={ativo}
                  onClick={() => setAba(t.valor)}
                  className={cn(
                    'min-h-9 whitespace-nowrap rounded-md px-4 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    ativo ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
                  )}
                >
                  {t.rotulo}
                </button>
              );
            })}
          </div>

          {/* v1.99: o calendário do Reserve Maya não pôde ser lido (ou falta o ID na conexão). */}
          {aba === 'calendario' && data?.reserveMaya && data.reserveMaya.situacao !== 'desligado' && (data.reserveMaya.situacao !== 'ok' || data.reserveMaya.origem === 'ultima_boa') && (
            <p className="text-xs text-muted-foreground">
              {data.reserveMaya.situacao === 'sem_id'
                ? 'Preencha o ID do restaurante (Reserve Maya) na conexão do WhatsApp para ver aqui os dias fechados.'
                : data.reserveMaya.situacao === 'indisponivel'
                  ? 'Não consegui ler o calendário do Reserve Maya agora. Os dias fechados de lá não aparecem até ele responder.'
                  : 'O Reserve Maya não respondeu agora: os dias fechados mostrados são da última leitura.'}
            </p>
          )}

          {aba === 'calendario' ? (
            <div className={cn('transition-opacity', isFetching && !isLoading && 'opacity-70')}>
              <CalendarioMes
                mes={mes}
                mesAtual={mesAtual}
                hoje={data?.hoje ?? hoje}
                dias={data && data.mes === mes ? data.dias : null}
                categorias={categorias}
                onMes={setMes}
                onDia={(d) => setDiaAberto(d.data)}
                reserveMaya={data && data.mes === mes ? data.reserveMaya : undefined}
              />
            </div>
          ) : isLoading ? null : (
            <ListaDeRegras
              regras={regras}
              categorias={categorias}
              podeEditar
              salvandoId={salvandoId}
              onNova={() => abrir('criar')}
              onEditar={(r) => abrir('editar', r)}
              onDuplicar={(r) => abrir('duplicar', r)}
              onRemover={setRemover}
              onAtiva={alternarAtiva}
              onVoltarAoNormal={voltarAoNormal}
            />
          )}
        </>
      )}

      <PainelDoDia
        dia={dia}
        regras={regras}
        categorias={categorias}
        podeEditar
        ocupado={ocupado}
        onFechar={() => setDiaAberto(null)}
        onEditar={(r) => abrir('editar', r)}
        onMudarDia={(r, d) => abrir('mudar-dia', r, d)}
        onNaoVale={naoValeNoDia}
        onVoltarAoNormal={voltarAoNormal}
        onAdicionar={(d) => abrir('criar', null, d)}
        reserveMaya={dia ? data?.reserveMaya?.dias[dia.data] ?? null : null}
      />

      {data && (
        <FormularioDeRegra
          aberto={form.aberto}
          modo={form.modo}
          regra={form.regra}
          dataInicial={form.data}
          regras={regras}
          categorias={categorias}
          onEditarRegra={(r) => abrir('editar', r)}
          hoje={data.hoje}
          onFechar={() => setForm((f) => ({ ...f, aberto: false }))}
        />
      )}

      <OrganizarAssuntos aberto={organizarAberto} onFechar={() => setOrganizarAberto(false)} categorias={categorias} regras={regras} />

      <ConfirmDialog
        open={!!remover}
        onOpenChange={(v) => !v && setRemover(null)}
        title="Remover esta regra?"
        description={
          remover
            ? naoVale(remover)
              ? `${remover.nomeCategoria}, ${remover.quando}: "não vale neste dia". A regra de sempre volta a valer nessa data.`
              : `${remover.nomeCategoria}, ${remover.quando}: "${remover.textoCliente}". A IA deixa de informar isso. Se for só uma pausa, desative em vez de remover.`
            : ''
        }
        confirmLabel="Remover"
        variant="destructive"
        isLoading={alterar.isPending}
        onConfirm={confirmarRemocao}
      />
    </div>
  );
}
