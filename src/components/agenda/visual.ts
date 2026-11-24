import type { Categoria } from '@/hooks/useAgenda';

/**
 * Identidade visual da Agenda da casa: uma cor por categoria (a mesma no
 * calendario, na lista e no formulario), exemplos de texto e a frase que a IA
 * fala. Classes completas (o Tailwind so gera o que aparece escrito).
 */

export interface CorCategoria {
  /** Bolinha da categoria. */
  ponto: string;
  /** Etiqueta suave (fundo + texto + contorno). */
  etiqueta: string;
}

const CORES_PADRAO: Record<string, CorCategoria> = {
  entrada: {
    ponto: 'bg-emerald-500',
    etiqueta: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
  },
  rodizio: {
    ponto: 'bg-amber-500',
    etiqueta: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
  },
  atracao: {
    ponto: 'bg-violet-500',
    etiqueta: 'bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20',
  },
  observacao: {
    ponto: 'bg-slate-400',
    etiqueta: 'bg-slate-100 text-slate-700 ring-slate-500/15 dark:bg-slate-500/15 dark:text-slate-300 dark:ring-slate-400/20',
  },
};

const CORES_PROPRIAS: CorCategoria[] = [
  { ponto: 'bg-sky-500', etiqueta: 'bg-sky-50 text-sky-700 ring-sky-600/15 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20' },
  { ponto: 'bg-rose-500', etiqueta: 'bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20' },
  { ponto: 'bg-teal-500', etiqueta: 'bg-teal-50 text-teal-700 ring-teal-600/15 dark:bg-teal-500/10 dark:text-teal-300 dark:ring-teal-400/20' },
  { ponto: 'bg-indigo-500', etiqueta: 'bg-indigo-50 text-indigo-700 ring-indigo-600/15 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/20' },
  { ponto: 'bg-fuchsia-500', etiqueta: 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-600/15 dark:bg-fuchsia-500/10 dark:text-fuchsia-300 dark:ring-fuchsia-400/20' },
  { ponto: 'bg-cyan-500', etiqueta: 'bg-cyan-50 text-cyan-700 ring-cyan-600/15 dark:bg-cyan-500/10 dark:text-cyan-300 dark:ring-cyan-400/20' },
];

export function corDaCategoria(chave: string, categorias: Categoria[]): CorCategoria {
  if (CORES_PADRAO[chave]) return CORES_PADRAO[chave];
  const i = categorias.filter((c) => !c.padrao).findIndex((c) => c.chave === chave);
  return CORES_PROPRIAS[(i < 0 ? 0 : i) % CORES_PROPRIAS.length];
}

const EXEMPLOS: Record<string, string> = {
  entrada: 'R$ 30 por pessoa',
  rodizio: 'R$ 89,90 por pessoa',
  atracao: 'DJ Fulano a partir das 21h',
  observacao: 'Música ao vivo no terraço',
};

export function exemploDoTexto(chave: string): string {
  return EXEMPLOS[chave] ?? 'O que a IA deve informar neste dia';
}

/** Como a IA fala ("Entrada: R$ 30 por pessoa"; observação vai sem o rótulo). */
export function fraseDaIA(chave: string, nome: string, texto: string): string {
  const t = texto.trim();
  if (!t) return '';
  return chave === 'observacao' ? t : `${nome}: ${t}`;
}

/** Hoje em São Paulo (AAAA-MM-DD). */
export function hojeSP(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** "2026-12" + n meses. */
export function somarMeses(mes: string, n: number): string {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** "Dezembro de 2026" */
export function nomeDoMes(mes: string): string {
  const t = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${mes}-15T12:00:00Z`));
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export const DIAS_CURTOS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const DIAS_LETRA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
export const DIAS_NOME = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
