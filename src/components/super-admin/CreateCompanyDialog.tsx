import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Building2, Plus, Eye, EyeOff } from 'lucide-react';
import { useCompanies } from '@/hooks/useCompanies';
import { OpcoesTipoNegocio } from '@/components/super-admin/company-details/TipoNegocioCard';
import type { TipoNegocio } from '@/lib/tipoNegocio';

const FORM_VAZIO = { companyName: '', ownerEmail: '', ownerFullName: '', ownerPassword: '' };

/**
 * Nova empresa pelo super-admin. O tipo de negocio e a primeira escolha: a
 * empresa ja nasce Restaurante ou Comercial (SDR), e o assistente de
 * configuracao abre com esse tipo marcado.
 */
export function CreateCompanyDialog() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { createCompanyAsync, isCreating } = useCompanies();
  const [showPassword, setShowPassword] = useState(false);
  const [tipo, setTipo] = useState<TipoNegocio | null>(null);
  const [formData, setFormData] = useState(FORM_VAZIO);

  const restaurante = tipo === 'restaurante';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!tipo || !formData.companyName || !formData.ownerEmail) {
      return;
    }

    try {
      const result = await createCompanyAsync({ ...formData, tipo });
      setFormData(FORM_VAZIO);
      setTipo(null);
      setOpen(false);
      // Empresa criada: abre os Detalhes dela (a conexão e o agente se criam
      // em Conexões, entrando como a empresa).
      const companyId = result?.company?.id;
      if (companyId) {
        router.push(`/super-admin/companies/${companyId}`);
      }
    } catch {
      // Error handled by mutation onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="rounded-xl">
          <Plus className="h-4 w-4 mr-2" />
          Nova empresa
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-5 w-5" />
              Nova empresa
            </DialogTitle>
            <DialogDescription>
              Escolha o tipo de negócio e crie o administrador. Em seguida o assistente de configuração abre já
              nesse tipo.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Tipo de negócio *</Label>
              <OpcoesTipoNegocio valor={tipo} onEscolher={setTipo} desabilitado={isCreating} />
              <p className="text-xs text-muted-foreground">
                Define os textos da IA, as ferramentas, o assistente e o CRM. Dá para corrigir depois em
                Configurações da empresa.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="companyName">{restaurante ? 'Nome do restaurante *' : 'Nome da empresa *'}</Label>
              <Input
                id="companyName"
                value={formData.companyName}
                onChange={(e) => setFormData(prev => ({ ...prev, companyName: e.target.value }))}
                placeholder={restaurante ? 'Ex: Meu Restaurante Ltda' : 'Ex: Minha Empresa Ltda'}
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ownerEmail">Email do Administrador *</Label>
              <Input
                id="ownerEmail"
                type="email"
                value={formData.ownerEmail}
                onChange={(e) => setFormData(prev => ({ ...prev, ownerEmail: e.target.value }))}
                placeholder={restaurante ? 'admin@restaurante.com' : 'admin@empresa.com'}
                required
              />
              <p className="text-xs text-muted-foreground">
                {restaurante
                  ? 'Este será o email de login do administrador do restaurante'
                  : 'Este será o email de login do administrador da empresa'}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ownerFullName">Nome Completo do Administrador</Label>
              <Input
                id="ownerFullName"
                value={formData.ownerFullName}
                onChange={(e) => setFormData(prev => ({ ...prev, ownerFullName: e.target.value }))}
                placeholder="João Silva"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ownerPassword">Senha do Administrador *</Label>
              <div className="relative">
                <Input
                  id="ownerPassword"
                  type={showPassword ? 'text' : 'password'}
                  value={formData.ownerPassword}
                  onChange={(e) => setFormData(prev => ({ ...prev, ownerPassword: e.target.value }))}
                  placeholder="Mínimo 8 caracteres"
                  required
                  minLength={8}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Senha de acesso inicial do administrador
              </p>
            </div>
          </div>

          <DialogFooter className="items-center gap-2">
            {!tipo && <p className="mr-auto text-xs text-muted-foreground">Escolha o tipo de negócio para continuar.</p>}
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isCreating || !tipo}>
              {isCreating ? 'Criando...' : restaurante ? 'Criar restaurante' : 'Criar empresa'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
