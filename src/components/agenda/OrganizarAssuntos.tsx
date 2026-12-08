'use client';

import { useEffect, useState } from 'react';
import { Check, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useAlterarCategoria, type Categoria, type RegraDaTela } from '@/hooks/useAgenda';
import { corDaCategoria } from './visual';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  categorias: Categoria[];
  regras: RegraDaTela[];
}

/**
 * Organizar assuntos (v1.104): renomear qualquer assunto, inclusive os de
 * fábrica (ex.: "Valor de Entrada" -> "Entrada do almoço e jantar"), criar
 * novos e apagar os próprios sem regra. Cada assunto tem uma resposta por dia.
 */
export function OrganizarAssuntos({ aberto, onFechar, categorias, regras }: Props) {
  const alterar = useAlterarCategoria();
  const [editando, setEditando] = useState<string | null>(null);
  const [nome, setNome] = useState('');
  const [novo, setNovo] = useState('');
  const [apagando, setApagando] = useState<string | null>(null);

  useEffect(() => {
    if (!aberto) return;
    setEditando(null);
    setNovo('');
    setApagando(null);
  }, [aberto]);

  const usos = (chave: string) => regras.filter((r) => r.categoria === chave && !r.vencida).length;
  const erro = (e: unknown, padrao: string) => toast.error(e instanceof Error ? e.message : padrao);

  const renomear = (chave: string) => {
    const n = nome.trim();
    if (n.length < 2) return;
    alterar.mutate(
      { acao: 'renomear', chave, nome: n },
      {
        onSuccess: () => {
          toast.success('Assunto renomeado');
          setEditando(null);
        },
        onError: (e) => erro(e, 'Não foi possível renomear.'),
      }
    );
  };

  const apagar = (chave: string) =>
    alterar.mutate(
      { acao: 'apagar', chave },
      {
        onSuccess: () => {
          toast.success('Assunto apagado');
          setApagando(null);
        },
        onError: (e) => erro(e, 'Não foi possível apagar.'),
      }
    );

  const criar = () => {
    const n = novo.trim();
    if (n.length < 2) return;
    alterar.mutate(
      { acao: 'criar', nome: n },
      {
        onSuccess: () => {
          toast.success('Assunto criado');
          setNovo('');
        },
        onError: (e) => erro(e, 'Não foi possível criar.'),
      }
    );
  };

  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && onFechar()}>
      <DialogContent className="max-h-[92vh] gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <DialogHeader className="space-y-1 border-b px-6 py-5 text-left">
          <DialogTitle className="text-xl">Organizar assuntos</DialogTitle>
          <DialogDescription>
            Cada assunto tem uma resposta por dia. Dois valores no mesmo dia (ex.: entrada do almoço e do brunch)? Use dois assuntos.
          </DialogDescription>
        </DialogHeader>

        <ul className="divide-y px-6">
          {categorias.map((c) => {
            const cor = corDaCategoria(c.chave, categorias);
            const qtd = usos(c.chave);
            const ocupado = alterar.isPending;
            return (
              <li key={c.chave} className="flex items-center gap-3 py-3">
                <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', cor.ponto)} aria-hidden />
                {editando === c.chave ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Input
                      autoFocus
                      value={nome}
                      maxLength={40}
                      onChange={(e) => setNome(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') renomear(c.chave);
                        if (e.key === 'Escape') setEditando(null);
                      }}
                      className="h-8"
                      aria-label={`Novo nome de ${c.nome}`}
                    />
                    <Button size="icon" className="h-8 w-8 shrink-0" onClick={() => renomear(c.chave)} disabled={ocupado || nome.trim().length < 2} aria-label="Salvar nome">
                      {ocupado ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={() => setEditando(null)} aria-label="Cancelar">
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{c.nome}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.padrao ? 'De fábrica · ' : ''}
                        {qtd === 0 ? 'nenhuma regra' : qtd === 1 ? '1 regra' : `${qtd} regras`}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 shrink-0 text-muted-foreground"
                      onClick={() => {
                        setEditando(c.chave);
                        setNome(c.nome);
                        setApagando(null);
                      }}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Renomear
                    </Button>
                    {!c.padrao &&
                      (apagando === c.chave ? (
                        <Button variant="destructive" size="sm" className="h-8 shrink-0" onClick={() => apagar(c.chave)} disabled={ocupado}>
                          Confirmar
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                          onClick={() => setApagando(c.chave)}
                          disabled={qtd > 0}
                          title={qtd > 0 ? 'Tem regras: mude o assunto delas ou remova antes' : 'Apagar assunto'}
                          aria-label={`Apagar ${c.nome}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      ))}
                  </>
                )}
              </li>
            );
          })}
        </ul>

        <div className="space-y-2 border-t px-6 py-4">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Novo assunto</p>
          <div className="flex gap-2">
            <Input
              value={novo}
              maxLength={40}
              onChange={(e) => setNovo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') criar();
              }}
              placeholder="Ex.: Entrada do brunch"
              className="h-9"
              aria-label="Nome do novo assunto"
            />
            <Button className="h-9 shrink-0" onClick={criar} disabled={alterar.isPending || novo.trim().length < 2}>
              <Plus className="mr-1.5 h-4 w-4" />
              Criar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Os de fábrica não podem ser apagados, só renomeados. A IA usa o nome do assunto para montar a frase.</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
