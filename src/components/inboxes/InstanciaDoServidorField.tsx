'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Loader2, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api/client';
import { cn } from '@/lib/utils';

export interface InstanciaDaLista {
  id: string;
  nome: string;
  numero: string | null;
  perfil: string | null;
  conectada: boolean;
  /** Empresa que já usa essa instância no CRM. */
  noCrm: string | null;
}

interface RespostaInstancias {
  disponivel: boolean;
  servidor: string | null;
  instancias: InstanciaDaLista[];
}

/**
 * Instâncias do servidor UazAPI padrão (o do Reserve Maya), só para
 * super-admin (v1.98). `habilitado` = super-admin com o "Usar token existente"
 * aberto: a lista só é pedida nessa hora.
 */
export function useInstanciasDoServidor(habilitado: boolean) {
  return useQuery({
    queryKey: ['uazapi-instancias'],
    queryFn: async (): Promise<RespostaInstancias> => {
      const res = await apiFetch('/api/channels/uazapi/instancias');
      const json = (await res.json().catch(() => null)) as (RespostaInstancias & { error?: string }) | null;
      if (!res.ok) throw new Error(json?.error || 'Não consegui ler as instâncias do servidor.');
      return json ?? { disponivel: false, servidor: null, instancias: [] };
    },
    enabled: habilitado,
    staleTime: 60_000,
  });
}

/** "5541999998888" -> "(41) 99999-8888" */
function telefoneBR(numero: string | null): string {
  if (!numero) return '';
  const d = numero.length >= 12 && numero.startsWith('55') ? numero.slice(2) : numero;
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return numero;
}

const semAcento = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

interface Props {
  instancias: InstanciaDaLista[];
  carregando: boolean;
  erro: string | null;
  value: string | null;
  onChange: (instancia: InstanciaDaLista) => void;
  onAtualizar: () => void;
  onColarToken: () => void;
}

/**
 * Escolha da instância existente pela lista do servidor: o token é buscado
 * pelo CRM na hora de conectar (nada para colar).
 */
export function InstanciaDoServidorField({ instancias, carregando, erro, value, onChange, onAtualizar, onColarToken }: Props) {
  const [busca, setBusca] = useState('');
  const filtradas = useMemo(() => {
    const b = semAcento(busca.trim());
    const digitos = busca.replace(/\D/g, '');
    if (!b) return instancias;
    return instancias.filter(
      (i) =>
        semAcento(`${i.nome} ${i.perfil ?? ''}`).includes(b) || (digitos.length >= 3 && (i.numero ?? '').includes(digitos))
    );
  }, [instancias, busca]);

  return (
    <div className="space-y-2">
      <div className="flex items-end justify-between gap-2">
        <Label htmlFor="instancia-busca">Instância no servidor</Label>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onAtualizar} disabled={carregando}>
          {carregando ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
          Atualizar
        </Button>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="instancia-busca"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar por nome ou número"
          className="pl-8"
          autoComplete="off"
        />
      </div>

      {erro ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{erro}</p>
      ) : carregando && !instancias.length ? (
        <p className="flex items-center gap-2 px-1 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Lendo as instâncias do servidor...
        </p>
      ) : (
        <div role="listbox" aria-label="Instâncias do servidor" className="max-h-60 space-y-1 overflow-y-auto rounded-lg border p-1">
          {filtradas.length === 0 && <p className="px-2 py-3 text-center text-xs text-muted-foreground">Nenhuma instância com essa busca.</p>}
          {filtradas.map((i) => {
            const escolhida = value === i.id;
            return (
              <button
                key={i.id}
                type="button"
                role="option"
                aria-selected={escolhida}
                onClick={() => onChange(i)}
                className={cn(
                  'flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  escolhida ? 'bg-primary/10 ring-1 ring-primary/40' : 'hover:bg-muted/60'
                )}
              >
                <span
                  className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', i.conectada ? 'bg-emerald-500' : 'bg-muted-foreground/40')}
                  title={i.conectada ? 'Conectada' : 'Desconectada'}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{i.perfil || i.nome}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[i.perfil && i.perfil !== i.nome ? i.nome : null, telefoneBR(i.numero), i.conectada ? null : 'desconectada']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {i.noCrm && <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">Já está no CRM: {i.noCrm}</span>}
                </span>
                {escolhida && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        O CRM pega o token da instância no servidor sozinho e aponta o webhook.{' '}
        <button type="button" onClick={onColarToken} className="underline underline-offset-2 hover:text-foreground">
          Colar o token manualmente
        </button>
      </p>
    </div>
  );
}
