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
  /** No canto da linha da logo (ex.: o X que fecha a barra no celular). */
  acao?: ReactNode;
  /** Embaixo da logo (cartão da casa, "Management Console"...). */
  children?: ReactNode;
  className?: string;
}

/**
 * Topo das barras laterais (v1.109): um cartão de cantos arredondados com a
 * logo e o brilho da cor da marca atrás dela. v1.110: logo à esquerda, na
 * mesma linha dos ícones da busca e do menu (um eixo só na barra inteira).
 *
 *   modo claro:  cartão branco com sombra suave e a logo em preto (a arte
 *                original), com o brilho bem leve;
 *   modo escuro: grafite quente, um pouco mais claro que a barra, com a logo
 *                em branco e o brilho mais forte (o "noturno" do login).
 */
export function FaixaDaMarca({ logoUrl, nome, carregando, acao, children, className }: Props) {
  return (
    <div className={cn('px-3', className)} style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
      <div
        className={cn(
          'relative overflow-hidden rounded-2xl border px-3 pb-3 pt-[18px]',
          'border-sidebar-border bg-gradient-to-b from-white to-[hsl(30_40%_97%)]',
          'shadow-[0_1px_2px_rgba(43,36,32,0.05),0_10px_24px_-14px_rgba(43,36,32,0.30)]',
          'dark:border-white/[0.07] dark:bg-gradient-to-br dark:from-[hsl(20_8%_22%)] dark:to-[hsl(20_8%_16%)] dark:shadow-none'
        )}
      >
        {/* Brilho da cor da marca, atrás da logo no canto (bem leve no claro). */}
        <div
          aria-hidden
          className="pointer-events-none absolute -left-12 -top-20 h-44 w-64 blur-md opacity-[0.36] dark:opacity-70"
          style={{ background: 'radial-gradient(closest-side, hsl(var(--brand-primary) / 0.45), transparent)' }}
        />
        {/* Logo à esquerda; a ação (o X do celular) fica no canto direito. */}
        <div className="relative flex min-h-6 items-center justify-start pr-9">
          {logoUrl ? (
            // Preta no claro (a arte original); LogoDaMarca deixa branca no escuro.
            <LogoDaMarca src={logoUrl} alt={nome} altura="h-6" larguraMaxima="max-w-[160px]" />
          ) : (
            <span className="truncate text-sm font-bold tracking-tight text-foreground dark:text-white">
              {carregando ? ' ' : nome}
            </span>
          )}
          {acao && <div className="absolute right-0 top-1/2 -translate-y-1/2">{acao}</div>}
        </div>
        {children && <div className="relative mt-3.5">{children}</div>}
      </div>
    </div>
  );
}

/** Cor da borda da bolinha de status no cartão da casa (some no fundo, como um recorte). */
export const BORDA_NA_FAIXA = 'border-white dark:border-[hsl(20_8%_23%)]';

/** Cartão da casa dentro da faixa: claro no modo claro, translúcido no escuro. */
export const CARTAO_NA_FAIXA =
  'rounded-xl border border-sidebar-border bg-[hsl(30_33%_98%/0.8)] dark:border-white/10 dark:bg-white/[0.06]';

/** Texto principal e secundário dentro da faixa, nos dois modos. */
export const TEXTO_NA_FAIXA = 'text-foreground dark:text-white';
export const TEXTO_FRACO_NA_FAIXA = 'text-muted-foreground dark:text-white/55';

/** Botão de ícone (o X do celular) dentro da faixa. */
export const BOTAO_NA_FAIXA =
  'text-muted-foreground hover:bg-black/5 hover:text-foreground dark:text-white/80 dark:hover:bg-white/10 dark:hover:text-white';
