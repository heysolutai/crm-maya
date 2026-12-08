'use client';

import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { useEffectiveCompanyId } from '@/hooks/useEffectiveCompanyId';
import { assinarTempoReal } from '@/lib/realtime-client';
import type { CalendarioNaTela, DiaReserveMayaNaTela } from '@/lib/reserve-maya/calendario';
import type { Categoria, DiaDaAgenda, DiaDoCalendario, ExcecaoDoDia, TipoRegra } from '@/lib/agenda/regras';

export type { Categoria, DiaDaAgenda, DiaDoCalendario, ExcecaoDoDia, TipoRegra, CalendarioNaTela, DiaReserveMayaNaTela };

/** Regra como a tela recebe (GET /api/agenda). */
export interface RegraDaTela {
  id: string;
  versao: string;
  categoria: string;
  nomeCategoria: string;
  tipo: TipoRegra;
  /** "toda sexta", "em 25/12/2026", "de 01/12/2026 a 31/12/2026" */
  quando: string;
  inicio: string | null;
  fim: string | null;
  diasSemana: number[];
  textoCliente: string;
  notaInterna: string | null;
  ativa: boolean;
  /** Já não vale para nenhum dia de hoje em diante. */
  vencida: boolean;
}

export interface AgendaDoMes {
  hoje: string;
  mes: string;
  /** Cada dia com o que vale e as mudanças "só neste dia" (v1.98). */
  dias: DiaDoCalendario[];
  regras: RegraDaTela[];
  categorias: Categoria[];
  /** A IA já consulta a agenda (consultar_agenda ligada). */
  iaConsulta: boolean;
  /** v1.99: o calendário oficial do Reserve Maya no mês (dias fechados, horários). */
  reserveMaya?: CalendarioNaTela;
}

/** Campos de uma regra no formulário (os nomes da API). */
export interface CamposDaRegra {
  categoria: string;
  tipo: TipoRegra;
  data?: string | null;
  inicio?: string | null;
  fim?: string | null;
  dias_semana?: number[];
  texto_cliente: string;
  nota_interna?: string | null;
  ativa?: boolean;
  /** Só data específica: "Não vale neste dia" (sem texto). */
  nao_vale?: boolean;
}

export type OperacaoAgenda =
  | ({ acao: 'criar' } & CamposDaRegra)
  | ({ acao: 'editar'; id: string; versao: string } & Partial<CamposDaRegra>)
  | { acao: 'remover'; id: string; versao: string };

export type AlteracaoCategoria =
  | { acao: 'criar'; nome: string }
  | { acao: 'renomear'; chave: string; nome: string }
  | { acao: 'apagar'; chave: string };

/** Erro com a frase que a API devolveu (pronta para a tela). */
async function erroDaResposta(res: Response, padrao: string): Promise<Error> {
  const data: unknown = await res.json().catch(() => null);
  if (data && typeof data === 'object') {
    const d = data as { error?: unknown; details?: unknown };
    if (d.details && typeof d.details === 'object') {
      const primeiro = Object.values(d.details as Record<string, unknown>).flat().find((v) => typeof v === 'string');
      if (typeof primeiro === 'string') return new Error(primeiro);
    }
    if (typeof d.error === 'string' && d.error) return new Error(d.error);
  }
  return new Error(padrao);
}

async function json<T>(res: Response, padrao: string): Promise<T> {
  if (!res.ok) throw await erroDaResposta(res, padrao);
  return res.json() as Promise<T>;
}

const CHAVE = 'agenda-da-casa';

export function useAgendaDoMes(mes: string) {
  const queryClient = useQueryClient();
  const { effectiveCompanyId } = useEffectiveCompanyId();

  // v1.99: o Reserve Maya avisou que o calendário mudou -> a tela aberta recarrega sozinha.
  useEffect(() => {
    if (!effectiveCompanyId) return;
    return assinarTempoReal(effectiveCompanyId, {
      evento: (e) => {
        if (e.type === 'agenda:atualizada') queryClient.invalidateQueries({ queryKey: [CHAVE] });
      },
    });
  }, [effectiveCompanyId, queryClient]);

  return useQuery({
    queryKey: [CHAVE, mes],
    queryFn: async () => json<AgendaDoMes>(await apiFetch(`/api/agenda?mes=${encodeURIComponent(mes)}`), 'Não foi possível carregar a agenda.'),
    placeholderData: (anterior) => anterior,
  });
}

export function useAlterarAgenda() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (operacao: OperacaoAgenda) =>
      json<unknown>(
        await apiFetch('/api/agenda', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operacao }),
        }),
        'Não foi possível salvar.'
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [CHAVE] }),
  });
}

export function useAlterarCategoria() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (alteracao: AlteracaoCategoria) =>
      json<{ chave: string }>(
        await apiFetch('/api/agenda/categorias', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ alteracao }),
        }),
        'Não foi possível salvar a categoria.'
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [CHAVE] }),
  });
}
