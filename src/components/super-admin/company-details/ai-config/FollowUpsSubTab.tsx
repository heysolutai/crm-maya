import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAIConfigurations, FollowUpStage } from '@/hooks/useAIConfigurations';
import { useToast } from '@/hooks/use-toast';
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import { FollowUpStagesConfig } from '../FollowUpStagesConfig';
import { Save, Sparkles, RefreshCw, Tag } from 'lucide-react';

interface FollowUpsSubTabProps {
  companyId: string;
  /**
   * Agente da conexão escolhida (Detalhes › IA avançada). Sem ele, segue o
   * modo antigo: o primeiro agente que a API devolve (tela do restaurante).
   */
  agentId?: string;
}

// Sugestões que aparecem quando o agente ainda não tem etapas salvas. Todas
// desligadas: antes as 3 primeiras vinham ligadas, e salvar a tela sem mexer
// ligava follow-up em TODAS as conversas da conexão. Ligar é sempre escolha.
const defaultFollowUpStages: FollowUpStage[] = [
  { order: 1, delay_hours: 24, message: "Olá [client_name]! Vi que você demonstrou interesse. Posso ajudar com algo?", enabled: false },
  { order: 2, delay_hours: 72, message: "Oi [client_name]! Ainda estou à disposição para tirar suas dúvidas. 😊", enabled: false },
  { order: 3, delay_hours: 168, message: "Olá! Passando para ver se posso ajudar você de alguma forma.", enabled: false },
  { order: 4, delay_hours: 336, message: "Oi [client_name]! Estou por aqui caso precise. 👋", enabled: false },
  { order: 5, delay_hours: 720, message: "Olá! Esta é minha última tentativa de contato. Se precisar, estarei aqui!", enabled: false },
  { order: 6, delay_hours: 1080, message: "Oi [client_name]! Ainda temos condições especiais para você. Quer saber mais?", enabled: false },
  { order: 7, delay_hours: 1440, message: "Olá [client_name]! Não quero ser inconveniente, mas estou aqui se precisar. 😊", enabled: false },
  { order: 8, delay_hours: 2160, message: "Oi [client_name]! Faz um tempo que não conversamos. Posso ajudar em algo?", enabled: false },
  { order: 9, delay_hours: 4320, message: "Olá [client_name]! Estamos com novidades que podem te interessar!", enabled: false },
  { order: 10, delay_hours: 8760, message: "Oi [client_name]! Passando para lembrar que estamos à disposição. Até breve! 👋", enabled: false },
];

export function FollowUpsSubTab({ companyId, agentId }: FollowUpsSubTabProps) {
  const { toast } = useToast();
  const { configurations, updateConfiguration, isUpdating } = useAIConfigurations(
    agentId ? { companyId, agentId } : companyId
  );
  const { setDirty } = useUnsavedChanges();
  
  const existingConfig = configurations?.[0];
  
  const [followUpStages, setFollowUpStages] = useState<FollowUpStage[]>(defaultFollowUpStages);

  useEffect(() => {
    if (existingConfig) {
      setFollowUpStages(
        existingConfig.follow_up_stages?.length > 0
          ? existingConfig.follow_up_stages
          : defaultFollowUpStages
      );
    }
  }, [existingConfig]);

  const handleSaveFollowUps = async () => {
    if (!existingConfig) {
      toast({
        title: "Erro",
        description: "Crie primeiro a configuração básica na aba Prompts",
        variant: "destructive",
      });
      return;
    }

    const hasAnyEnabled = followUpStages.some(s => s.enabled !== false);
    updateConfiguration(
      {
        id: existingConfig.id,
        updates: {
          follow_up_enabled: hasAnyEnabled,
          follow_up_stages: followUpStages,
        },
      },
      {
        onSuccess: () => {
          setDirty(false);
          toast({ title: 'Follow-ups atualizados com sucesso!' });
        },
      }
    );
  };

  return (
    <div className="space-y-6">
      <Tabs defaultValue="follow-ups" className="space-y-6">
        {/* Na IA avançada já existe a aba "Follow-up" por cima: esta barra só aparece na tela do restaurante. */}
        {!agentId && (
          <TabsList className="grid w-full grid-cols-1">
            <TabsTrigger value="follow-ups" className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4" />
              Follow-ups
            </TabsTrigger>
          </TabsList>
        )}

        <TabsContent value="follow-ups">
          <div className="space-y-6">
            {/* A regra (v1.86), em linguagem de quem usa: ver src/lib/follow-up/regras.ts. */}
            <Card className="border-primary/30 bg-primary/5">
              <CardContent className="space-y-2 pt-6">
                <p className="flex items-center gap-2 font-medium">
                  <Tag className="h-4 w-4 text-primary" />
                  Quando o follow-up é usado
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  <li>
                    Só recebe follow-up a conversa em que um <strong>atendente colocar a etiqueta &quot;Follow-up&quot;</strong>{' '}
                    (Atendimentos › etiquetas da conversa). Sem a etiqueta, nada é enviado.
                  </li>
                  <li>
                    As mensagens saem nos tempos abaixo, <strong>contados a partir da etiqueta</strong>, e só{' '}
                    <strong>das 9h às 20h</strong> (horário de Brasília).
                  </li>
                  <li>
                    Se o <strong>cliente responder</strong>, a sequência para e a etiqueta sai sozinha. Tirar a etiqueta
                    ou encerrar a conversa também cancela. Depois da última mensagem, a etiqueta sai.
                  </li>
                  <li>Vale para WhatsApp por QR Code e API oficial (esta, só até 24h depois da última mensagem do cliente).</li>
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <RefreshCw className="h-5 w-5" />
                  Follow-ups Automáticos
                </CardTitle>
                <CardDescription>
                  Até 10 mensagens, cada uma com o seu tempo. Ligue só as que quiser usar.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <FollowUpStagesConfig 
                  stages={followUpStages} 
                  onChange={(s) => { setFollowUpStages(s); setDirty(true); }} 
                />
              </CardContent>
            </Card>

            <Card className="bg-muted/50 border-primary/20">
              <CardContent className="pt-6">
                <div className="flex items-start gap-2">
                  <Sparkles className="h-5 w-5 text-primary mt-0.5" />
                  <div className="space-y-3">
                    <p className="font-medium text-base">Variáveis disponíveis:</p>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <code className="bg-background px-3 py-1.5 rounded text-primary font-mono">
                          [client_name]
                        </code>
                        <p className="text-xs text-muted-foreground">Nome do cliente</p>
                      </div>
                      <div className="space-y-1">
                        <code className="bg-background px-3 py-1.5 rounded text-primary font-mono">
                          [company_name]
                        </code>
                        <p className="text-xs text-muted-foreground">Nome da empresa</p>
                      </div>
                      <div className="space-y-1">
                        <code className="bg-background px-3 py-1.5 rounded text-primary font-mono">
                          [time]
                        </code>
                        <p className="text-xs text-muted-foreground">Hora atual</p>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="flex justify-end">
              <Button onClick={handleSaveFollowUps} disabled={isUpdating}>
                {isUpdating ? (
                  <>
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-background border-t-transparent mr-2" />
                    Salvando...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-2" />
                    Salvar Follow-ups
                  </>
                )}
              </Button>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
