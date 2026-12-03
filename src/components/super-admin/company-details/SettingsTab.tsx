import { apiFetch } from '@/lib/api/client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Settings, Bot, Star } from 'lucide-react';
import { Company } from '@/hooks/useCompanies';

import { useToast } from '@/hooks/use-toast';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface SettingsTabProps {
  company: Company;
}

export function SettingsTab({ company }: SettingsTabProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isUpdating, setIsUpdating] = useState(false);

  const empresaAtiva = company.is_active ?? (company as { isActive?: boolean }).isActive ?? false;
  const companySettings = company.settings as Record<string, any> | null;
  const allowPromptEditing = companySettings?.allow_prompt_editing || false;

  // Estado do modulo de avaliacao (controlado so pelo super-admin).
  const { data: reviewModule } = useQuery({
    queryKey: ['admin-review-module', company.id],
    queryFn: async () => {
      const res = await apiFetch(`/api/admin/review-module?companyId=${company.id}`);
      if (!res.ok) throw new Error('Falha ao carregar modulo de avaliacao');
      return res.json() as Promise<{ enabled: boolean }>;
    },
  });
  const reviewEnabled = reviewModule?.enabled ?? false;
  const [isTogglingReview, setIsTogglingReview] = useState(false);

  const handleToggleReviewModule = async (checked: boolean) => {
    setIsTogglingReview(true);
    try {
      const res = await apiFetch('/api/admin/review-module', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId: company.id, enabled: checked }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro');

      queryClient.invalidateQueries({ queryKey: ['admin-review-module', company.id] });
      toast({
        title: checked ? 'Módulo de avaliações ativado' : 'Módulo de avaliações desativado',
        description: checked
          ? 'A cron diária passará a disparar este restaurante para o n8n'
          : 'O restaurante não entrará mais na cron de avaliações',
      });
    } catch (error) {
      console.error('Error updating review module:', error);
      toast({ title: 'Erro ao atualizar', description: 'Não foi possível atualizar o módulo', variant: 'destructive' });
    } finally {
      setIsTogglingReview(false);
    }
  };

  const handleTogglePromptEditing = async (checked: boolean) => {
    setIsUpdating(true);
    try {
      const res = await apiFetch('/api/company-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: company.id,
          settings: { allow_prompt_editing: checked },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro');

      queryClient.invalidateQueries({ queryKey: ['company', company.id] });
      toast({
        title: checked ? 'Edição de prompts habilitada' : 'Edição de prompts desabilitada',
        description: checked
          ? 'O restaurante agora pode editar seus próprios prompts'
          : 'O restaurante não pode mais editar prompts',
      });
    } catch (error) {
      console.error('Error updating settings:', error);
      toast({
        title: 'Erro ao atualizar',
        description: 'Não foi possível atualizar a configuração',
        variant: 'destructive',
      });
    } finally {
      setIsUpdating(false);
    }
  };
  // Detalhes › Módulos e integrações › Módulos: o que está ligado para a
  // empresa. Os interruptores abaixo são os mesmos de antes (mesmas rotas,
  // mesmas chaves): só mudou o lugar na tela. As conexões (WhatsApp) ficam em
  // Conexões, pelo olhinho.
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Módulos e conta
          </CardTitle>
          <CardDescription>
            Avaliações, edição de prompt pela empresa, situação e plano
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            <div className="flex items-center justify-between py-2 border-b">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium">Permitir Edição de Prompts</p>
                  <p className="text-xs text-muted-foreground">
                    Permite que os administradores da empresa editem os prompts da IA
                  </p>
                </div>
              </div>
              <Switch
                checked={allowPromptEditing}
                onCheckedChange={handleTogglePromptEditing}
                disabled={isUpdating}
              />
            </div>

            <div className="flex items-center justify-between py-2 border-b">
              <div className="flex items-center gap-2">
                <Star className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium">Módulo de Avaliações</p>
                  <p className="text-xs text-muted-foreground">
                    Habilita a cron diária que dispara o restaurante para o n8n
                  </p>
                </div>
              </div>
              <Switch
                checked={reviewEnabled}
                onCheckedChange={handleToggleReviewModule}
                disabled={isTogglingReview}
              />
            </div>

            <div className="flex items-center justify-between py-2 border-b">
              <div>
                <p className="text-sm font-medium">Ativar/Desativar empresa</p>
                <p className="text-xs text-muted-foreground">
                  Desativar a empresa bloqueia o acesso dos usuários
                </p>
              </div>
              {/* Detalhes recebe a empresa crua da API (isActive); a lista usa is_active. */}
              <Badge variant={empresaAtiva ? 'default' : 'secondary'}>
                {empresaAtiva ? 'Ativo' : 'Inativo'}
              </Badge>
            </div>

            <div className="flex items-center justify-between py-2">
              <div>
                <p className="text-sm font-medium">Plano de Assinatura</p>
                <p className="text-xs text-muted-foreground">
                  Gerenciar plano e pagamentos
                </p>
              </div>
              <Button variant="outline" size="sm">
                Gerenciar Plano
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}