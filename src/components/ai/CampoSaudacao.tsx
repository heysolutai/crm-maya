"use client";

import { useRef, useState, type KeyboardEvent } from 'react';
import { Eye, Plus } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/** As variáveis da saudação (as mesmas que o texto da IA entende). */
const VARIAVEIS = [
  { chave: '{nome}', botao: 'nome do cliente', explica: 'O primeiro nome do cliente (se não tiver, a IA tira).' },
  { chave: '{resposta}', botao: 'resposta da IA', explica: 'Onde entra a resposta ao que o cliente perguntou.' },
] as const;

interface Props {
  id: string;
  rotulo: string;
  paraQueServe: string;
  exemplo: string;
  max: number;
  valor: string;
  onChange: (valor: string) => void;
  rows?: number;
}

/** "Oi, {nome}!" vira pedaços para a prévia (texto, nome de exemplo, lugar da resposta). */
function pedacosDaPrevia(texto: string): { tipo: 'texto' | 'nome' | 'resposta'; valor: string }[] {
  return texto
    .split(/(\{nome\}|\{resposta\})/g)
    .filter((p) => p !== '')
    .map((p) =>
      p === '{nome}'
        ? { tipo: 'nome' as const, valor: 'Maria' }
        : p === '{resposta}'
          ? { tipo: 'resposta' as const, valor: 'a resposta da IA ao que a Maria perguntou' }
          : { tipo: 'texto' as const, valor: p }
    );
}

/**
 * Campo da saudação inicial (v1.112), no restaurante e no Comercial:
 *   - botões "Inserir" que põem {nome} ou {resposta} onde está o cursor;
 *   - digitar "{" abre o menu com as duas variáveis;
 *   - "Como fica": a saudação com um nome de exemplo, para ver o efeito.
 */
export function CampoSaudacao({ id, rotulo, paraQueServe, exemplo, max, valor, onChange, rows = 4 }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  /** Posição do "{" digitado (o menu troca ele pela variável escolhida). */
  const [chave, setChave] = useState<number | null>(null);
  const [destaque, setDestaque] = useState(0);

  const inserir = (variavel: string, trocarDe?: number) => {
    const el = ref.current;
    const inicio = trocarDe ?? el?.selectionStart ?? valor.length;
    const fim = trocarDe !== undefined ? trocarDe + 1 : el?.selectionEnd ?? valor.length;
    const novo = `${valor.slice(0, inicio)}${variavel}${valor.slice(fim)}`;
    if (novo.length > max) return;
    onChange(novo);
    setChave(null);
    const cursor = inicio + variavel.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(cursor, cursor);
    });
  };

  const aoDigitar = (texto: string) => {
    onChange(texto);
    const el = ref.current;
    const pos = el?.selectionStart ?? texto.length;
    // Acabou de digitar "{": abre o menu.
    if (pos > 0 && texto[pos - 1] === '{' && texto.length > valor.length) {
      setChave(pos - 1);
      setDestaque(0);
    } else {
      setChave(null);
    }
  };

  const aoTeclar = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (chave === null) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      setChave(null);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setDestaque((d) => (d + (e.key === 'ArrowDown' ? 1 : VARIAVEIS.length - 1)) % VARIAVEIS.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      inserir(VARIAVEIS[destaque].chave, chave);
    }
  };

  const pertoDoLimite = valor.length > max * 0.8;
  const previa = valor.trim() ? pedacosDaPrevia(valor.trim()) : [];

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {rotulo} <span className="font-normal text-muted-foreground">(opcional)</span>
      </Label>
      <div className="relative">
        <Textarea
          ref={ref}
          id={id}
          rows={rows}
          maxLength={max}
          placeholder={`Ex.: ${exemplo}`}
          value={valor}
          onChange={(e) => aoDigitar(e.target.value)}
          onKeyDown={aoTeclar}
          onBlur={() => setTimeout(() => setChave(null), 150)}
          aria-expanded={chave !== null}
          aria-controls={`${id}-variaveis`}
        />
        {chave !== null && (
          <div
            id={`${id}-variaveis`}
            role="listbox"
            aria-label="Variáveis da saudação"
            className="absolute left-2 top-full z-20 mt-1 w-72 overflow-hidden rounded-lg border bg-popover p-1 shadow-lg"
          >
            {VARIAVEIS.map((v, i) => (
              <button
                key={v.chave}
                type="button"
                role="option"
                aria-selected={i === destaque}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => inserir(v.chave, chave)}
                onMouseEnter={() => setDestaque(i)}
                className={cn('flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left', i === destaque && 'bg-accent')}
              >
                <span className="font-mono text-sm font-semibold text-primary">{v.chave}</span>
                <span className="text-xs text-muted-foreground">{v.explica}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">Inserir:</span>
        {VARIAVEIS.map((v) => (
          <button
            key={v.chave}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => inserir(v.chave)}
            title={`${v.chave}: ${v.explica}`}
            className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
          >
            <Plus className="h-3 w-3" aria-hidden />
            {v.botao}
          </button>
        ))}
        <span className="text-xs text-muted-foreground">ou digite {'{'}</span>
      </div>

      {previa.length > 0 && (
        <div className="rounded-lg border border-dashed bg-muted/30 px-3 py-2">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Eye className="h-3.5 w-3.5" aria-hidden />
            Como fica (cliente de exemplo: Maria)
          </p>
          <p className="whitespace-pre-wrap text-sm">
            {previa.map((p, i) =>
              p.tipo === 'nome' ? (
                <strong key={i} className="text-primary">
                  {p.valor}
                </strong>
              ) : p.tipo === 'resposta' ? (
                <em key={i} className="rounded bg-primary/10 px-1 text-primary">
                  [{p.valor}]
                </em>
              ) : (
                <span key={i}>{p.valor}</span>
              )
            )}
          </p>
        </div>
      )}

      <div className="flex items-start justify-between gap-3 text-xs text-muted-foreground">
        <p>{paraQueServe}</p>
        {pertoDoLimite && (
          <span className="shrink-0 tabular-nums">
            {valor.length}/{max}
          </span>
        )}
      </div>
    </div>
  );
}
