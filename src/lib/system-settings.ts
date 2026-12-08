/**
 * Acesso a configuracoes globais editaveis em runtime (super-admin).
 *
 * Ordem de resolucao:
 *   1. DB (system_settings): editavel sem restart
 *   2. process.env (fallback legado: deprecated mas mantido)
 *   3. defaultValue passado na chamada
 *
 * Cache em memoria com TTL de 60s, invalidado quando algum admin atualiza
 * via PUT /api/admin/system-settings (chama invalidateCache()).
 */

import { prisma } from './db';

const CACHE_TTL_MS = 60_000;

let cachedAt = 0;
let cache: Record<string, string | null> = {};

async function loadCache(): Promise<void> {
  const now = Date.now();
  if (now - cachedAt < CACHE_TTL_MS && Object.keys(cache).length > 0) return;

  try {
    const rows = await prisma.systemConfig.findMany({
      select: { key: true, value: true },
    });
    cache = {};
    for (const row of rows) {
      cache[row.key] = row.value;
    }
    cachedAt = now;
  } catch (error) {
    // Se a tabela nao existe ainda (pre-migration), continua com cache vazio.
    // Os fallbacks de env e default cobrem.
    console.warn('[system-settings] failed to load cache (continuing with env fallback):', (error as Error).message);
  }
}

/**
 * Mapeia chave da tabela pra nome da env var equivalente (fallback legado).
 * Convencao: lowercase com underscore na DB, UPPER_SNAKE no env.
 */
const ENV_FALLBACK: Record<string, string> = {
  n8n_ai_webhook_url:           'N8N_AI_WEBHOOK_URL',
  n8n_faq_upload_webhook_url:   'N8N_FAQ_UPLOAD_WEBHOOK_URL',
  knowledge_webhook_url:        'KNOWLEDGE_WEBHOOK_URL',
  default_openai_api_key:       'DEFAULT_OPENAI_API_KEY',
  // Storage B2 (editavel no Super-admin; cai pro .env/stack se vazio)
  b2_endpoint:                  'B2_ENDPOINT',
  b2_bucket_name:               'B2_BUCKET_NAME',
  b2_bucket_region:             'B2_BUCKET_REGION',
  b2_key_id:                    'B2_KEY_ID',
  b2_app_key:                   'B2_APP_KEY',
  b2_public_url:                'B2_PUBLIC_URL',
};

export async function getSystemSetting(
  key: string,
  defaultValue?: string
): Promise<string | undefined> {
  await loadCache();
  const dbValue = cache[key];
  if (dbValue && dbValue.trim() !== '') return dbValue.trim();

  const envKey = ENV_FALLBACK[key];
  if (envKey && process.env[envKey] && process.env[envKey]!.trim() !== '') {
    return process.env[envKey]!.trim();
  }

  return defaultValue;
}

/**
 * Variante que IGNORA o cache: sempre faz query no banco.
 * Use em workers de baixa frequencia (transcricao, n8n) onde a key precisa
 * ser confiavel mesmo logo apos o admin atualizar pela UI (cluster mode
 * pode ter caches separados por processo).
 */
export async function getSystemSettingFresh(
  key: string,
  defaultValue?: string
): Promise<string | undefined> {
  try {
    const row = await prisma.systemConfig.findUnique({
      where: { key },
      select: { value: true },
    });
    if (row?.value && row.value.trim() !== '') return row.value.trim();
  } catch (error) {
    console.warn('[system-settings] fresh read failed (using env fallback):', (error as Error).message);
  }

  const envKey = ENV_FALLBACK[key];
  if (envKey && process.env[envKey] && process.env[envKey]!.trim() !== '') {
    return process.env[envKey]!.trim();
  }

  return defaultValue;
}

/** Limpa cache: chamado pelo PUT depois de salvar */
export function invalidateSystemSettingsCache(): void {
  cache = {};
  cachedAt = 0;
}

/** Lista de chaves conhecidas (pra UI exibir todas mesmo se algumas vazias) */
export const KNOWN_SETTINGS = [
  {
    key: 'n8n_ai_webhook_url',
    label: 'N8N - Webhook IA',
    description: 'URL do N8N que recebe mensagens dos clientes pra IA processar (usado como fallback quando o agente nao tem URL propria).',
    isSecret: false,
    placeholder: 'https://n8n.exemplo.com/webhook/ai',
  },
  {
    key: 'n8n_faq_upload_webhook_url',
    label: 'N8N - Upload FAQ',
    description: 'URL do N8N que recebe arquivos enviados pra base de conhecimento.',
    isSecret: false,
    placeholder: 'https://n8n.exemplo.com/webhook/faq-upload',
  },
  {
    key: 'knowledge_webhook_url',
    label: 'N8N - Sincronia Knowledge Base',
    description: 'URL do N8N que sincroniza FAQs do restaurante pra base de conhecimento.',
    isSecret: false,
    placeholder: 'https://n8n.exemplo.com/webhook/sync-kb',
  },
  {
    key: 'n8n_review_webhook_url',
    label: 'N8N - Webhook de Avaliacoes',
    description: 'URL do N8N que recebe o disparo da coleta de avaliacoes (cron diaria e botao "Disparar agora"). Payload: { apikey, restaurant_id, company_id }.',
    isSecret: false,
    placeholder: 'https://n8n.exemplo.com/webhook/reviews',
  },
  {
    key: 'default_openai_api_key',
    label: 'OpenAI API Key (default)',
    description: 'Chave OpenAI usada quando o restaurante nao tem chave propria configurada.',
    isSecret: true,
    placeholder: 'sk-...',
  },
  // ===== MCP do Reserve Maya (v1.98): uma vez aqui, cada WhatsApp liga num clique =====
  {
    key: 'reserve_maya_mcp_url',
    label: 'Reserve Maya: endereço do MCP',
    description:
      'Endereço do servidor MCP do Reserve Maya. Com ele e a chave abaixo, cada WhatsApp liga o MCP num clique em Agente de IA > Ferramentas > Servidor MCP ("Usar o MCP do Reserve Maya"), sem colar chave.',
    isSecret: false,
    placeholder: 'https://.../mcp',
  },
  {
    key: 'reserve_maya_mcp_token',
    label: 'Reserve Maya: chave do MCP',
    description:
      'Chave de acesso do MCP do Reserve Maya (vai como Authorization: Bearer). Nunca é copiada para as conexões: trocar aqui vale na hora para todos os WhatsApps que usam a chave da plataforma.',
    isSecret: true,
    placeholder: 'Cole a chave do MCP do Reserve Maya',
  },
  // ===== Calendário oficial do Reserve Maya (v1.99): o Chat só lê =====
  {
    key: 'reserve_maya_calendar_url',
    label: 'Reserve Maya: consulta do calendário',
    description:
      'Endereço da Edge Function calendar-query do Reserve Maya. Com ele e a chave abaixo, a Agenda da Casa mostra os dias fechados e a IA nunca anuncia programação num dia fechado. Vazio = desligado.',
    isSecret: false,
    placeholder: 'https://<projeto>.supabase.co/functions/v1/calendar-query',
  },
  {
    key: 'reserve_maya_calendar_token',
    label: 'Reserve Maya: chave da consulta do calendário',
    description: 'Chave para ler o calendário (no Reserve Maya: MAYA_CHAT_TOKEN). Vai como Authorization: Bearer.',
    isSecret: true,
    placeholder: 'Cole a chave MAYA_CHAT_TOKEN',
  },
  {
    key: 'reserve_maya_webhook_secret',
    label: 'Reserve Maya: segredo do aviso de mudança',
    description:
      'Segredo que assina o aviso de mudança do calendário (no Reserve Maya: MAYA_CHAT_WEBHOOK_SECRET). Sem ele, o Chat recusa os avisos. Endereço do aviso: https://<domínio do Chat>/api/webhooks/calendar-sync',
    isSecret: true,
    placeholder: 'Cole o mesmo segredo cadastrado no Reserve Maya',
  },
  // ===== Storage de midia/arquivos (Backblaze B2 / S3) =====
  {
    key: 'b2_endpoint',
    label: 'Storage B2: Endpoint',
    description: 'Endpoint S3 do Backblaze B2. Ex: https://s3.us-west-004.backblazeb2.com',
    isSecret: false,
    placeholder: 'https://s3.us-west-004.backblazeb2.com',
  },
  {
    key: 'b2_bucket_name',
    label: 'Storage B2: Bucket',
    description: 'Nome do bucket onde midia e arquivos de FAQ sao guardados.',
    isSecret: false,
    placeholder: 'crm-media',
  },
  {
    key: 'b2_bucket_region',
    label: 'Storage B2: Regiao',
    description: 'Regiao do bucket. Ex: us-west-004',
    isSecret: false,
    placeholder: 'us-west-004',
  },
  {
    key: 'b2_key_id',
    label: 'Storage B2: Key ID',
    description: 'keyID da Application Key do B2 (comeca com 00...).',
    isSecret: true,
    placeholder: '005...',
  },
  {
    key: 'b2_app_key',
    label: 'Storage B2: App Key',
    description: 'applicationKey (secreta) da Application Key do B2.',
    isSecret: true,
    placeholder: 'K005...',
  },
  {
    key: 'b2_public_url',
    label: 'Storage B2: URL publica',
    description: 'URL publica do bucket (ou CDN). O N8N baixa os arquivos por aqui. Ex: https://crm-media.s3.us-west-004.backblazeb2.com',
    isSecret: false,
    placeholder: 'https://crm-media.s3.us-west-004.backblazeb2.com',
  },
] as const;
