"use client";

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Loader2, Sparkles, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  LIMITE_PERGUNTA,
  LIMITE_RESPOSTA,
  MAX_ITENS_IMPORTACAO,
  itemValido,
  itensDoCsv,
  type ItemImportado,
} from './importarFaq';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companyId: string;
  /** Posição da próxima pergunta (a importada entra no fim da lista). */
  proximaPosicao: number;
}

const MAX_TEXTO = 20_000;

type Aba = 'csv' | 'texto';

/**
 * Importar para a base de conhecimento (empresa Comercial): planilha CSV
 * (pergunta;resposta) ou texto colado (a IA sugere perguntas e respostas).
 * Tudo cai numa prévia editável; só "Salvar" grava, uma por uma, pela API de
 * FAQ de sempre (que já indexa na busca da IA).
 */
export function ImportarFAQDialog({ open, onOpenChange, companyId, proximaPosicao }: Props) {
  const queryClient = useQueryClient();
  const arquivoRef = useRef<HTMLInputElement>(null);
  const [aba, setAba] = useState<Aba>('csv');
  const [csv, setCsv] = useState('');
  const [texto, setTexto] = useState('');
  const [itens, setItens] = useState<ItemImportado[]>([]);
  const [lendoTexto, setLendoTexto] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [progresso, setProgresso] = useState(0);

  const validos = itens.filter(itemValido);

  const limpar = () => {
    setCsv('');
    setTexto('');
    setItens([]);
    setProgresso(0);
    if (arquivoRef.current) arquivoRef.current.value = '';
  };

  const fechar = (aberto: boolean) => {
    if (salvando) return;
    if (!aberto) limpar();
    onOpenChange(aberto);
  };

  const adicionar = (novos: ItemImportado[]) => {
    setItens((atuais) => {
      const juntos = [...atuais, ...novos];
      if (juntos.length > MAX_ITENS_IMPORTACAO) {
        toast.warning(`Cada importação aceita até ${MAX_ITENS_IMPORTACAO} perguntas: o resto ficou de fora.`);
      }
      return juntos.slice(0, MAX_ITENS_IMPORTACAO);
    });
  };

  const lerPlanilha = (conteudo: string) => {
    const { itens: lidos, ignoradas } = itensDoCsv(conteudo);
    if (!lidos.length) {
      toast.error('Não encontrei perguntas e respostas. Use duas colunas: pergunta e resposta.');
      return;
    }
    adicionar(lidos);
    toast.success(
      `${lidos.length} pergunta${lidos.length === 1 ? '' : 's'} na prévia${ignoradas ? ` (${ignoradas} linha${ignoradas === 1 ? '' : 's'} sem pergunta ou resposta ficaram de fora)` : ''}.`
    );
  };

  const escolherArquivo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    if (!arquivo) return;
    if (arquivo.size > 2 * 1024 * 1024) {
      toast.error('Arquivo grande demais (máximo 2 MB).');
      return;
    }
    const leitor = new FileReader();
    leitor.onload = () => {
      const conteudo = typeof leitor.result === 'string' ? leitor.result : '';
      setCsv(conteudo);
      lerPlanilha(conteudo);
    };
    leitor.onerror = () => toast.error('Não consegui ler o arquivo.');
    leitor.readAsText(arquivo, 'utf-8');
  };

  const lerTexto = async () => {
    setLendoTexto(true);
    try {
      const res = await apiFetch('/api/faqs/importar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modo: 'texto', texto }),
      });
      const corpo: { itens?: ItemImportado[]; error?: string } = await res.json().catch(() => ({}));
      if (!res.ok || !corpo.itens) {
        toast.error(corpo.error || 'Não consegui ler o texto agora.');
        return;
      }
      adicionar(corpo.itens);
      toast.success(`A IA sugeriu ${corpo.itens.length} pergunta${corpo.itens.length === 1 ? '' : 's'}. Revise antes de salvar.`);
    } catch {
      toast.error('Não consegui ler o texto agora.');
    } finally {
      setLendoTexto(false);
    }
  };

  const editar = (i: number, campo: keyof ItemImportado, valor: string) => {
    setItens((atuais) => atuais.map((item, j) => (j === i ? { ...item, [campo]: valor } : item)));
  };

  const remover = (i: number) => setItens((atuais) => atuais.filter((_, j) => j !== i));

  const salvar = async () => {
    if (!validos.length) return;
    setSalvando(true);
    setProgresso(0);
    let gravadas = 0;
    let falhas = 0;
    for (let i = 0; i < validos.length; i++) {
      const item = validos[i];
      try {
        const res = await apiFetch('/api/faqs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyId,
            question: item.pergunta.trim(),
            answer: item.resposta.trim(),
            keywords: null,
            category: null,
            orderPosition: proximaPosicao + i,
          }),
        });
        if (res.ok) gravadas++;
        else falhas++;
      } catch {
        falhas++;
      }
      setProgresso(i + 1);
    }
    await queryClient.invalidateQueries({ queryKey: ['company-faqs', companyId] });
    setSalvando(false);
    if (falhas) {
      toast.error(`${gravadas} salva${gravadas === 1 ? '' : 's'} e ${falhas} com erro. Confira a lista e tente as que faltaram.`);
    } else {
      toast.success(`${gravadas} pergunta${gravadas === 1 ? '' : 's'} salva${gravadas === 1 ? '' : 's'} na base de conhecimento.`);
    }
    limpar();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={fechar}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 p-0">
        <DialogHeader className="space-y-1 border-b px-6 py-4 text-left">
          <DialogTitle>Importar para a base de conhecimento</DialogTitle>
          <DialogDescription>
            Traga as perguntas de uma planilha ou de um texto. Nada é salvo antes da sua revisão.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <Tabs value={aba} onValueChange={(v) => setAba(v === 'texto' ? 'texto' : 'csv')}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="csv" className="gap-2">
                <FileSpreadsheet className="h-4 w-4" />
                Planilha CSV
              </TabsTrigger>
              <TabsTrigger value="texto" className="gap-2">
                <Sparkles className="h-4 w-4" />
                Colar texto
              </TabsTrigger>
            </TabsList>

            <TabsContent value="csv" className="space-y-3 pt-3">
              <p className="text-sm text-muted-foreground">
                Duas colunas: pergunta e resposta (separadas por ponto e vírgula, vírgula ou tab). O cabeçalho é opcional.
                No Excel ou no Google Planilhas, salve como <span className="font-medium text-foreground">CSV UTF-8</span>.
              </p>
              <input ref={arquivoRef} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={escolherArquivo} />
              <Button type="button" variant="outline" onClick={() => arquivoRef.current?.click()} disabled={salvando}>
                <Upload className="mr-2 h-4 w-4" />
                Escolher arquivo CSV
              </Button>
              <div className="space-y-2">
                <Label htmlFor="faq-csv">Ou cole o conteúdo da planilha</Label>
                <Textarea
                  id="faq-csv"
                  rows={5}
                  placeholder={'pergunta;resposta\nVocês atendem empresas?;Sim, atendemos empresas de todos os portes.'}
                  value={csv}
                  onChange={(e) => setCsv(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button type="button" variant="secondary" onClick={() => lerPlanilha(csv)} disabled={!csv.trim() || salvando}>
                  Ler planilha
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="texto" className="space-y-3 pt-3">
              <p className="text-sm text-muted-foreground">
                Cole o material da empresa (apresentação, página do site, tabela de planos). A IA sugere as perguntas e
                respostas só com o que está no texto; você revisa antes de salvar.
              </p>
              <Textarea
                rows={8}
                maxLength={MAX_TEXTO}
                placeholder="Cole aqui o texto..."
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {texto.length.toLocaleString('pt-BR')}/{MAX_TEXTO.toLocaleString('pt-BR')}
                </span>
                <Button type="button" onClick={lerTexto} disabled={texto.trim().length < 30 || lendoTexto || salvando}>
                  {lendoTexto ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
                  {lendoTexto ? 'Lendo o texto...' : 'Sugerir perguntas'}
                </Button>
              </div>
            </TabsContent>
          </Tabs>

          {itens.length > 0 && (
            <section className="space-y-3 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Prévia: {itens.length} pergunta{itens.length === 1 ? '' : 's'}
                </h3>
                <Button type="button" variant="ghost" size="sm" onClick={() => setItens([])} disabled={salvando}>
                  Limpar prévia
                </Button>
              </div>
              <ul className="space-y-3">
                {itens.map((item, i) => (
                  <li key={i} className="space-y-2 rounded-lg border p-3">
                    <div className="flex items-start gap-2">
                      <div className="flex-1 space-y-2">
                        <Label htmlFor={`faq-p-${i}`} className="sr-only">
                          Pergunta {i + 1}
                        </Label>
                        <Textarea
                          id={`faq-p-${i}`}
                          rows={1}
                          maxLength={LIMITE_PERGUNTA}
                          value={item.pergunta}
                          onChange={(e) => editar(i, 'pergunta', e.target.value)}
                          className="min-h-0 font-medium"
                        />
                        <Label htmlFor={`faq-r-${i}`} className="sr-only">
                          Resposta {i + 1}
                        </Label>
                        <Textarea
                          id={`faq-r-${i}`}
                          rows={3}
                          maxLength={LIMITE_RESPOSTA}
                          value={item.resposta}
                          onChange={(e) => editar(i, 'resposta', e.target.value)}
                          className="text-sm"
                        />
                        {!itemValido(item) && (
                          <p className="text-xs text-destructive">Preencha a pergunta (3+ letras) e a resposta, ou remova.</p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => remover(i)}
                        disabled={salvando}
                        aria-label={`Remover a pergunta ${i + 1}`}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <DialogFooter className="border-t px-6 py-3">
          <Button type="button" variant="outline" onClick={() => fechar(false)} disabled={salvando}>
            Cancelar
          </Button>
          <Button type="button" onClick={salvar} disabled={!validos.length || salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {salvando
              ? `Salvando ${progresso}/${validos.length}...`
              : `Salvar ${validos.length} pergunta${validos.length === 1 ? '' : 's'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
