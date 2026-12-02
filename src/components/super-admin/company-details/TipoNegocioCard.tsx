"use client";

import { useState } from 'react';
import { Briefcase, Loader2, Store, UtensilsCrossed } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/hooks/use-toast';
import { useTipoNegocioAdmin } from '@/hooks/useTipoNegocioAdmin';
import { TIPOS_NEGOCIO, rotuloDoTipo, type TipoNegocio } from '@/lib/tipoNegocio';
import { cn } from '@/lib/utils';

/** As duas opcoes (Restaurante / Comercial), em cartoes. */
export function OpcoesTipoNegocio({
  valor,
  onEscolher,
  desabilitado,
}: {
  valor: TipoNegocio | null;
  onEscolher: (tipo: TipoNegocio) => void;
  desabilitado?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Tipo de negócio" className="grid gap-2 sm:grid-cols-2">
      {TIPOS_NEGOCIO.map((t) => {
        const Icone = t.value === 'comercial' ? Briefcase : UtensilsCrossed;
        const ativo = valor === t.value;
        return (
          <button
            key={t.value}
            type="button"
            role="radio"
            aria-checked={ativo}
            disabled={desabilitado}
            onClick={() => onEscolher(t.value)}
            className={cn(
              'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
              ativo ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border/60 hover:border-primary/40'
            )}
          >
            <Icone className={cn('mt-0.5 h-4 w-4 shrink-0', ativo ? 'text-primary' : 'text-muted-foreground')} />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">{t.label}</span>
              <span className="block text-xs text-muted-foreground">{t.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** O que acontece ao trocar o tipo (o mesmo texto no Super Admin e no assistente). */
export function avisoDaTrocaDeTipo(novo: TipoNegocio, temCards: boolean): string {
  const regras = temCards
    ? 'As regras de encaminhamento ficam como estão, porque a empresa já tem cards no CRM: ajuste-as em CRM › Regras.'
    : `As regras de encaminhamento são trocadas pelas padrão do tipo ${rotuloDoTipo(novo)} (a empresa ainda não tem nenhum card no CRM).`;
  return `As ferramentas nativas da IA voltam ao padrão do tipo ${rotuloDoTipo(novo)}. ${regras}`;
}

/**
 * Super Admin › Empresa › Configurações: tipo de negócio da empresa. Trocar
 * pede confirmação (muda ferramentas nativas e, sem cards, as regras).
 */
export function TipoNegocioCard({ companyId }: { companyId: string }) {
  const { toast } = useToast();
  const { tipo, temCards, carregando, erro, trocar, trocando } = useTipoNegocioAdmin(companyId);
  const [pedido, setPedido] = useState<TipoNegocio | null>(null);

  const confirmar = async () => {
    if (!pedido) return;
    try {
      const r = await trocar(pedido);
      toast({
        title: `Tipo de negócio: ${rotuloDoTipo(r.tipo)}`,
        description: r.regrasTrocadas
          ? 'Ferramentas nativas e regras de encaminhamento no padrão do novo tipo.'
          : 'Ferramentas nativas no padrão do novo tipo. As regras de encaminhamento ficaram como estavam.',
      });
    } catch (e) {
      toast({ title: 'Erro ao trocar o tipo', description: (e as Error).message, variant: 'destructive' });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Store className="h-5 w-5" />
          Tipo de negócio
        </CardTitle>
        <CardDescription>
          Define os textos da IA, as ferramentas, o funil do CRM e o menu desta empresa.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {carregando ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : erro ? (
          <p className="text-sm text-destructive">{erro.message}</p>
        ) : (
          <OpcoesTipoNegocio
            valor={tipo}
            desabilitado={trocando}
            onEscolher={(t) => {
              if (t !== tipo) setPedido(t);
            }}
          />
        )}
      </CardContent>
      <ConfirmDialog
        open={!!pedido}
        onOpenChange={(aberto) => {
          if (!aberto) setPedido(null);
        }}
        title={pedido ? `Trocar para ${rotuloDoTipo(pedido)}?` : 'Trocar o tipo?'}
        description={pedido ? avisoDaTrocaDeTipo(pedido, temCards) : ''}
        confirmLabel="Trocar o tipo"
        onConfirm={confirmar}
        isLoading={trocando}
      />
    </Card>
  );
}
