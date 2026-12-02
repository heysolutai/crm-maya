import { Briefcase, UtensilsCrossed } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { rotuloDoTipo, type TipoNegocio } from '@/lib/tipoNegocio';
import { cn } from '@/lib/utils';

const ESTILO: Record<TipoNegocio, string> = {
  restaurante: 'bg-orange-500/10 text-orange-600 border-orange-500/30 dark:text-orange-400',
  comercial: 'bg-violet-500/10 text-violet-600 border-violet-500/30 dark:text-violet-400',
};

/** Selo do tipo de negocio (lista de empresas e pagina da empresa no super-admin). */
export function TipoNegocioBadge({ tipo, className }: { tipo: TipoNegocio; className?: string }) {
  const Icone = tipo === 'comercial' ? Briefcase : UtensilsCrossed;
  return (
    <Badge
      variant="outline"
      className={cn('flex w-fit items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-medium', ESTILO[tipo], className)}
    >
      <Icone className="h-3 w-3" />
      {rotuloDoTipo(tipo)}
    </Badge>
  );
}
