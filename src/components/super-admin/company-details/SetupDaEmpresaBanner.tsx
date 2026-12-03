'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, AlertCircle, XCircle, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useSetupChecklist } from '@/hooks/useSetupChecklist';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api/client';
import { cn } from '@/lib/utils';

function StatusIcon({ status }: { status: 'red' | 'yellow' | 'green' }) {
  if (status === 'green') return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />;
  if (status === 'yellow') return <AlertCircle className="h-4 w-4 shrink-0 text-yellow-500" />;
  return <XCircle className="h-4 w-4 shrink-0 text-red-500" />;
}

interface Props {
  companyId: string;
}

/**
 * Setup da empresa no topo de Detalhes (antes ficava na página "Configurações
 * de IA"). Mesma lista e mesmo "Marcar como concluído" (PATCH
 * /api/company-settings com setup_completed), agora junto do atalho para o
 * setup guiado. Só aparece enquanto o setup não foi concluído.
 */
export function SetupDaEmpresaBanner({ companyId }: Props) {
  const [aberto, setAberto] = useState(false);
  const [concluindo, setConcluindo] = useState(false);
  const { items, completedCount, totalCount, allRequiredDone } = useSetupChecklist(companyId);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const percentual = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const tudoPronto = totalCount > 0 && completedCount === totalCount;
  const obrigatorios = items.filter((i) => i.category === 'red');
  const recomendados = items.filter((i) => i.category === 'yellow');

  const marcarConcluido = async () => {
    setConcluindo(true);
    try {
      const res = await apiFetch('/api/company-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, settings: { setup_completed: true } }),
      });
      if (!res.ok) throw new Error('Falha');
      queryClient.invalidateQueries({ queryKey: ['company', companyId] });
      queryClient.invalidateQueries({ queryKey: ['companies'] });
      toast({ title: 'Setup marcado como concluído!' });
    } catch {
      toast({ title: 'Não foi possível concluir o setup', description: 'Tente de novo em instantes.', variant: 'destructive' });
    } finally {
      setConcluindo(false);
    }
  };

  const estilo = tudoPronto
    ? 'border-emerald-500/50 bg-emerald-500/10'
    : allRequiredDone
      ? 'border-yellow-500/50 bg-yellow-500/10'
      : 'border-red-500/50 bg-red-500/10';

  return (
    <Collapsible open={aberto} onOpenChange={setAberto}>
      <div className={cn('rounded-lg border p-4', estilo)}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-3 text-left">
            {tudoPronto ? (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertTriangle
                className={cn(
                  'h-5 w-5 shrink-0',
                  allRequiredDone ? 'text-yellow-600 dark:text-yellow-400' : 'text-red-600 dark:text-red-400'
                )}
              />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                O setup desta empresa não foi concluído: {completedCount}/{totalCount}{' '}
                <span className="font-normal text-muted-foreground">({percentual}%)</span>
              </p>
              <Progress value={percentual} className="mt-2 h-2" />
            </div>
            <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform', aberto && 'rotate-180')} />
          </CollapsibleTrigger>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href={`/super-admin/companies/${companyId}/setup`}>Abrir o setup guiado</Link>
            </Button>
            {tudoPronto && (
              <Button size="sm" onClick={marcarConcluido} disabled={concluindo}>
                {concluindo ? 'Concluindo...' : 'Marcar como concluído'}
              </Button>
            )}
          </div>
        </div>

        <CollapsibleContent>
          <div className="mt-4 space-y-3">
            {[
              { titulo: 'Obrigatórios', cor: 'text-red-600 dark:text-red-400', lista: obrigatorios },
              { titulo: 'Recomendados', cor: 'text-yellow-600 dark:text-yellow-400', lista: recomendados },
            ].map((grupo) =>
              grupo.lista.length > 0 ? (
                <div key={grupo.titulo}>
                  <p className={cn('mb-1.5 text-xs font-semibold uppercase tracking-wider', grupo.cor)}>{grupo.titulo}</p>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                    {grupo.lista.map((item) => (
                      <div key={item.id} className="flex items-center gap-1.5 rounded bg-background/50 px-2 py-1 text-xs">
                        <StatusIcon status={item.status} />
                        <span className={item.status === 'green' ? 'text-muted-foreground' : 'font-medium'}>{item.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
