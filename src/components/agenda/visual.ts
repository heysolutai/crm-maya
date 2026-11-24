import type { Categoria } from '@/hooks/useAgenda';

/**
 * Identidade visual da Agenda da casa: uma cor por categoria (a mesma no
 * calendario, na lista, no painel do dia e no formulario), dicas e exemplos.
 * Classes completas (o Tailwind so gera o que aparece escrito).
 */

export interface CorCategoria {
  /** Bolinha da categoria. */
  ponto: string;
  /** Etiqueta suave (fundo + texto + contorno). */
  etiqueta: string;
  /** Bloco dentro do dia no calendário (fundo suave + filete à esquerda). */
  bloco: string;
  /** Cartão no painel do dia (filete à esquerda + fundo bem leve). */
  cartao: string;
  /** Escolhida no formulário (chip). */
  escolhida: string;
}

const CORES_PADRAO: Record<string, CorCategoria> = {
  entrada: {
    ponto: 'bg-emerald-500',
    etiqueta: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
    bloco: 'border-emerald-500 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-500/10 dark:text-emerald-200',
    cartao: 'border-l-emerald-500 bg-emerald-50/40 dark:border-l-emerald-400 dark:bg-emerald-500/[0.04]',
    escolhida: 'border-emerald-500/50 bg-emerald-50 text-emerald-800 ring-1 ring-emerald-500/20 dark:border-emerald-400/40 dark:bg-emerald-500/10 dark:text-emerald-200',
  },
  rodizio: {
    ponto: 'bg-amber-500',
    etiqueta: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
    bloco: 'border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-400 dark:bg-amber-500/10 dark:text-amber-200',
    cartao: 'border-l-amber-500 bg-amber-50/40 dark:border-l-amber-400 dark:bg-amber-500/[0.04]',
    escolhida: 'border-amber-500/50 bg-amber-50 text-amber-900 ring-1 ring-amber-500/20 dark:border-amber-400/40 dark:bg-amber-500/10 dark:text-amber-200',
  },
  atracao: {
    ponto: 'bg-violet-500',
    etiqueta: 'bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20',
    bloco: 'border-violet-500 bg-violet-50 text-violet-900 dark:border-violet-400 dark:bg-violet-500/10 dark:text-violet-200',
    cartao: 'border-l-violet-500 bg-violet-50/40 dark:border-l-violet-400 dark:bg-violet-500/[0.04]',
    escolhida: 'border-violet-500/50 bg-violet-50 text-violet-800 ring-1 ring-violet-500/20 dark:border-violet-400/40 dark:bg-violet-500/10 dark:text-violet-200',
  },
  observacao: {
    ponto: 'bg-sky-500',
    etiqueta: 'bg-sky-50 text-sky-700 ring-sky-600/15 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20',
    bloco: 'border-sky-500 bg-sky-50 text-sky-900 dark:border-sky-400 dark:bg-sky-500/10 dark:text-sky-200',
    cartao: 'border-l-sky-500 bg-sky-50/40 dark:border-l-sky-400 dark:bg-sky-500/[0.04]',
    escolhida: 'border-sky-500/50 bg-sky-50 text-sky-800 ring-1 ring-sky-500/20 dark:border-sky-400/40 dark:bg-sky-500/10 dark:text-sky-200',
  },
};

const CORES_PROPRIAS: CorCategoria[] = [
  {
    ponto: 'bg-rose-500',
    etiqueta: 'bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20',
    bloco: 'border-rose-500 bg-rose-50 text-rose-900 dark:border-rose-400 dark:bg-rose-500/10 dark:text-rose-200',
    cartao: 'border-l-rose-500 bg-rose-50/40 dark:border-l-rose-400 dark:bg-rose-500/[0.04]',
    escolhida: 'border-rose-500/50 bg-rose-50 text-rose-800 ring-1 ring-rose-500/20 dark:border-rose-400/40 dark:bg-rose-500/10 dark:text-rose-200',
  },
  {
    ponto: 'bg-teal-500',
    etiqueta: 'bg-teal-50 text-teal-700 ring-teal-600/15 dark:bg-teal-500/10 dark:text-teal-300 dark:ring-teal-400/20',
    bloco: 'border-teal-500 bg-teal-50 text-teal-900 dark:border-teal-400 dark:bg-teal-500/10 dark:text-teal-200',
    cartao: 'border-l-teal-500 bg-teal-50/40 dark:border-l-teal-400 dark:bg-teal-500/[0.04]',
    escolhida: 'border-teal-500/50 bg-teal-50 text-teal-800 ring-1 ring-teal-500/20 dark:border-teal-400/40 dark:bg-teal-500/10 dark:text-teal-200',
  },
  {
    ponto: 'bg-indigo-500',
    etiqueta: 'bg-indigo-50 text-indigo-700 ring-indigo-600/15 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/20',
    bloco: 'border-indigo-500 bg-indigo-50 text-indigo-900 dark:border-indigo-400 dark:bg-indigo-500/10 dark:text-indigo-200',
    cartao: 'border-l-indigo-500 bg-indigo-50/40 dark:border-l-indigo-400 dark:bg-indigo-500/[0.04]',
    escolhida: 'border-indigo-500/50 bg-indigo-50 text-indigo-800 ring-1 ring-indigo-500/20 dark:border-indigo-400/40 dark:bg-indigo-500/10 dark:text-indigo-200',
  },
  {
    ponto: 'bg-fuchsia-500',
    etiqueta: 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-600/15 dark:bg-fuchsia-500/10 dark:text-fuchsia-300 dark:ring-fuchsia-400/20',
    bloco: 'border-fuchsia-500 bg-fuchsia-50 text-fuchsia-900 dark:border-fuchsia-400 dark:bg-fuchsia-500/10 dark:text-fuchsia-200',
    cartao: 'border-l-fuchsia-500 bg-fuchsia-50/40 dark:border-l-fuchsia-400 dark:bg-fuchsia-500/[0.04]',
    escolhida: 'border-fuchsia-500/50 bg-fuchsia-50 text-fuchsia-800 ring-1 ring-fuchsia-500/20 dark:border-fuchsia-400/40 dark:bg-fuchsia-500/10 dark:text-fuchsia-200',
  },
  {
    ponto: 'bg-cyan-500',
    etiqueta: 'bg-cyan-50 text-cyan-700 ring-cyan-600/15 dark:bg-cyan-500/10 dark:text-cyan-300 dark:ring-cyan-400/20',
    bloco: 'border-cyan-500 bg-cyan-50 text-cyan-900 dark:border-cyan-400 dark:bg-cyan-500/10 dark:text-cyan-200',
    cartao: 'border-l-cyan-500 bg-cyan-50/40 dark:border-l-cyan-400 dark:bg-cyan-500/[0.04]',
    escolhida: 'border-cyan-500/50 bg-cyan-50 text-cyan-800 ring-1 ring-cyan-500/20 dark:border-cyan-400/40 dark:bg-cyan-500/10 dark:text-cyan-200',
  },
  {
    ponto: 'bg-lime-500',
    etiqueta: 'bg-lime-50 text-lime-800 ring-lime-600/20 dark:bg-lime-500/10 dark:text-lime-300 dark:ring-lime-400/20',
    bloco: 'border-lime-500 bg-lime-50 text-lime-900 dark:border-lime-400 dark:bg-lime-500/10 dark:text-lime-200',
    cartao: 'border-l-lime-500 bg-lime-50/40 dark:border-l-lime-400 dark:bg-lime-500/[0.04]',
    escolhida: 'border-lime-500/50 bg-lime-50 text-lime-900 ring-1 ring-lime-500/20 dark:border-lime-400/40 dark:bg-lime-500/10 dark:text-lime-200',
  },
];

export function corDaCategoria(chave: string, categorias: Categoria[]): CorCategoria {
  if (CORES_PADRAO[chave]) return CORES_PADRAO[chave];
  const i = categorias.filter((c) => !c.padrao).findIndex((c) => c.chave === chave);
  return CORES_PROPRIAS[(i < 0 ? 0 : i) % CORES_PROPRIAS.length];
}

/** O que é cada categoria, em uma linha (aparece embaixo da escolhida no formulário). */
const DICAS: Record<string, string> = {
  entrada: 'Quanto se paga para entrar na casa nesse dia. Não é prato de entrada.',
  rodizio: 'O valor do rodízio nesse dia.',
  atracao: 'Quem se apresenta: DJ, banda, música ao vivo.',
  observacao: 'Um aviso do dia, como promoção ou menu especial.',
};

export function dicaDaCategoria(chave: string): string | null {
  return DICAS[chave] ?? null;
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
