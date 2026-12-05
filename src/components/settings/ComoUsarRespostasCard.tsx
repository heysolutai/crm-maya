'use client';

import { Loader2, MessageSquareQuote } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAIConfigurations } from '@/hooks/useAIConfigurations';
import { modoRespostaFaq, type ModoRespostaFaq } from '@/lib/ai-tools/base-conhecimento';

interface Props {
  companyId: string;
  agentId: string;
  comercial: boolean;
}

const OPCOES: { value: ModoRespostaFaq; titulo: string; texto: string }[] = [
  {
    value: 'exata',
    titulo: 'Enviar a resposta como está escrita',
    texto:
      'A IA manda o seu texto exatamente como está aqui. Ela só pode pôr uma frase curta antes, para ligar à pergunta, e a próxima pergunta do atendimento vai numa mensagem separada.',
  },
  {
    value: 'adaptar',
    titulo: 'A IA pode adaptar',
    texto: 'A IA usa as informações daqui e escreve do jeito dela, no tom do agente.',
  },
];

/**
 * "Como a IA usa estas respostas" (v1.92). Vale para o agente deste WhatsApp e
 * só no motor da plataforma (Maestro): no n8n a escolha não teria efeito, então
 * o cartão nem aparece. Sem escolha salva: Comercial envia como está escrita;
 * restaurante continua adaptando (ver modoRespostaFaq).
 */
export function ComoUsarRespostasCard({ companyId, agentId, comercial }: Props) {
  const { configurations, updateConfiguration, isUpdating } = useAIConfigurations({ companyId, agentId });
  const config = configurations?.[0];
  if (!config || config.engine !== 'maestro') return null;

  const tipo = comercial ? 'comercial' : 'restaurante';
  const atual = modoRespostaFaq(config.behavior_settings, tipo);
  const padrao = modoRespostaFaq({}, tipo);

  const mudar = (valor: string) => {
    if (valor !== 'exata' && valor !== 'adaptar') return;
    if (valor === atual) return;
    updateConfiguration({
      id: config.id,
      updates: { behavior_settings: { ...config.behavior_settings, faq_resposta: valor } },
    });
  };

  return (
    <Card className="mb-6">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <MessageSquareQuote className="h-5 w-5 text-primary" />
          Como a IA usa estas respostas
          {isUpdating && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </CardTitle>
        <CardDescription>Vale para a IA deste WhatsApp.</CardDescription>
      </CardHeader>
      <CardContent>
        <RadioGroup value={atual} onValueChange={mudar} disabled={isUpdating} className="gap-3">
          {OPCOES.map((o) => (
            <Label
              key={o.value}
              htmlFor={`faq-resposta-${o.value}`}
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
            >
              <RadioGroupItem id={`faq-resposta-${o.value}`} value={o.value} className="mt-0.5" />
              <span className="space-y-1">
                <span className="block text-sm font-medium">
                  {o.titulo}
                  {o.value === padrao && <span className="ml-2 text-xs font-normal text-muted-foreground">(padrão)</span>}
                </span>
                <span className="block text-sm text-muted-foreground">{o.texto}</span>
              </span>
            </Label>
          ))}
        </RadioGroup>
      </CardContent>
    </Card>
  );
}
