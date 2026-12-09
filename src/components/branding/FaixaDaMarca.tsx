'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { LogoDaMarca } from './LogoDaMarca';

interface Props {
  logoUrl: string | null;
  /** Nome do sistema: texto alternativo da logo e o que aparece quando não há logo. */
  nome: string;
  /** Marca ainda carregando: guarda o espaço sem piscar o nome. */
  carregando?: boolean;
  /** Ao lado da logo (ex.: o X que fecha a barra no celular). */
  acao?: ReactNode;
  /** Embaixo da logo (cartão da casa, "Management Console"...). */
  children?: ReactNode;
  className?: string;
}

/**
 * Topo das barras laterais ("Faixa noturna", v1.108): painel escuro e quente
 * com o brilho da cor da marca atrás da logo em branco, como no login.
 *
 * No modo claro a faixa é escura (contraste de produto premium). No modo
 * escuro ela vira um grafite quente mais suave que o resto da barra, para não
 * ficar preto no preto nem cansar a vista.
 */
export function FaixaDaMarca({ logoUrl, nome, carregando, acao, children, className }: Props) {
  return (
    <div
      className={cn(
        'relative overflow-hidden border-b px-4 pb-4 text-white',
        'border-black/40 bg-gradient-to-br from-[hsl(18_20%_10%)] to-[hsl(16_24%_6%)]',
        'dark:border-white/[0.07] dark:from-[hsl(20_8%_22%)] dark:to-[hsl(20_8%_16%)]',
        className
      )}
      style={{ paddingTop: 'max(1.25rem, env(safe-area-inset-top))' }}
    >
      {/* Brilho da cor da marca, atrás da logo. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -left-12 -top-20 h-44 w-60 blur-md dark:opacity-70"
        style={{ background: 'radial-gradient(closest-side, hsl(var(--brand-primary) / 0.45), transparent)' }}
      />
      <div className="relative flex min-h-5 items-center justify-between gap-2">
        {logoUrl ? (
          <LogoDaMarca src={logoUrl} alt={nome} altura="h-5" larguraMaxima="max-w-[150px]" className="brightness-0 invert" />
        ) : (
          <span className="truncate text-sm font-bold tracking-tight">{carregando ? ' ' : nome}</span>
        )}
        {acao}
      </div>
      {children && <div className="relative mt-3.5">{children}</div>}
    </div>
  );
}

/** Cor da borda da bolinha de status em cima da faixa (some no fundo, como um recorte). */
export const BORDA_NA_FAIXA = 'border-[hsl(18_20%_12%)] dark:border-[hsl(20_8%_23%)]';
