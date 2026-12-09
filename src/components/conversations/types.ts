export type ConversationStatus = 'active' | 'pending' | 'closed';

export const statusColors: Record<ConversationStatus, string> = {
  active: 'bg-green-500',
  pending: 'bg-yellow-500',
  closed: 'bg-gray-500',
};

export const statusLabels: Record<ConversationStatus, string> = {
  active: 'Ativa',
  pending: 'Pendente',
  closed: 'Fechada',
};

export interface Message {
  id: string;
  conversation_id: string;
  message_text: string | null;
  message_type: string | null;
  media_url: string | null;
  sender_type: 'client' | 'ai' | 'agent' | 'system';
  sender_id: string | null;
  sender?: {
    full_name: string | null;
  } | null;
  created_at: string | null;
  is_read: boolean | null;
  read_at: string | null;
  read_status: string | null;
  quoted_message_id: string | null;
  uaz_message_id: string | null;
  metadata: Record<string, any> | null;
}

export interface Client {
  id: string;
  first_name: string;
  last_name?: string | null;
  phone?: string | null;
  email?: string | null;
  /** remoteJid / LID cru, pra APIs que exigem esse formato */
  whatsapp_lid?: string | null;
  avatar_url?: string | null;
  /** Booleano cru do banco. Pra saber se esta pausada AGORA use isAiPausedNow (./ai-pause). */
  ai_paused?: boolean | null;
  /** Ate quando a pausa vale. Null com ai_paused = so volta manual. */
  ai_paused_until?: string | null;
  ai_paused_at?: string | null;
  /** Id do usuario, 'phone' (respondeu pelo celular), 'agent' ou 'system'. */
  ai_paused_by?: string | null;
}

export interface LastMessage {
  text: string | null;
  type: string;
  sender_type: string;
  created_at: string;
}

export interface Conversation {
  id: string;
  status: ConversationStatus;
  started_at: string;
  client: Client | null;
  tags: string[] | null;
  transferred_user?: {
    full_name: string | null;
  } | null;
  /** Id do atendente atribuido (transferredTo). */
  transferred_to?: string | null;
  department_id?: string | null;
  department?: {
    id: string;
    name: string;
    color: string;
  } | null;
  unread_count?: number;
  last_message?: LastMessage | null;
  /** URL de resume do fluxo externo (n8n). Some quando o CRM a consome. */
  resume_url?: string | null;
  /** Prazo da espera do fluxo. Sobrevive ao consumo da resume_url. */
  resume_url_expires_at?: string | null;
  /** Link pra abrir a execucao no n8n. So pra diagnostico; nunca e chamado. */
  execution_url?: string | null;
  /** Avaliacao (n8n): 'ativa' | 'pulada' | 'encerrada'. O prazo e resume_url_expires_at. */
  evaluation_status?: string | null;
  /** Motivo do fim; com status 'ativa' = avaliacao salva, fechando. */
  evaluation_end_reason?: string | null;
  /**
   * v1.112: a IA da conexão responde este cliente? 'ligada', 'desligada' ou
   * 'fora_do_teste' (IA ligada só para números de teste). Vem pronto da lista.
   */
  ia_conexao?: 'ligada' | 'desligada' | 'fora_do_teste' | null;
  /** Conexao (inbox) da conversa, normalizada em useConversations. */
  agent?: {
    id: string;
    display_name: string | null;
    channel_type: string;
    phone_number: string | null;
  } | null;
}

/** Conversa da conexao Espelho: copia de outro sistema, o CRM nao envia nada por ela. */
export function conversaSomenteLeitura(conversation: Pick<Conversation, 'agent'>): boolean {
  return conversation.agent?.channel_type === 'espelho';
}

export interface TeamMember {
  id: string;
  full_name: string;
  email: string;
  is_active: boolean;
  is_online?: boolean;
  avatar_url?: string | null;
}

export interface QuotedMessage {
  id: string;
  message_text: string | null;
  message_type: string | null;
  sender_type: string;
  sender?: {
    full_name: string | null;
  } | null;
}

export interface TypingAgent {
  userId: string;
  userName: string;
  timestamp: number;
}

export const getInitials = (name: string): string => {
  const parts = name.split(' ');
  return parts.length > 1 
    ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    : name.substring(0, 2).toUpperCase();
};
