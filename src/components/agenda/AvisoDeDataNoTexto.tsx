'use client';

import { useDeferredValue, useMemo } from 'react';
import { CalendarDays, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { trechosQueSaoDaAgenda } from '@/lib/agenda/detector';

interface Props {
  texto: string;
  /** Comercial (SDR) não tem Agenda da Casa: o aviso não aparece. */
  oculto?: boolean;
  className?: string;
}

/**
 * Aviso de regra que muda por data escrita no prompt ou na base de
 * conhecimento (v1.98). Só avisa, nada é bloqueado. O link abre a Agenda em
 * outra aba, para não perder o que está sendo digitado aqui.
 */
export function AvisoDeDataNoTexto({ texto, oculto, className }: Props) {
  const adiado = useDeferredValue(texto);
  const trechos = useMemo(() => (oculto ? [] : trechosQueSaoDaAgenda(adiado)), [adiado, oculto]);
  if (!trechos.length) return null;
  const mais = trechos.length - 3;

  return (
    <div
      role="status"
      className={cn(
        'flex gap-3 rounded-lg border border-l-4 border-amber-500/40 border-l-amber-500 bg-amber-50 px-3.5 py-3 text-amber-950 dark:bg-amber-500/10 dark:text-amber-100',
        className
      )}
    >
      <CalendarDays className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="min-w-0 space-y-1.5 text-sm">
        <p className="font-semibold leading-snug">Isto parece algo que muda por data</p>
        <ul className="space-y-0.5">
          {trechos.slice(0, 3).map((t) => (
            <li key={t} className="break-words text-[13px] italic leading-snug">
              “{t}”
            </li>
          ))}
          {mais > 0 && <li className="text-xs">e mais {mais}</li>}
        </ul>
        <p className="leading-snug">
          O que muda por data fica na Agenda da Casa: lá a IA sabe o que vale em cada dia, inclusive as mudanças de um dia só. Escrito aqui, a IA
          pode repetir isso numa data em que mudou.
        </p>
        <a
          href="/app/agenda"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 pt-0.5 font-medium underline underline-offset-2 hover:no-underline"
        >
          Abrir Agenda da Casa
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
      </div>
    </div>
  );
}
