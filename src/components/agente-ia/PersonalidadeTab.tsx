'use client';

import { useEffect, useMemo } from 'react';
import { Ban, Briefcase, Loader2, MessageCircle, NotebookPen, Plus, Quote, Ruler, Save, Smile, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAIConfigurations } from '@/hooks/useAIConfigurations';
import { useTipoNegocio } from '@/hooks/useTipoNegocio';
import {
  EMOJIS,
  ENERGIA,
  FECHAR_COM_PERGUNTA,
  FORMALIDADE,
  INSISTENCIA,
  LIMITES,
  MENSAGENS,
  NOME_DO_CLIENTE,
  POSTURA,
  TAMANHO,
  TRATAMENTO,
  jeitoDeHoje,
  lerPersonalidade,
  limparPersonalidade,
  personalidadeSchema,
  type Opcao,
  type Personalidade,
} from '@/lib/personalidade';
import { AvisoDeDataNoTexto } from '@/components/agenda/AvisoDeDataNoTexto';
import { useSyncedDraft } from './useSyncedDraft';

interface Props {
  companyId: string;
  agentId: string;
  onDirtyChange?: (dirty: boolean) => void;
}

/** "auto" = não definir (fica como hoje). O Select não aceita valor vazio. */
const AUTO = 'auto';

interface Exemplo {
  cliente: string;
  resposta: string;
}

/** Valores da tela, como texto (o Select trabalha com texto). */
interface Draft {
  formalidade: string;
  energia: string;
  tratamento: string;
  nomeDoCliente: string;
  tamanho: string;
  mensagens: string;
  fecharComPergunta: string;
  emojis: string;
  emojisDaMarca: string;
  proibidas: string;
  expressoes: string;
  exemplos: Exemplo[];
  postura: string;
  insistencia: string;
  observacoes: string;
}

const VAZIO: Draft = {
  formalidade: AUTO,
  energia: AUTO,
  tratamento: AUTO,
  nomeDoCliente: AUTO,
  tamanho: AUTO,
  mensagens: AUTO,
  fecharComPergunta: AUTO,
  emojis: AUTO,
  emojisDaMarca: '',
  proibidas: '',
  expressoes: '',
  exemplos: [],
  postura: AUTO,
  insistencia: AUTO,
  observacoes: '',
};

const texto = (v: string | number | undefined) => (v === undefined ? AUTO : String(v));

function doServidor(bruto: unknown): Draft {
  const p = lerPersonalidade(bruto);
  if (!p) return VAZIO;
  return {
    formalidade: texto(p.formalidade),
    energia: texto(p.energia),
    tratamento: texto(p.tratamento),
    nomeDoCliente: texto(p.nomeDoCliente),
    tamanho: texto(p.tamanho),
    mensagens: texto(p.mensagens),
    fecharComPergunta: texto(p.fecharComPergunta),
    emojis: texto(p.emojis),
    emojisDaMarca: p.emojisDaMarca ?? '',
    proibidas: (p.proibidas ?? []).join('\n'),
    expressoes: (p.expressoes ?? []).join('\n'),
    exemplos: p.exemplos ?? [],
    postura: texto(p.postura),
    insistencia: texto(p.insistencia),
    observacoes: p.observacoes ?? '',
  };
}

/** Valor do Select de volta ao tipo da opção (número ou texto); "auto" some. */
function daOpcao<T extends string | number>(opcoes: Opcao<T>[], v: string): T | undefined {
  if (v === AUTO) return undefined;
  return opcoes.find((o) => String(o.value) === v)?.value;
}

function linhas(texto: string): string[] {
  return [...new Set(texto.split('\n').map((l) => l.trim()).filter(Boolean))];
}

function paraPersonalidade(d: Draft): Personalidade {
  return limparPersonalidade({
    formalidade: daOpcao(FORMALIDADE, d.formalidade),
    energia: daOpcao(ENERGIA, d.energia),
    tratamento: daOpcao(TRATAMENTO, d.tratamento),
    nomeDoCliente: daOpcao(NOME_DO_CLIENTE, d.nomeDoCliente),
    tamanho: daOpcao(TAMANHO, d.tamanho),
    mensagens: daOpcao(MENSAGENS, d.mensagens),
    fecharComPergunta: daOpcao(FECHAR_COM_PERGUNTA, d.fecharComPergunta),
    emojis: daOpcao(EMOJIS, d.emojis),
    emojisDaMarca: d.emojisDaMarca.trim() || undefined,
    proibidas: linhas(d.proibidas),
    expressoes: linhas(d.expressoes),
    exemplos: d.exemplos.map((e) => ({ cliente: e.cliente.trim(), resposta: e.resposta.trim() })),
    postura: daOpcao(POSTURA, d.postura),
    insistencia: daOpcao(INSISTENCIA, d.insistencia),
    observacoes: d.observacoes.trim() || undefined,
  });
}

/** O que está errado, em uma frase para a pessoa (null = pode salvar). */
function problemaAoSalvar(d: Draft): string | null {
  const proibidas = linhas(d.proibidas);
  if (proibidas.length > LIMITES.proibidas.itens) return `Palavras proibidas: no máximo ${LIMITES.proibidas.itens}.`;
  if (proibidas.some((p) => p.length > LIMITES.proibidas.caracteres))
    return `Cada palavra proibida pode ter até ${LIMITES.proibidas.caracteres} caracteres.`;
  const expressoes = linhas(d.expressoes);
  if (expressoes.length > LIMITES.expressoes.itens) return `Expressões da casa: no máximo ${LIMITES.expressoes.itens}.`;
  if (expressoes.some((p) => p.length > LIMITES.expressoes.caracteres))
    return `Cada expressão pode ter até ${LIMITES.expressoes.caracteres} caracteres.`;
  const meioPreenchido = d.exemplos.findIndex((e) => !!e.cliente.trim() !== !!e.resposta.trim());
  if (meioPreenchido >= 0) return `Exemplo ${meioPreenchido + 1}: preencha a mensagem do cliente e a resposta.`;
  if (d.observacoes.trim().length > LIMITES.observacoes) return `Observações: no máximo ${LIMITES.observacoes} caracteres.`;
  return null;
}

interface EscolhaProps<T extends string | number> {
  id: string;
  rotulo: string;
  descricao?: string;
  opcoes: Opcao<T>[];
  valor: string;
  onChange: (v: string) => void;
  semEscolha?: string;
}

function Escolha<T extends string | number>({ id, rotulo, descricao, opcoes, valor, onChange, semEscolha }: EscolhaProps<T>) {
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-center sm:gap-6">
      <div className="space-y-0.5">
        <Label htmlFor={id}>{rotulo}</Label>
        {descricao && <p className="text-sm text-muted-foreground">{descricao}</p>}
      </div>
      <Select value={valor} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO}>
            <span className="text-muted-foreground">{semEscolha ?? 'Não definir (como hoje)'}</span>
          </SelectItem>
          {opcoes.map((o) => (
            <SelectItem key={String(o.value)} value={String(o.value)}>
              {o.label}
              {o.dica && <span className="ml-1.5 text-xs text-muted-foreground">· {o.dica}</span>}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Agente de IA › Personalidade (v1.93).
 *
 * Cada escolha vira uma frase no prompt (veja em "Ver o que a IA recebe") e
 * vale por cima do tom escrito na aba Prompt. "Não definir" deixa como está
 * hoje: com tudo em "Não definir", o prompt é exatamente o de antes.
 */
export function PersonalidadeTab({ companyId, agentId, onDirtyChange }: Props) {
  const { configurations, isLoading, updateConfiguration, isUpdating } = useAIConfigurations({ companyId, agentId });
  const config = configurations?.[0];
  const { comercial } = useTipoNegocio();

  const bruto = (config?.behavior_settings as Record<string, unknown> | undefined)?.personalidade;
  const server = useMemo(() => doServidor(bruto), [bruto]);
  const [draft, setDraft, alterado] = useSyncedDraft<Draft>(server);

  useEffect(() => {
    onDirtyChange?.(alterado);
  }, [alterado, onDirtyChange]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const usarEmojisHoje = config?.behavior_settings?.use_emojis !== false;
  // v1.105: o tom e o tamanho escolhidos na aba Prompt (modo simples) continuam
  // valendo como estão; aqui aparecem como "Como hoje".
  const hoje = useMemo(() => jeitoDeHoje(config?.prompts), [config?.prompts]);

  const salvar = () => {
    if (!config) return;
    const problema = problemaAoSalvar(draft);
    if (problema) {
      toast.error(problema);
      return;
    }
    const personalidade = paraPersonalidade(draft);
    if (!personalidadeSchema.safeParse(personalidade).success) {
      toast.error('Alguma escolha ficou inválida. Confira os campos e tente de novo.');
      return;
    }
    const vazia = Object.keys(personalidade).length === 0;
    const behavior_settings = {
      ...config.behavior_settings,
      // Sem escolha nenhuma: a chave sai (o prompt volta a ser exatamente o de antes).
      personalidade: vazia ? undefined : personalidade,
      // Emoji escolhido aqui: o "Usar emojis" antigo acompanha (n8n e telas antigas).
      ...(personalidade.emojis ? { use_emojis: personalidade.emojis !== 'nunca' } : {}),
    };
    updateConfiguration({ id: config.id, updates: { behavior_settings } });
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (!config) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          A IA ainda não foi preparada para esta conexão. Fale com o suporte.
        </CardContent>
      </Card>
    );
  }

  const peloN8n = config.engine !== 'maestro';

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Sparkles className="h-5 w-5 text-primary" />
            Personalidade da IA
          </CardTitle>
          <CardDescription>
            Todo o jeito de falar da IA fica aqui: tom, tamanho das respostas, emojis, palavras e exemplos. O que você
            escolher vale por cima do que estiver escrito na aba Prompt. &quot;Não definir&quot; deixa como está hoje. Depois de
            salvar, confira em Testar a IA.
          </CardDescription>
        </CardHeader>
        {peloN8n && (
          <CardContent className="pt-0">
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
              Este WhatsApp responde pelo <strong>n8n</strong>, que monta o próprio prompt no fluxo: estas escolhas valem
              quando a IA da plataforma estiver atendendo.
            </p>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageCircle className="h-5 w-5 text-primary" />
            Jeito de falar
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {hoje && !peloN8n && (
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
              O tom de voz e o tamanho das respostas que ficavam na aba Prompt agora são ajustados aqui. &quot;Como hoje&quot; é o
              que a IA já usa: tom <strong className="text-foreground">{hoje.tom.rotulo}</strong> e respostas{' '}
              <strong className="text-foreground">{hoje.resposta.rotulo}</strong>. Escolha outra opção só se quiser mudar.
            </p>
          )}
          <Escolha
            id="p-formalidade"
            rotulo="Tom de voz (formalidade)"
            opcoes={FORMALIDADE}
            valor={draft.formalidade}
            onChange={(v) => set({ formalidade: v })}
            semEscolha={hoje ? `Como hoje: ${hoje.tom.rotulo} (${hoje.tom.dica.toLowerCase()})` : undefined}
          />
          <Escolha
            id="p-energia"
            rotulo="Energia"
            descricao="Quanto entusiasmo e exclamação."
            opcoes={ENERGIA}
            valor={draft.energia}
            onChange={(v) => set({ energia: v })}
            semEscolha={hoje ? `Como hoje: segue o tom ${hoje.tom.rotulo}` : undefined}
          />
          <Escolha id="p-tratamento" rotulo="Como tratar o cliente" opcoes={TRATAMENTO} valor={draft.tratamento} onChange={(v) => set({ tratamento: v })} />
          <Escolha
            id="p-nome"
            rotulo="Chamar pelo nome"
            descricao="Quando a IA usa o primeiro nome do cliente."
            opcoes={NOME_DO_CLIENTE}
            valor={draft.nomeDoCliente}
            onChange={(v) => set({ nomeDoCliente: v })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Ruler className="h-5 w-5 text-primary" />
            Tamanho e ritmo
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <Escolha
            id="p-tamanho"
            rotulo="Tamanho das respostas"
            opcoes={TAMANHO}
            valor={draft.tamanho}
            onChange={(v) => set({ tamanho: v })}
            semEscolha={hoje ? `Como hoje: ${hoje.resposta.rotulo} (${hoje.resposta.dica.toLowerCase()})` : undefined}
          />
          <Escolha
            id="p-mensagens"
            rotulo="Mensagens por resposta"
            descricao="O sistema garante o máximo: o que passar vai junto na última mensagem."
            opcoes={MENSAGENS}
            valor={draft.mensagens}
            onChange={(v) => set({ mensagens: v })}
            semEscolha="Não definir (até 3, como hoje)"
          />
          <Escolha
            id="p-pergunta"
            rotulo="Terminar com pergunta"
            descricao="Se a IA fecha a resposta puxando o próximo passo."
            opcoes={FECHAR_COM_PERGUNTA}
            valor={draft.fecharComPergunta}
            onChange={(v) => set({ fecharComPergunta: v })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Smile className="h-5 w-5 text-primary" />
            Emojis
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <Escolha
            id="p-emojis"
            rotulo="Quantos emojis"
            descricao={'"Nunca" e "No máximo 1" são garantidos pelo sistema, inclusive na saudação.'}
            opcoes={EMOJIS}
            valor={draft.emojis}
            onChange={(v) => set({ emojis: v })}
            semEscolha={`Não definir (como hoje: ${usarEmojisHoje ? 'com moderação' : 'sem emojis'})`}
          />
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-center sm:gap-6">
            <div className="space-y-0.5">
              <Label htmlFor="p-emojis-marca">Emojis da marca</Label>
              <p className="text-sm text-muted-foreground">Os que a IA prefere quando usar emoji.</p>
            </div>
            <Input
              id="p-emojis-marca"
              placeholder="Ex.: 🧡 ✨"
              maxLength={LIMITES.emojisDaMarca}
              value={draft.emojisDaMarca}
              disabled={draft.emojis === 'nunca'}
              onChange={(e) => set({ emojisDaMarca: e.target.value })}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Ban className="h-5 w-5 text-primary" />
            Palavras
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="p-proibidas">Nunca usar</Label>
            <Textarea
              id="p-proibidas"
              rows={5}
              placeholder={'memorável\nprezado cliente\nincrível'}
              value={draft.proibidas}
              onChange={(e) => set({ proibidas: e.target.value })}
            />
            <p className="text-sm text-muted-foreground">
              Uma por linha. Se a IA usar, ela refaz a resposta; se insistir, o sistema tira a palavra. Escreva cada forma que
              não quer (ex.: &quot;memorável&quot; e &quot;memoráveis&quot;).
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-expressoes">Expressões da casa</Label>
            <Textarea
              id="p-expressoes"
              rows={5}
              placeholder={'Perfeito!\nCom certeza\nVai ser um prazer te receber'}
              value={draft.expressoes}
              onChange={(e) => set({ expressoes: e.target.value })}
            />
            <p className="text-sm text-muted-foreground">Uma por linha. A IA usa quando couber, sem repetir em toda mensagem.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Quote className="h-5 w-5 text-primary" />
            Exemplos: responda assim
          </CardTitle>
          <CardDescription>
            O ajuste mais forte: a IA imita o jeito dos exemplos (tamanho, tom, palavras). Preço, horário e condições
            continuam vindo da base de conhecimento, nunca do exemplo.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {draft.exemplos.map((e, i) => (
            <div key={i} className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Exemplo {i + 1}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={`Remover exemplo ${i + 1}`}
                  onClick={() => set({ exemplos: draft.exemplos.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`p-ex-cliente-${i}`} className="text-xs text-muted-foreground">
                  O cliente escreve
                </Label>
                <Textarea
                  id={`p-ex-cliente-${i}`}
                  rows={2}
                  maxLength={LIMITES.exemplos.cliente}
                  value={e.cliente}
                  onChange={(ev) => set({ exemplos: draft.exemplos.map((x, j) => (j === i ? { ...x, cliente: ev.target.value } : x)) })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`p-ex-resposta-${i}`} className="text-xs text-muted-foreground">
                  A IA responde assim
                </Label>
                <Textarea
                  id={`p-ex-resposta-${i}`}
                  rows={3}
                  maxLength={LIMITES.exemplos.resposta}
                  value={e.resposta}
                  onChange={(ev) => set({ exemplos: draft.exemplos.map((x, j) => (j === i ? { ...x, resposta: ev.target.value } : x)) })}
                />
              </div>
            </div>
          ))}
          {draft.exemplos.length < LIMITES.exemplos.itens && (
            <Button variant="outline" onClick={() => set({ exemplos: [...draft.exemplos, { cliente: '', resposta: '' }] })}>
              <Plus className="mr-2 h-4 w-4" />
              Adicionar exemplo
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <NotebookPen className="h-5 w-5 text-primary" />
            Observações (opcional)
          </CardTitle>
          <CardDescription>
            Algo do jeito de falar que não está nas opções acima. Preço, horário, regras e informações da casa ficam na
            base de conhecimento.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Textarea
            id="p-observacoes"
            aria-label="Observações sobre o jeito de falar"
            rows={4}
            maxLength={LIMITES.observacoes}
            placeholder={'Ex.: Fale "a gente" em vez de "nós". Ao agradecer, use "Imagina!".'}
            value={draft.observacoes}
            onChange={(e) => set({ observacoes: e.target.value })}
          />
          <div className="flex justify-end text-xs text-muted-foreground">
            {draft.observacoes.length > LIMITES.observacoes * 0.8 && (
              <span className="tabular-nums">
                {draft.observacoes.length}/{LIMITES.observacoes}
              </span>
            )}
          </div>
          <AvisoDeDataNoTexto texto={draft.observacoes} oculto={comercial} />
        </CardContent>
      </Card>

      {comercial && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Briefcase className="h-5 w-5 text-primary" />
              Postura de venda
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <Escolha id="p-postura" rotulo="Postura" opcoes={POSTURA} valor={draft.postura} onChange={(v) => set({ postura: v })} />
            <Escolha
              id="p-insistencia"
              rotulo={'Depois de "vou pensar" ou de uma objeção'}
              opcoes={INSISTENCIA}
              valor={draft.insistencia}
              onChange={(v) => set({ insistencia: v })}
            />
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => setDraft(VAZIO)} disabled={isUpdating}>
          Voltar tudo para &quot;Não definir&quot;
        </Button>
        <Button onClick={salvar} disabled={!alterado || isUpdating}>
          {isUpdating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          Salvar personalidade
        </Button>
      </div>
    </div>
  );
}
