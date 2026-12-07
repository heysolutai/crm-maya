import { apiFetch, getImpersonatedCompanyId } from '@/lib/api/client';
import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { WhatsAppCloudCard } from '@/components/super-admin/company-details/WhatsAppCloudCard';
import { WhatsAppCloudConnect } from '@/components/inboxes/WhatsAppCloudConnect';
import { ServidorUazapiField, servidorUazapiValido } from '@/components/inboxes/ServidorUazapiField';
import { InstanciaDoServidorField, useInstanciasDoServidor } from '@/components/inboxes/InstanciaDoServidorField';
import { EspelhoCredenciais } from '@/components/inboxes/EspelhoConexao';
import { useRouter } from 'next/navigation';
import { useInboxes, type Inbox } from '@/hooks/useInboxes';
import { useChannelCredentials } from '@/hooks/useChannelCredentials';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EditInboxDialog } from '@/components/inboxes/EditInboxDialog';
import { EmptyState } from '@/components/ui/empty-state';
import { CardListSkeleton } from '@/components/ui/table-skeleton';
import {
  Inbox as InboxIcon,
  Plus,
  Trash2,
  Loader2,
  Smartphone,
  Cloud,
  Instagram,
  Zap,
  CheckCircle2,
  Pencil,
  Bot,
  Eye,
} from 'lucide-react';
import { CHANNEL_REGISTRY, type ChannelType } from '@/lib/channels/types';
import { rotuloDoCanal } from '@/lib/channels/rotulo';
import { useTipoNegocio } from '@/hooks/useTipoNegocio';
import { usePodeConfigurarIA } from '@/hooks/usePodeConfigurarIA';
import { cn } from '@/lib/utils';

const channelIcon: Record<ChannelType, typeof Smartphone> = {
  uazapi: Smartphone,
  evolution_baileys: Zap,
  evolution_go: Zap,
  zapi: Zap,
  whatsapp_cloud: Cloud,
  instagram: Instagram,
  notificame: Cloud,
  espelho: Eye,
};

const statusStyles: Record<string, { dot: string; label: string }> = {
  connected: { dot: 'bg-emerald-500', label: 'Conectado' },
  connecting: { dot: 'bg-amber-500', label: 'Conectando' },
  disconnected: { dot: 'bg-gray-400', label: 'Desconectado' },
  error: { dot: 'bg-rose-500', label: 'Erro' },
};

export default function Inboxes() {
  const router = useRouter();
  const { inboxes, isLoading, createInbox, updateInbox, deleteInbox, isCreating, isUpdating, isDeleting } = useInboxes();
  const [editando, setEditando] = useState<Inbox | null>(null);
  const { credentialFor, hasCredentialFor } = useChannelCredentials();
  // Comercial (SDR): textos sem restaurante, sem ID de reservas e com "Conectar depois".
  const { comercial } = useTipoNegocio();
  // Gerente liberado (v1.91) entra para configurar a IA de cada conexão; criar,
  // editar e remover conexão continuam só com o administrador.
  const { ehAdmin } = usePodeConfigurarIA();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [cloudDialogOpen, setCloudDialogOpen] = useState(false);
  const { isSuperAdmin, companyId: sessionCompanyId } = useAuth();
  const cloudCompanyId = isSuperAdmin ? getImpersonatedCompanyId() || sessionCompanyId : null;
  const [selectedChannel, setSelectedChannel] = useState<ChannelType | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [serverApiKey, setServerApiKey] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  // NotificaMe extras (channelId + channelToken vao em `extra` no POST)
  const [notificameChannelId, setNotificameChannelId] = useState('');
  // channelToken: token DO CANAL, usado como `from` no sendMessage (so WhatsApp exige).
  const [notificameChannelToken, setNotificameChannelToken] = useState('');
  const [notificameChannels, setNotificameChannels] = useState<
    Array<{ id: string; name?: string; type?: string; status?: string; channelToken?: string }>
  >([]);
  const [notificameLoadingChannels, setNotificameLoadingChannels] = useState(false);
  const [notificameChannelsError, setNotificameChannelsError] = useState<string | null>(null);
  // Quando ja existe credencial salva, escondemos os campos por padrao;
  // user pode clicar em "Editar" pra trocar URL/token.
  const [editingCredential, setEditingCredential] = useState(false);
  // Como obter a instancia: criar uma nova no provider ou adotar uma existente
  // colando o token dela.
  // Comercial tambem tem 'depois': cria a conexao sem numero para configurar e testar a IA antes.
  const [instanceMode, setInstanceMode] = useState<'create' | 'existing' | 'depois'>('create');
  const [instanceToken, setInstanceToken] = useState('');
  // Servidor UazAPI da instancia existente (padrao Heysolut; ex.: NicoChat).
  const [instanceServer, setInstanceServer] = useState('');
  // v1.98 (super-admin): instancia escolhida na lista do servidor padrao (o CRM busca o token).
  const [instanciaEscolhida, setInstanciaEscolhida] = useState<string | null>(null);
  const [colarToken, setColarToken] = useState(false);
  // Identificador do restaurante no sistema de reservas.
  const [restaurantId, setRestaurantId] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });

  // Restaurante: so 2 canais: API Reservemaya (uazapi) e WhatsApp Cloud.
  // Espelho (copia somente leitura de outro sistema): configuracao interna, so super-admin.
  const ALLOWED_CHANNELS: ChannelType[] = ['uazapi', 'whatsapp_cloud', ...(isSuperAdmin ? (['espelho'] as const) : [])];
  const ehEspelho = selectedChannel === 'espelho';
  // URL + chave da conexao espelho recem-criada (a chave so aparece agora).
  const [credenciaisEspelho, setCredenciaisEspelho] = useState<{ inboxId: string; chave: string } | null>(null);
  const channels = Object.values(CHANNEL_REGISTRY).filter((c) => ALLOWED_CHANNELS.includes(c.type));

  // Canais que precisam de URL + API key/admin token do servidor self-hosted.
  // UazAPI tambem entra: novas inboxes pegam admin token do form (nao mais do .env).
  // uazapi (API Reservemaya) NAO precisa mais de config no form: URL + admin
  // token vem do ambiente (.env/stack). So canais self-hosted legados pedem.
  const needsServerConfig =
    selectedChannel &&
    ['evolution_baileys', 'evolution_go', 'zapi'].includes(selectedChannel);

  const isNotificame = selectedChannel === 'notificame';

  // Só a API Reservemaya (uazapi) implementa adopt() no backend: os outros
  // canais só sabem provisionar instância nova.
  const supportsInstanceMode = selectedChannel === 'uazapi';
  const adotando = supportsInstanceMode && instanceMode === 'existing';
  // Lista de instancias do servidor padrao (o do Reserve Maya): so super-admin, so no "Usar token existente".
  const instanciasDoServidor = useInstanciasDoServidor(isSuperAdmin && adotando);
  const servidorDaLista = instanciasDoServidor.data?.servidor ?? null;
  const podeUsarLista =
    isSuperAdmin && adotando && !!instanciasDoServidor.data?.disponivel && !!servidorDaLista && instanceServer.trim().replace(/\/+$/, '') === servidorDaLista;
  const usandoLista = podeUsarLista && !colarToken;
  // Instancia existente pronta para conectar: token colado, ou escolhida na lista.
  const instanciaPronta = usandoLista ? !!instanciaEscolhida : !!instanceToken.trim();
  const conectarDepois = comercial && supportsInstanceMode && instanceMode === 'depois';

  // Tipo do canal selecionado no dropdown do NotificaMe (whatsapp/instagram/facebook/...).
  // Define se exigimos o "Token do Canal" (so WhatsApp).
  const selectedNotificameChannel = notificameChannels.find((c) => c.id === notificameChannelId);
  const selectedNotificameType = (selectedNotificameChannel?.type || 'whatsapp').toLowerCase();
  const notificameNeedsChannelToken = isNotificame && selectedNotificameType === 'whatsapp';

  const savedCred = selectedChannel ? credentialFor(selectedChannel) : undefined;
  const hasSavedCred = !!savedCred;

  // Decide se os inputs de URL/token devem aparecer:
  //  - Canal nao precisa de config → nunca
  //  - Canal precisa + nao tem credencial salva → sim (1a vez)
  //  - Canal precisa + tem credencial salva + user clicou em editar → sim
  //  - Canal precisa + tem credencial salva + user nao editou → nao (usa salva)
  const showCredentialInputs = !!needsServerConfig && (!hasSavedCred || editingCredential);

  const resetForm = () => {
    setSelectedChannel(null);
    setDisplayName('');
    setServerUrl('');
    setServerApiKey('');
    setPhoneNumber('');
    setNotificameChannelId('');
    setNotificameChannelToken('');
    setNotificameChannels([]);
    setNotificameChannelsError(null);
    setEditingCredential(false);
    setInstanceMode('create');
    setInstanceToken('');
    setInstanceServer('');
    setInstanciaEscolhida(null);
    setColarToken(false);
    setRestaurantId('');
  };

  const handleSelectChannel = (type: ChannelType) => {
    setSelectedChannel(type);
    // Limpa inputs quando troca de canal: pra nao mandar credencial errada
    setServerUrl('');
    setServerApiKey('');
    setNotificameChannelId('');
    setNotificameChannelToken('');
    setNotificameChannels([]);
    setNotificameChannelsError(null);
    setEditingCredential(false);
    setInstanceMode('create');
    setInstanceToken('');
    setInstanceServer('');
    setInstanciaEscolhida(null);
    setColarToken(false);
  };

  const fetchNotificameChannels = async () => {
    const token = serverApiKey.trim() || savedCred?.server_api_key || '';
    if (!token) {
      setNotificameChannelsError('Informe o API Token primeiro');
      return;
    }
    setNotificameLoadingChannels(true);
    setNotificameChannelsError(null);
    try {
      const res = await apiFetch('/api/channels/notificame/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiToken: token }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao listar canais');
      }
      const list = Array.isArray(data.channels) ? data.channels : [];
      setNotificameChannels(list);
      if (list.length === 0) {
        setNotificameChannelsError('Nenhum canal encontrado nessa conta');
      } else if (!notificameChannelId && list.length === 1) {
        // Auto-seleciona se so tem um
        setNotificameChannelId(list[0].id);
        // Auto-popula channelToken se o NotificaMe expos
        if (list[0].channelToken) setNotificameChannelToken(list[0].channelToken);
      }
    } catch (e) {
      setNotificameChannelsError((e as Error).message);
      setNotificameChannels([]);
    } finally {
      setNotificameLoadingChannels(false);
    }
  };

  const handleCreate = () => {
    if (!selectedChannel || !displayName.trim()) return;

    // Se canal precisa de config e a UI esta exibindo inputs, ambos sao obrigatorios
    if (showCredentialInputs && (!serverUrl.trim() || !serverApiKey.trim())) return;

    // NotificaMe: token de conta + channelId sempre obrigatorios. Token do Canal
    // so e exigido quando o canal escolhido eh WhatsApp (eh o `from` do sendMessage).
    const notificameNeedsInputs = isNotificame && (!hasSavedCred || editingCredential);
    if (notificameNeedsInputs && !serverApiKey.trim()) return;
    if (isNotificame && !notificameChannelId.trim()) return;
    if (notificameNeedsChannelToken && !notificameChannelToken.trim()) return;

    // Adotar instancia existente exige o token e o servidor dela.
    if (adotando && (!instanciaPronta || !servidorUazapiValido(instanceServer))) return;

    createInbox(
      {
        channelType: selectedChannel,
        displayName: displayName.trim(),
        mode: supportsInstanceMode ? (conectarDepois ? 'depois' : instanceMode === 'depois' ? 'create' : instanceMode) : undefined,
        instanceToken: adotando && !usandoLista ? instanceToken.trim() : undefined,
        instanciaDoServidor: adotando && usandoLista ? instanciaEscolhida ?? undefined : undefined,
        // ID do restaurante no sistema de reservas: so restaurante.
        restaurantId: comercial ? undefined : restaurantId.trim() || undefined,
        // Instancia existente: o servidor escolhido (Heysolut, NicoChat...).
        // Demais canais: URL/token apenas se o user explicitamente preencheu
        // (1a vez ou edicao). Se nao mandou, o backend usa a credencial salva.
        serverUrl: adotando
          ? instanceServer.trim().replace(/\/+$/, '')
          : showCredentialInputs
            ? serverUrl.trim()
            : undefined,
        serverApiKey: showCredentialInputs || notificameNeedsInputs
          ? serverApiKey.trim()
          : undefined,
        phoneNumber: phoneNumber.trim() || undefined,
        // NotificaMe-specific extras
        extra: isNotificame
          ? {
              channelId: notificameChannelId.trim(),
              // Tipo do canal vem da listagem (whatsapp/instagram/facebook/...).
              channel: selectedNotificameType,
              // Token do canal: usado como `from` no sendMessage. Obrigatorio
              // apenas pra WhatsApp; Instagram/Facebook usam o proprio channelId.
              channelToken: notificameNeedsChannelToken
                ? notificameChannelToken.trim()
                : undefined,
            }
          : undefined,
        // 1:1: cada conexao cria seu proprio agente dedicado automaticamente
        // (backend ensureInboxAiAgent). Nao enviamos aiAgentId/createAiAgentNamed.
      },
      {
        onSuccess: (inbox: Inbox & { espelho_chave?: string }) => {
          setDialogOpen(false);
          resetForm();
          // Espelho: mostra URL + chave uma vez; a tela da conexao abre ao fechar.
          if (inbox.espelho_chave) {
            setCredenciaisEspelho({ inboxId: inbox.id, chave: inbox.espelho_chave });
            return;
          }
          // Conexao sem numero (Comercial): vai direto para o Agente de IA, sem QR.
          if (inbox.pendente) {
            router.push(`/app/inboxes/${inbox.id}?aba=agent`);
            return;
          }
          // Canal de QR: a tela de detalhe ja abre o QR Code (?conectar=1).
          const isQr = CHANNEL_REGISTRY[inbox.channel_type as ChannelType]?.connectionMode === 'qr';
          router.push(`/app/inboxes/${inbox.id}${isQr ? '?conectar=1' : ''}`);
        },
      }
    );
  };

  const handleCardClick = (inboxId: string) => {
    router.push(`/app/inboxes/${inboxId}`);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <InboxIcon className="h-7 w-7" />
            Caixas de entrada
          </h1>
          <p className="text-muted-foreground mt-1">
            Gerencie canais de atendimento e seus agentes IA vinculados
          </p>
        </div>
        {ehAdmin && (
          <Button onClick={() => setDialogOpen(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Nova caixa de entrada
          </Button>
        )}
      </div>

      {isLoading ? (
        <CardListSkeleton count={3} />
      ) : inboxes.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title={comercial ? 'Conecte o WhatsApp da sua empresa' : 'Conecte o WhatsApp do seu restaurante'}
          description={
            comercial
              ? 'Conecte um número e deixe a IA atender e qualificar seus leads: 24h, sem perder mensagem. Sem o número ainda? Crie a conexão com "Conectar depois" e já configure a IA.'
              : 'Conecte um número e deixe a IA atender os clientes e registrar reservas: 24h, sem perder mensagem.'
          }
          actionLabel={ehAdmin ? 'Conectar WhatsApp' : undefined}
          onAction={ehAdmin ? () => setDialogOpen(true) : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {inboxes.map((inbox) => {
            const Icon = channelIcon[inbox.channel_type] || Smartphone;
            const rotulo = rotuloDoCanal(inbox.channel_type, comercial);
            const status = inbox.pendente
              ? { dot: 'bg-gray-400', label: 'Sem número ainda' }
              : statusStyles[inbox.status || 'disconnected'] || statusStyles.disconnected;
            return (
              <Card
                key={inbox.id}
                className="cursor-pointer hover:shadow-md hover:border-primary/30 transition-all group relative"
                onClick={() => handleCardClick(inbox.id)}
              >
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                        <Icon className="h-5 w-5 text-primary" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{inbox.display_name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {rotulo.label}
                        </p>
                      </div>
                    </div>
                    {ehAdmin && (
                    <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditando(inbox);
                        }}
                        aria-label="Editar caixa de entrada"
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteConfirm({ open: true, id: inbox.id });
                        }}
                        aria-label="Remover caixa de entrada"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    )}
                  </div>

                  <div className="space-y-1.5 text-sm">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <span className={cn('h-2 w-2 rounded-full shrink-0', status.dot)} />
                      <span className="text-xs">{status.label}</span>
                    </div>
                    {inbox.phone_number ? (
                      <p className="font-mono text-xs text-muted-foreground">
                        {formatPhone(inbox.phone_number)}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground italic">Sem número conectado</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) resetForm();
        }}
      >
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle>Nova caixa de entrada</DialogTitle>
            <DialogDescription>
              Escolha o canal e dê um nome para a caixa de entrada. Cada caixa pode usar um agente IA próprio
              ou compartilhar um agente existente.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Canal</Label>
              <div className="grid grid-cols-2 gap-2">
                {channels.map((c) => {
                  const Icon = channelIcon[c.type] || Smartphone;
                  const isSelected = selectedChannel === c.type;
                  const disabled = c.status === 'coming_soon';
                  return (
                    <button
                      key={c.type}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        if (disabled) return;
                        // API oficial tem fluxo proprio (escolha do numero +
                        // webhook automatico), restrito ao super-admin.
                        if (c.type === 'whatsapp_cloud') {
                          setDialogOpen(false);
                          setCloudDialogOpen(true);
                          return;
                        }
                        handleSelectChannel(c.type);
                      }}
                      className={cn(
                        'flex items-center gap-3 rounded-lg border p-3 text-left transition-all',
                        isSelected
                          ? 'border-primary bg-primary/5'
                          : 'border-border hover:border-foreground/20',
                        disabled && 'opacity-50 cursor-not-allowed'
                      )}
                    >
                      <Icon className="h-5 w-5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="font-medium text-sm truncate">{rotuloDoCanal(c.type, comercial).label}</p>
                          {disabled && (
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
                              Em breve
                            </Badge>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="inbox-name">Nome da caixa de entrada</Label>
              <Input
                id="inbox-name"
                placeholder="Ex: Atendimento, Comercial, Pós-venda"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Use um nome interno para identificar a caixa. O número aparece após a conexão.
              </p>
            </div>

            {supportsInstanceMode && (
              <div className="space-y-2">
                <Label>Instância</Label>
                <div className={cn('grid gap-2', comercial ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2')}>
                  <button
                    type="button"
                    onClick={() => setInstanceMode('create')}
                    className={cn(
                      'rounded-lg border p-3 text-left transition-all',
                      instanceMode === 'create'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-foreground/20'
                    )}
                  >
                    <p className="font-medium text-sm">Criar instância</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Cria uma instância nova e gera o QR Code
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInstanceMode('existing')}
                    className={cn(
                      'rounded-lg border p-3 text-left transition-all',
                      instanceMode === 'existing'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-foreground/20'
                    )}
                  >
                    <p className="font-medium text-sm">Usar token existente</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Conecta a uma instância que já existe
                    </p>
                  </button>
                  {comercial && (
                    <button
                      type="button"
                      onClick={() => setInstanceMode('depois')}
                      className={cn(
                        'rounded-lg border p-3 text-left transition-all',
                        instanceMode === 'depois'
                          ? 'border-primary bg-primary/5'
                          : 'border-border hover:border-foreground/20'
                      )}
                    >
                      <p className="font-medium text-sm">Conectar depois</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Cria sem número para configurar e testar a IA antes
                      </p>
                    </button>
                  )}
                </div>

                {instanceMode === 'existing' && (
                  <div className="space-y-4 pt-1">
                    <ServidorUazapiField
                      id="instance-server"
                      value={instanceServer}
                      onChange={setInstanceServer}
                    />
                    {usandoLista ? (
                      <InstanciaDoServidorField
                        instancias={instanciasDoServidor.data?.instancias ?? []}
                        carregando={instanciasDoServidor.isFetching}
                        erro={instanciasDoServidor.error instanceof Error ? instanciasDoServidor.error.message : null}
                        value={instanciaEscolhida}
                        onChange={(i) => {
                          setInstanciaEscolhida(i.id);
                          // Nome da caixa: o do perfil, se ainda estiver vazio.
                          if (!displayName.trim()) setDisplayName(i.perfil || i.nome);
                        }}
                        onAtualizar={() => instanciasDoServidor.refetch()}
                        onColarToken={() => setColarToken(true)}
                      />
                    ) : (
                    <div className="space-y-2">
                      <Label htmlFor="instance-token">Token da instância</Label>
                      <Input
                        id="instance-token"
                        type="password"
                        placeholder="Cole aqui o token da instância existente"
                        value={instanceToken}
                        onChange={(e) => setInstanceToken(e.target.value)}
                      />
                      <p className="text-xs text-muted-foreground">
                        É o token da instância (não o token de administrador). Validamos
                        o token e apontamos o webhook automaticamente.
                        {podeUsarLista && (
                          <>
                            {' '}
                            <button type="button" onClick={() => setColarToken(false)} className="underline underline-offset-2 hover:text-foreground">
                              Escolher na lista do servidor
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {!ehEspelho && !comercial && (
              <div className="space-y-2">
                <Label htmlFor="restaurant-id">ID do restaurante</Label>
                <Input
                  id="restaurant-id"
                  placeholder="Ex: 1042"
                  value={restaurantId}
                  onChange={(e) => setRestaurantId(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Identificador do restaurante no sistema de reservas. Opcional.
                </p>
              </div>
            )}

            {isNotificame && (
              <div className="space-y-3 rounded-lg border border-dashed p-3 bg-muted/30">
                {hasSavedCred && !editingCredential ? (
                  <div className="space-y-2">
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">Token NotificaMe já configurado</p>
                        <p className="text-xs text-muted-foreground">
                          Token: <span className="font-mono">{savedCred?.server_api_key}</span>
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 shrink-0"
                        onClick={() => setEditingCredential(true)}
                      >
                        <Pencil className="h-3 w-3 mr-1" />
                        Editar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label htmlFor="notificame-token">API Token NotificaMe</Label>
                    <Input
                      id="notificame-token"
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      data-1p-ignore
                      data-lpignore="true"
                      placeholder="Token gerado no painel hub.notificame.com.br"
                      value={serverApiKey}
                      onChange={(e) => setServerApiKey(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Header X-API-Token. Salvo no restaurante após a primeira caixa.
                    </p>
                  </div>
                )}
                <div className="space-y-2">
                  <div className="flex items-end justify-between gap-2">
                    <Label htmlFor="notificame-channel-id">Canal</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7"
                      onClick={fetchNotificameChannels}
                      disabled={notificameLoadingChannels || (!serverApiKey.trim() && !savedCred?.server_api_key)}
                    >
                      {notificameLoadingChannels && (
                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                      )}
                      {notificameChannels.length > 0 ? 'Recarregar' : 'Buscar canais'}
                    </Button>
                  </div>
                  {notificameChannels.length > 0 ? (
                    <Select
                      value={notificameChannelId}
                      onValueChange={(id) => {
                        setNotificameChannelId(id);
                        // Auto-popula channelToken se a API expos ele na listagem
                        const picked = notificameChannels.find((c) => c.id === id);
                        if (picked?.channelToken) {
                          setNotificameChannelToken(picked.channelToken);
                        }
                      }}
                    >
                      <SelectTrigger id="notificame-channel-id">
                        <SelectValue placeholder="Selecione um canal" />
                      </SelectTrigger>
                      <SelectContent>
                        {notificameChannels.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name || c.type || c.id}
                            {c.type && c.name ? ` (${c.type})` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id="notificame-channel-id"
                      placeholder="Clique em Buscar canais ou cole o UUID manualmente"
                      value={notificameChannelId}
                      onChange={(e) => setNotificameChannelId(e.target.value)}
                    />
                  )}
                  {notificameChannelsError && (
                    <p className="text-xs text-rose-600">{notificameChannelsError}</p>
                  )}
                  {!notificameChannelsError && notificameChannels.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      Preenche o token e clica em Buscar canais pra listar os disponíveis.
                    </p>
                  )}
                </div>
                {notificameNeedsChannelToken && (
                  <div className="space-y-2">
                    <Label htmlFor="notificame-channel-token">Token do Canal (WhatsApp)</Label>
                    <Input
                      id="notificame-channel-token"
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      data-1p-ignore
                      data-lpignore="true"
                      placeholder="Token específico do canal (diferente do API Token da conta)"
                      value={notificameChannelToken}
                      onChange={(e) => setNotificameChannelToken(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Usado como <code>from</code> no envio. Pegue em hub.notificame.com.br &gt; canal &gt; token.
                      Instagram/Facebook não precisam: usam o próprio ID do canal.
                    </p>
                  </div>
                )}
              </div>
            )}

            {needsServerConfig && selectedChannel && (
              <div className="space-y-3 rounded-lg border border-dashed p-3 bg-muted/30">
                {hasSavedCred && !editingCredential ? (
                  // Banner mostrando credencial reaproveitada
                  <div className="space-y-2">
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">Conexão já configurada</p>
                        <p className="text-xs text-muted-foreground font-mono truncate">
                          {savedCred?.server_url}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Token: <span className="font-mono">{savedCred?.server_api_key}</span>
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 shrink-0"
                        onClick={() => setEditingCredential(true)}
                      >
                        <Pencil className="h-3 w-3 mr-1" />
                        Editar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="server-url">URL do servidor</Label>
                      <Input
                        id="server-url"
                        placeholder={
                          selectedChannel === 'uazapi'
                            ? 'https://heysolut.uazapi.com'
                            : 'https://api.evolution.exemplo.com'
                        }
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="server-key">
                        {selectedChannel === 'uazapi' ? 'Admin Token' : 'API Key (global)'}
                      </Label>
                      <Input
                        id="server-key"
                        type="password"
                        placeholder={
                          selectedChannel === 'uazapi'
                            ? 'Admin token do servidor UazAPI'
                            : 'AUTHENTICATION_API_KEY do seu servidor Evolution'
                        }
                        value={serverApiKey}
                        onChange={(e) => setServerApiKey(e.target.value)}
                      />
                      <p className="text-xs text-muted-foreground">
                        Salvo no restaurante após a primeira caixa: não precisa preencher de novo.
                      </p>
                    </div>
                    {hasSavedCred && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2"
                        onClick={() => {
                          setEditingCredential(false);
                          setServerUrl('');
                          setServerApiKey('');
                        }}
                      >
                        Cancelar e usar credencial salva
                      </Button>
                    )}
                  </>
                )}
                {selectedChannel !== 'uazapi' && (
                  <div className="space-y-2">
                    <Label htmlFor="phone-hint" className="text-muted-foreground">
                      Número (opcional, para pairing code)
                    </Label>
                    <Input
                      id="phone-hint"
                      placeholder="5511999999999"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}

            {/* 1:1: cada conexao ja cria seu proprio Agente IA dedicado
                (backend ensureInboxAiAgent). A config da IA fica na propria
                conexao, na aba "Prompts". Por isso nao pedimos agente aqui. */}
            <div className="rounded-lg border border-dashed p-3 bg-muted/30 flex items-start gap-2">
              <Bot className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              {ehEspelho ? (
                <p className="text-xs text-muted-foreground">
                  <strong>Somente leitura:</strong> o outro sistema manda uma cópia de cada mensagem para cá. A IA
                  fica sempre desligada e não dá para responder por esta conexão. Depois de criar, você recebe a URL e
                  a chave para configurar lá.
                </p>
              ) : conectarDepois ? (
                <p className="text-xs text-muted-foreground">
                  A conexão nasce <strong>sem número</strong>, com o Agente IA pronto para configurar e testar em{' '}
                  <strong>Testar a IA</strong>. Quando o número estiver em mãos, conecte na aba{' '}
                  <strong>Conexão</strong>: a instância e o QR Code são criados nessa hora.
                </p>
              ) : adotando ? (
                <p className="text-xs text-muted-foreground">
                  Esta conexão terá seu próprio Agente IA, criado <strong>desligado</strong>: as
                  conversas chegam aqui, mas a IA não responde ninguém até você ligar na aba{' '}
                  <strong>Agente de IA</strong> da conexão.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Esta conexão terá seu próprio Agente IA, criado automaticamente.
                  Você configura os prompts depois, na aba <strong>Prompts</strong> da conexão.
                </p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancelar
            </Button>
            <Button
              onClick={handleCreate}
              disabled={
                !selectedChannel ||
                !displayName.trim() ||
                (showCredentialInputs && (!serverUrl.trim() || !serverApiKey.trim())) ||
                (isNotificame &&
                  (!notificameChannelId.trim() ||
                    ((!hasSavedCred || editingCredential) && !serverApiKey.trim()) ||
                    (notificameNeedsChannelToken && !notificameChannelToken.trim()))) ||
                (adotando && (!instanciaPronta || !servidorUazapiValido(instanceServer))) ||
                isCreating
              }
            >
              {isCreating && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {conectarDepois ? 'Criar sem número' : 'Criar caixa de entrada'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!credenciaisEspelho}
        onOpenChange={(aberto) => {
          if (aberto || !credenciaisEspelho) return;
          const { inboxId } = credenciaisEspelho;
          setCredenciaisEspelho(null);
          router.push(`/app/inboxes/${inboxId}`);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Conexão espelho criada</DialogTitle>
            <DialogDescription>
              Configure estes dados no sistema de origem. Ele passa a mandar as mensagens para cá.
            </DialogDescription>
          </DialogHeader>
          {credenciaisEspelho && (
            <EspelhoCredenciais inboxId={credenciaisEspelho.inboxId} chave={credenciaisEspelho.chave} />
          )}
          <DialogFooter>
            <Button
              onClick={() => {
                if (!credenciaisEspelho) return;
                const { inboxId } = credenciaisEspelho;
                setCredenciaisEspelho(null);
                router.push(`/app/inboxes/${inboxId}`);
              }}
            >
              Já salvei a chave
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cloudDialogOpen} onOpenChange={setCloudDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>WhatsApp Cloud</DialogTitle>
            <DialogDescription>API oficial do WhatsApp: número verificado pela Meta, sem QR Code.</DialogDescription>
          </DialogHeader>
          {cloudCompanyId ? (
            // Super-admin: botao de conexao + cadastro manual (dentro do card).
            <WhatsAppCloudCard companyId={cloudCompanyId} />
          ) : (
            <WhatsAppCloudConnect
              onConnected={(ids) => {
                setCloudDialogOpen(false);
                if (ids[0]) router.push(`/app/inboxes/${ids[0]}`);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) =>
          setDeleteConfirm({ open, id: open ? deleteConfirm.id : null })
        }
        title="Remover caixa de entrada"
        description="A caixa será desconectada e excluída. Conversas existentes não são apagadas."
        confirmLabel="Remover"
        variant="destructive"
        onConfirm={() => {
          if (deleteConfirm.id) {
            deleteInbox(deleteConfirm.id);
            setDeleteConfirm({ open: false, id: null });
          }
        }}
      />

      <EditInboxDialog
        open={!!editando}
        onOpenChange={(v) => !v && setEditando(null)}
        inbox={editando}
        onSalvar={updateInbox}
        salvando={isUpdating}
        comercial={comercial}
      />
    </div>
  );
}

function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 13) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 12) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  return digits;
}
