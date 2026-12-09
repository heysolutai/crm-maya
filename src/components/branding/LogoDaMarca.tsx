'use client';

import Image from 'next/image';
import { cn } from '@/lib/utils';

interface Props {
  src: string;
  alt: string;
  /** Altura em classe do Tailwind (ex.: "h-6"); a largura acompanha a proporção da arte. */
  altura?: string;
  /** Largura máxima (a logo nunca passa disso, mesmo se for muito comprida). */
  larguraMaxima?: string;
  className?: string;
}

/**
 * Logo do sistema (Aparência › Logo) na proporção dela (v1.107).
 *
 * A arte é um letreiro largo ("MAYA IA", cerca de 5:1): espremida num quadrado
 * de ícone ela virava um risco de 6 px. Aqui a altura é fixa e a largura segue
 * a arte. A logo enviada é preta com fundo transparente: no modo escuro ela
 * fica branca (brightness-0 + invert pinta de branco o que é opaco, sem mexer
 * na transparência), como já é feito no login.
 */
export function LogoDaMarca({ src, alt, altura = 'h-6', larguraMaxima = 'max-w-[180px]', className }: Props) {
  return (
    <Image
      src={src}
      alt={alt}
      width={320}
      height={60}
      className={cn('w-auto object-contain object-left dark:brightness-0 dark:invert', altura, larguraMaxima, className)}
      priority
    />
  );
}
