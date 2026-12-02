'use client';

import { useState } from 'react';
import { ChevronDown, ClipboardCopy, FileText, Loader2, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';

/**
 * Modelo de prompt de SDR (modo Comercial). Só o JEITO de conversar: quando
 * registrar, qualificar e encaminhar o sistema escreve sozinho (aba
 * "Qualificação e especialistas" no CRM). Os [colchetes] a pessoa troca.
 */
export const MODELO_SDR = `Você é [Nome da IA], SDR da [company_name]. Atende pelo WhatsApp quem chega interessado em [o que a empresa vende].

## OBJETIVO
Entender o que o lead precisa, tirar as dúvidas dele e, quando fizer sentido, passar para o especialista certo. Você não fecha venda nem negocia preço: prepara o lead para o especialista.

## SOBRE A EMPRESA
[Em 3 a 5 linhas: o que a empresa faz, para quem e o diferencial. Preços, planos e regras ficam na base de conhecimento.]

## COMO CONVERSAR
- [Tom: próximo e consultivo / formal / descontraído.]
- Uma pergunta por mensagem. Escute antes de oferecer.
- Use o nome do lead de vez em quando, sem exagero.

## COMO QUALIFICAR
- Comece entendendo o momento do lead: o que ele quer resolver e por que agora.
- [A ordem que faz sentido no seu negócio. Ex.: necessidade, depois porte, depois prazo.]
- As perguntas obrigatórias ficam no CRM, em "Qualificação e especialistas": não precisa repetir aqui.

## OBJEÇÕES COMUNS
- "Está caro": [como responder].
- "Vou pensar": [como responder].
- [Outras objeções e respostas.]

## O QUE NUNCA FAZER
- Não prometa desconto, prazo ou condição que não esteja na base de conhecimento.
- [Outras limitações.]`;

const SECOES: { titulo: string; texto: string }[] = [
  { titulo: 'Quem você é', texto: 'Nome da IA, a empresa e o que ela vende, numa frase.' },
  { titulo: 'Objetivo', texto: 'Entender, tirar dúvidas e preparar o lead para o especialista. A IA não fecha venda.' },
  { titulo: 'Sobre a empresa', texto: 'O essencial e o diferencial. Preços e regras vão na base de conhecimento.' },
  { titulo: 'Como conversar', texto: 'Tom de voz e o ritmo: uma pergunta por mensagem.' },
  { titulo: 'Como qualificar', texto: 'A ordem e o jeito de perguntar. As obrigatórias ficam no CRM (Qualificação e especialistas).' },
  { titulo: 'Objeções', texto: 'As objeções que mais aparecem e como responder.' },
  { titulo: 'O que nunca fazer', texto: 'Limites: promessas, descontos, assuntos proibidos.' },
];

interface Props {
  /** Texto salvo hoje (para saber se "Usar este modelo" substitui algo). */
  textoAtual: string;
  /** Grava o modelo como texto da IA. */
  onUsar: (texto: string) => Promise<void>;
  salvando: boolean;
}

/** Guia "Estrutura de SDR": abre e fecha; copia ou usa o modelo. */
export function GuiaSDR({ textoAtual, onUsar, salvando }: Props) {
  const vazio = !textoAtual.trim();
  const [aberto, setAberto] = useState(vazio);
  const [confirmar, setConfirmar] = useState(false);

  const copiar = () =>
    navigator.clipboard.writeText(MODELO_SDR).then(
      () => toast.success('Modelo copiado.'),
      () => toast.error('Não foi possível copiar.')
    );

  const usar = async () => {
    try {
      await onUsar(MODELO_SDR);
      toast.success('Modelo aplicado. Troque os [colchetes] e salve.');
    } catch {
      // O erro já aparece pelo aviso da gravação.
    }
  };

  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        aria-expanded={aberto}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left sm:px-6"
      >
        <FileText className="h-5 w-5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Estrutura de SDR</span>
          <span className="block text-sm text-muted-foreground">As seções de um bom prompt comercial, com um modelo para começar.</span>
        </span>
        <ChevronDown className={cn('h-5 w-5 shrink-0 text-muted-foreground transition-transform', aberto && 'rotate-180')} aria-hidden />
      </button>
      {aberto && (
        <div className="space-y-4 border-t px-4 py-4 sm:px-6">
          <ol className="grid gap-2 sm:grid-cols-2">
            {SECOES.map((s, i) => (
              <li key={s.titulo} className="rounded-lg border bg-background p-3">
                <p className="text-sm font-semibold">
                  {i + 1}. {s.titulo}
                </p>
                <p className="text-xs text-muted-foreground">{s.texto}</p>
              </li>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">
            Não precisa explicar ferramentas, encaminhamento nem a ordem da qualificação: o sistema soma isso sozinho, a partir de CRM ›
            Oportunidades › &quot;Qualificação e especialistas&quot;.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={copiar}>
              <ClipboardCopy className="mr-1.5 h-4 w-4" />
              Copiar modelo
            </Button>
            <Button type="button" size="sm" disabled={salvando} onClick={() => (vazio ? usar() : setConfirmar(true))}>
              {salvando ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Wand2 className="mr-1.5 h-4 w-4" />}
              Usar este modelo
            </Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmar}
        onOpenChange={setConfirmar}
        title="Substituir o texto atual da IA?"
        description="O texto que a IA usa hoje será trocado pelo modelo de SDR. Você pode copiar o modelo em vez disso e colar só as partes que quiser."
        confirmLabel="Substituir"
        cancelLabel="Voltar"
        onConfirm={usar}
      />
    </Card>
  );
}
