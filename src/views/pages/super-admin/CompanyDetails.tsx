import { useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ArrowLeft, Building2, Users, Puzzle, Eye } from 'lucide-react';
import { useCompanyDetails } from '@/hooks/useCompanyDetails';
import { useImpersonation } from '@/hooks/useImpersonation';
import { UnsavedChangesProvider, useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import { BasicInfoTab } from '@/components/super-admin/company-details/BasicInfoTab';
import { TipoNegocioCard } from '@/components/super-admin/company-details/TipoNegocioCard';
import { SettingsTab } from '@/components/super-admin/company-details/SettingsTab';
import { TeamTab } from '@/components/super-admin/company-details/TeamTab';
import { RolePermissionsConfig } from '@/components/settings/RolePermissionsConfig';
import { AIPermissionsConfig } from '@/components/super-admin/company-details/AIPermissionsConfig';
import { IaAvancadaTab } from '@/components/super-admin/company-details/IaAvancadaTab';
import { ApiKeysTab } from '@/components/super-admin/company-details/ApiKeysTab';
import { SetupDaEmpresaBanner } from '@/components/super-admin/company-details/SetupDaEmpresaBanner';
import { cn } from '@/lib/utils';
import { useTipoNegocioAdmin } from '@/hooks/useTipoNegocioAdmin';
import { TipoNegocioBadge } from '@/components/super-admin/TipoNegocioBadge';

/**
 * Detalhes da empresa (super admin): como a empresa e o motor funcionam.
 * O que é "como a IA conversa" (prompt, perguntas e respostas, comportamento)
 * fica no agente de cada conexão, pelo olhinho.
 */
const sections = [
  { key: 'basic', label: 'Dados da empresa', icon: Building2 },
  { key: 'team', label: 'Equipe e permissões', icon: Users },
  { key: 'settings', label: 'Módulos e integrações', icon: Puzzle },
] as const;

type SectionKey = typeof sections[number]['key'];
type AbaEquipe = 'equipe' | 'usuarios' | 'ia';
type AbaModulos = 'modulos' | 'ia' | 'chaves';

interface Destino {
  secao: SectionKey;
  equipe: AbaEquipe;
  modulos: AbaModulos;
}

/** ?tab= de antes da reorganização (e o atalho do agente, ?tab=ia) continua abrindo o lugar certo. */
function lerAba(tab: string | null): Destino {
  const padrao: Destino = { secao: 'basic', equipe: 'equipe', modulos: 'modulos' };
  switch (tab) {
    case 'ai':
    case 'ia':
      return { ...padrao, secao: 'settings', modulos: 'ia' };
    case 'chaves':
      return { ...padrao, secao: 'settings', modulos: 'chaves' };
    case 'settings':
      return { ...padrao, secao: 'settings' };
    case 'permissions':
      return { ...padrao, secao: 'team', equipe: 'usuarios' };
    case 'ai-permissions':
      return { ...padrao, secao: 'team', equipe: 'ia' };
    case 'team':
      return { ...padrao, secao: 'team' };
    default:
      return padrao;
  }
}

function CompanyDetailsConteudo() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const searchParams = useSearchParams();
  const inicial = lerAba(searchParams.get('tab'));
  const [activeSection, setActiveSection] = useState<SectionKey>(inicial.secao);
  const [abaEquipe, setAbaEquipe] = useState<AbaEquipe>(inicial.equipe);
  const [abaModulos, setAbaModulos] = useState<AbaModulos>(inicial.modulos);
  const { company, isLoading, error } = useCompanyDetails(id);
  const { tipo } = useTipoNegocioAdmin(id);
  const { startImpersonation } = useImpersonation();
  const { isDirty, confirmIfDirty, showDialog, handleConfirm, handleCancel } = useUnsavedChanges();

  // Fechar ou recarregar a aba do navegador com alteração não salva também avisa.
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const isSetupIncomplete = company && (company.settings as Record<string, unknown> | null)?.setup_completed !== true;

  const irPara = (secao: SectionKey) => {
    if (secao === activeSection) return;
    confirmIfDirty(() => {
      setActiveSection(secao);
      // Recarregar a página (ou voltar do olhinho) reabre a mesma seção.
      window.history.replaceState(null, '', `?tab=${secao}`);
    });
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent mx-auto mb-4" />
          <p className="text-muted-foreground">Carregando empresa...</p>
        </div>
      </div>
    );
  }

  if (error || !company) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-center">
          <Building2 className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-2xl font-bold mb-2">Empresa não encontrada</h2>
          <p className="text-muted-foreground mb-4">
            A empresa que você está procurando não existe ou foi removida
          </p>
          <Button onClick={() => router.push('/super-admin/companies')}>
            <ArrowLeft className="h-4 w-4 mr-2" />
            Voltar para Empresas
          </Button>
        </div>
      </div>
    );
  }

  const entrarComoEmpresa = () => {
    confirmIfDirty(() => {
      startImpersonation(company.id, company.name);
      router.push('/app/dashboard');
    });
  };

  const renderContent = () => {
    switch (activeSection) {
      case 'basic':
        return (
          <div className="space-y-6">
            <BasicInfoTab company={company} />
            {/* Tipo de negocio (Restaurante / Comercial): so o super-admin troca. */}
            <TipoNegocioCard companyId={company.id} />
          </div>
        );
      case 'team':
        return (
          <Tabs value={abaEquipe} onValueChange={(v) => setAbaEquipe(v as AbaEquipe)} className="space-y-4">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="equipe">Equipe</TabsTrigger>
              <TabsTrigger value="usuarios">Permissões de usuários</TabsTrigger>
              <TabsTrigger value="ia">Permissões de IA</TabsTrigger>
            </TabsList>
            <TabsContent value="equipe">{abaEquipe === 'equipe' && <TeamTab companyId={id} />}</TabsContent>
            <TabsContent value="usuarios">{abaEquipe === 'usuarios' && <RolePermissionsConfig companyId={id} />}</TabsContent>
            <TabsContent value="ia">{abaEquipe === 'ia' && <AIPermissionsConfig companyId={id} />}</TabsContent>
          </Tabs>
        );
      case 'settings':
        return (
          <div className="space-y-4">
            <div>
              <h3 className="text-lg font-semibold">Módulos e integrações</h3>
              <p className="text-sm text-muted-foreground">
                O que está ligado para a empresa, a parte técnica da IA de cada conexão e as chaves de integração.
                As conexões (WhatsApp) ficam em Conexões, pelo olhinho.
              </p>
            </div>
            <Tabs
              value={abaModulos}
              onValueChange={(v) => {
                if (v === abaModulos) return;
                confirmIfDirty(() => setAbaModulos(v as AbaModulos));
              }}
              className="space-y-4"
            >
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="modulos">Módulos</TabsTrigger>
                <TabsTrigger value="ia">IA por conexão</TabsTrigger>
                <TabsTrigger value="chaves">Chaves de API</TabsTrigger>
              </TabsList>
              <TabsContent value="modulos">{abaModulos === 'modulos' && <SettingsTab company={company} />}</TabsContent>
              <TabsContent value="ia">
                {abaModulos === 'ia' && <IaAvancadaTab companyId={company.id} companyName={company.name} />}
              </TabsContent>
              {/* API Key do sistema: o acesso de outros sistemas (n8n, MCP) aos dados desta empresa. */}
              <TabsContent value="chaves">{abaModulos === 'chaves' && <ApiKeysTab companyId={company.id} />}</TabsContent>
            </Tabs>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4 min-w-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => confirmIfDirty(() => router.push('/super-admin/companies'))}
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            Voltar
          </Button>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold flex flex-wrap items-center gap-2">
              <Building2 className="h-6 w-6 shrink-0" />
              <span className="truncate">{company.name}</span>
              {tipo && <TipoNegocioBadge tipo={tipo} />}
            </h1>
            <p className="text-sm text-muted-foreground">
              Dados, equipe, módulos e a parte técnica da IA desta empresa
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {company.subscription_status && (
            <Badge variant={company.subscription_status === 'active' ? 'default' : 'secondary'}>
              {company.subscription_status === 'active' ? 'Ativo' : company.subscription_status === 'trial' ? 'Trial' : company.subscription_status}
            </Badge>
          )}
          <Button variant="outline" size="sm" onClick={entrarComoEmpresa}>
            <Eye className="h-4 w-4 mr-2" />
            Entrar como a empresa
          </Button>
        </div>
      </div>

      {/* Setup: a lista e o "Marcar como concluído" (antes na página Configurações de IA). */}
      {isSetupIncomplete && <SetupDaEmpresaBanner companyId={company.id} />}

      <div className="flex flex-col gap-4 md:flex-row md:gap-6 md:min-h-[calc(100vh-14rem)]">
        {/* Celular: seções em linha, com rolagem para o lado */}
        <div className="md:hidden overflow-x-auto -mx-4 px-4 pb-1">
          <div className="flex gap-2 w-max">
            {sections.map((section) => {
              const Icon = section.icon;
              const isActive = activeSection === section.key;
              return (
                <button
                  key={section.key}
                  onClick={() => irPara(section.key)}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap border',
                    isActive
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-muted-foreground border-border hover:bg-muted'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {section.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Computador: menu lateral */}
        <nav className="hidden md:block w-56 shrink-0 space-y-1">
          {sections.map((section) => {
            const Icon = section.icon;
            const isActive = activeSection === section.key;
            return (
              <button
                key={section.key}
                onClick={() => irPara(section.key)}
                className={cn(
                  'flex items-center gap-3 w-full rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-left',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {section.label}
              </button>
            );
          })}
        </nav>

        {/* Conteúdo: montado uma vez só (antes ia duas vezes, uma escondida). */}
        <div className="flex-1 min-w-0">{renderContent()}</div>
      </div>

      <AlertDialog open={showDialog} onOpenChange={(open) => { if (!open) handleCancel(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Alterações não salvas</AlertDialogTitle>
            <AlertDialogDescription>
              Você mudou algo e ainda não salvou. Se continuar, essas alterações serão descartadas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleCancel}>Voltar e salvar</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirm}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Descartar alterações
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function CompanyDetails() {
  return (
    <UnsavedChangesProvider>
      <CompanyDetailsConteudo />
    </UnsavedChangesProvider>
  );
}
