'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpenText, ChevronDown, Globe2, Loader2, Building2, Clock } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { apiFetch } from '@/lib/api/client';

type Tipo = 'restaurante_reserve_maya' | 'restaurante' | 'comercial';

interface Resposta {
  tipo: Tipo;
  rotulo: string;
  regras: string;
  ferramentas: string;
  contexto: string;
  origem: { parte: string; escopo: string; onde: string }[];
  tipos: { valor: Tipo; rotulo: string }[];
}

const TIPOS: { valor: Tipo; rotulo: string }[] = [
  { valor: 'restaurante_reserve_maya', rotulo: 'Restaurante com Reserve Maya' },
  { valor: 'restaurante', rotulo: 'Restaurante sem Reserve Maya' },
  { valor: 'comercial', rotulo: 'Comercial (SDR)' },
];

function Bloco({ titulo, subtitulo, texto, aberto: abertoInicial = false }: { titulo: string; subtitulo: string; texto: string; aberto?: boolean }) {
  const [aberto, setAberto] = useState(abertoInicial);
  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        aria-expanded={aberto}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left sm:px-6"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{titulo}</span>
          <span className="block text-sm text-muted-foreground">{subtitulo}</span>
        </span>
        <ChevronDown className={cn('h-5 w-5 shrink-0 text-muted-foreground transition-transform', aberto && 'rotate-180')} aria-hidden />
      </button>
      {aberto && (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap border-t bg-muted/30 px-4 py-4 font-mono text-xs leading-relaxed sm:px-6">
          {texto || '(vazio)'}
        </pre>
      )}
    </Card>
  );
}

const ICONE_ESCOPO: Record<string, typeof Globe2> = {
  Global: Globe2,
  'De cada empresa': Building2,
  'Gerado a cada mensagem': Clock,
};

/**
 * Super-admin › Regras da IA (v1.113): o que a IA da plataforma recebe de
 * forma GLOBAL (igual para todas as empresas do tipo), com o que é de cada
 * empresa marcado [entre colchetes]. Só leitura: as regras globais mudam no
 * código, numa versão nova. Para ver o de uma empresa específica: Agente de
 * IA › Ver o que a IA recebe (ou ver_o_que_a_ia_recebe no Hermes).
 */
export default function RegrasDaIA() {
  const [tipo, setTipo] = useState<Tipo>('restaurante_reserve_maya');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin-regras-da-ia', tipo],
    queryFn: async (): Promise<Resposta> => {
      const res = await apiFetch(`/api/admin/regras-da-ia?tipo=${tipo}`);
      if (!res.ok) throw new Error('Falha');
      return res.json();
    },
  });

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <BookOpenText className="h-6 w-6 text-primary" />
          Regras da IA
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          O que a IA da plataforma recebe em toda conversa, de forma global. O que é de cada empresa aparece [entre colchetes].
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Como o texto da IA é montado</CardTitle>
          <CardDescription>Na ordem em que a IA recebe. Só as partes globais valem igual para todos.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-2.5">
            {(data?.origem ?? []).map((o, i) => {
              const Icone = ICONE_ESCOPO[o.escopo] ?? Globe2;
              return (
                <li key={o.parte} className="flex gap-3 rounded-lg border bg-background p-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{i + 1}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {o.parte}
                      <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 align-middle text-[11px] font-medium text-muted-foreground">
                        <Icone className="h-3 w-3" aria-hidden />
                        {o.escopo}
                      </span>
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{o.onde}</p>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="mt-4 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            As regras globais ficam no código e têm testes: mudam numa versão nova do sistema (peça a mudança e ela vale para todas as
            empresas do tipo). Para ver o texto completo de uma empresa, abra a conexão › Agente de IA › &quot;Ver o que a IA recebe&quot;,
            ou peça ao Hermes (ver_o_que_a_ia_recebe).
          </p>
        </CardContent>
      </Card>

      <div className="inline-flex flex-wrap rounded-lg bg-muted p-1" role="radiogroup" aria-label="Tipo de empresa">
        {TIPOS.map((t) => (
          <button
            key={t.valor}
            type="button"
            role="radio"
            aria-checked={tipo === t.valor}
            onClick={() => setTipo(t.valor)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              tipo === t.valor ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {t.rotulo}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : isError || !data ? (
        <p className="text-sm text-destructive">Não foi possível montar as regras agora.</p>
      ) : (
        <div className="space-y-3">
          <Bloco
            titulo="Como responder (regras de conversa)"
            subtitulo="Global: igual para todas as empresas do tipo."
            texto={data.regras}
            aberto
          />
          <Bloco
            titulo="Ferramentas: quando e como usar (roteiro)"
            subtitulo="Global, com todas as ferramentas do tipo ligadas. Os trechos [entre colchetes] são de cada empresa."
            texto={data.ferramentas}
            aberto
          />
          <Bloco
            titulo="Contexto do atendimento"
            subtitulo="Gerado a cada mensagem (exemplo de hoje, com a cliente Maria)."
            texto={data.contexto}
          />
        </div>
      )}
    </div>
  );
}
