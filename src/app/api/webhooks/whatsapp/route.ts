import { NextRequest } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { prisma } from '@/lib/db';
import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse, badRequestResponse } from '@/lib/api/cors';
import { phoneVariants, canonicalPhone, restaurantIdDaInbox } from '@/lib/api/utils';
import { enqueueInboundMessage, N8N_DEBOUNCE_MS, enqueueTranscription, enqueueMediaProcessing } from '@/lib/queue';
import { despacharParaIA, decidirDestinoIA, ErroDespacho } from '@/lib/maestro/despacho';
import { consumirResumeUrl, emFluxoExterno } from '@/lib/conversations/resume-url';
import { uploadToB2, buildB2Key, MIME_TO_EXT, deleteMediaFromUrl } from '@/lib/storage';
import { publishEvent } from '@/lib/realtime';
import { sendPushToCompany } from '@/lib/push';
import { pauseClientAIByConversation } from '@/lib/api/database';
import { isAiPausedNow } from '@/lib/ai/pause';
import { registrarTurno } from '@/lib/ai/turns';
import { MOTIVOS } from '@/lib/ai/motivos';
import { motivoIaNaoAtende } from '@/lib/ai/so-um-numero';
import { ehEcoDeAviso, ehNumeroDaEquipe } from '@/lib/solicitacoes/avisos';
import { handleApiErrorCors } from '@/lib/api/errors'
import { getSystemSetting } from '@/lib/system-settings'
import { getDecryptedApiKey } from '@/lib/api/api-key-utils'
import { instanciaAdotada } from '@/lib/channels/adapters/uazapi'
import { sistemaDeOrigem } from '@/lib/channels/uazapi-servidores'
import { dataDaMensagem, ESPELHO_HISTORICO_MS, type EspelhoNoPayload } from '@/lib/channels/espelho'
import { pegarTravaEsperando } from '@/lib/queue/distributed-lock'
import { aplicarStatusPendente } from '@/lib/channels/espelho-status'
import { avaliacaoSegura, estadoDaAvaliacao } from '@/lib/avaliacao/regras';

// Schema de validação para o payload da UAZapi
const UAZapiPayloadSchema = z.object({
  instanceName: z.string().min(1, "instanceName is required"),

  chat: z.object({
    phone: z.string().optional(), // Opcional porque grupos não têm phone
    name: z.string().optional(),
    imagePreview: z.union([z.string().url(), z.literal('')]).optional(),
    wa_isGroup: z.boolean().optional(), // Para identificar grupos
  }),
  message: z.object({
    id: z.string().min(1, "message.id is required"),
    messageid: z.string().min(1, "message.messageid is required"),
    fromMe: z.boolean(),
    wasSentByApi: z.boolean().optional().default(false),

    // Campos do remetente (DENTRO de message)
    sender_pn: z.string().optional(), // "5522999120572@s.whatsapp.net"
    senderName: z.string().optional(), // "Thales Faria"
    sender_lid: z.string().optional(), // "161194937679957@lid"

    text: z.string().optional(),
    // Aceitar content como string OU objeto (para mídia)
    content: z.union([
      z.string(),
      z.object({
        URL: z.string().optional(),
        directPath: z.string().optional(),
        mimetype: z.string().optional(),
        fileSHA256: z.string().optional(),
        fileLength: z.number().optional(),
        height: z.number().optional(),
        width: z.number().optional(),
        seconds: z.number().optional(),
        PTT: z.boolean().optional(),
      }).passthrough()
    ]).optional(),
    // Aceitar 'media' como tipo válido
    type: z.enum([
      'text', 'image', 'video', 'audio', 'ptt', 'document',
      'sticker', 'location', 'contact', 'vcard', 'media'
    ]).optional().default('text'),
    messageType: z.string().optional(), // ImageMessage, AudioMessage, etc.
    mediaUrl: z.union([z.string().url(), z.literal('')]).optional(),
    quoted: z.string().optional(), // ID da mensagem respondida (formato novo)
    quotedMsg: z.object({
      id: z.string(),
      messageid: z.string(),
      text: z.string().optional(),
    }).optional(),
    // Meta CTWA (Click to WhatsApp Ads) referral data
    referral: z.object({
      headline: z.string().optional(),
      body: z.string().optional(),
      source_url: z.string().optional(),
      source_id: z.string().optional(),
      source_type: z.string().optional(),
      media_url: z.string().optional(),
      thumbnail_url: z.string().optional(),
      ctwa_clid: z.string().optional(),
    }).passthrough().optional(),
    contextInfo: z.object({
      externalAdReply: z.object({
        title: z.string().optional(),
        body: z.string().optional(),
        sourceUrl: z.string().optional(),
        mediaUrl: z.string().optional(),
        thumbnailUrl: z.string().optional(),
        sourceId: z.string().optional(),
        sourceType: z.string().optional(),
        ctwaClid: z.string().optional(),
      }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  sender: z.object({
    profilePicUrl: z.union([z.string().url(), z.literal('')]).optional(),
  }).optional(),
});

type UAZapiPayload = z.infer<typeof UAZapiPayloadSchema>;

// Ad tracking data from Meta CTWA
interface AdTrackingData {
  ad_id?: string;
  ad_headline?: string;
  ad_body?: string;
  ad_media_url?: string;
  ad_source_url?: string;
  ad_platform: string;
  ctwa_clid?: string;
}

// Interface interna (após adaptação)
interface InternalMessagePayload {
  instance_name: string;
  type: 'incoming' | 'outgoing';
  phone: string;
  whatsapp_lid?: string;
  sender_name?: string;
  is_lid_phone: boolean;
  real_phone?: string;
  message: string;
  message_type: string;
  channel: string;
  media_url?: string;
  profile_picture_url?: string;
  uaz_message_id: string;
  quoted_message_id?: string;
  was_sent_by_api: boolean;
  ad_tracking?: AdTrackingData;
  metadata: Record<string, any>;
}

/**
 * Valida e adapta payload da UAZapi para formato interno
 */
function validateAndAdaptPayload(rawPayload: unknown): {
  success: true;
  data: InternalMessagePayload
} | {
  success: false;
  error: string
} {
  try {
    // Validar payload com Zod
    const validationResult = UAZapiPayloadSchema.safeParse(rawPayload);

    // Ignorar mensagens de grupo
    if (validationResult.success && validationResult.data.chat.wa_isGroup) {
      console.log('[Receive] Ignorando mensagem de grupo');
      return {
        success: false,
        error: 'Group messages are not supported'
      };
    }

    // Validar que phone existe para conversas não-grupo
    if (validationResult.success && (!validationResult.data.chat.phone || validationResult.data.chat.phone === '')) {
      return {
        success: false,
        error: 'chat.phone is required for non-group conversations'
      };
    }

    if (!validationResult.success) {
      const errors = validationResult.error.issues.map(e => `${e.path.join('.')}: ${e.message}`).join('; ');
      console.error('========== [VALIDATION FAILED] ==========');
      console.error('[Zod Errors]', errors);
      console.error('[Failed Payload Keys]', Object.keys(rawPayload || {}));
      console.error('[chat.phone]', (rawPayload as any)?.chat?.phone);
      console.error('[chat.wa_isGroup]', (rawPayload as any)?.chat?.wa_isGroup);
      console.error('[message.sender_pn]', (rawPayload as any)?.message?.sender_pn);
      console.error('========================================');
      return {
        success: false,
        error: `Invalid payload structure: ${errors}`
      };
    }

    const uazPayload = validationResult.data;

    // Detectar tipo real e extrair URL de mídia
    let messageType: string = uazPayload.message.type || 'text';
    let mediaUrl: string | undefined = uazPayload.message.mediaUrl;

    // Detectar messageType de múltiplas fontes (message.messageType OU chat.wa_lastMessageType)
    const rawPayloadAny = rawPayload as any;
    const detectedMessageType = uazPayload.message.messageType
      || rawPayloadAny?.chat?.wa_lastMessageType
      || (uazPayload.message as any).mediaType
      || '';

    console.log('[Type Detection] raw type:', uazPayload.message.type,
                '| message.messageType:', uazPayload.message.messageType,
                '| chat.wa_lastMessageType:', rawPayloadAny?.chat?.wa_lastMessageType,
                '| mediaType:', (uazPayload.message as any).mediaType,
                '| content PTT:', (uazPayload.message.content as any)?.PTT,
                '| resolved:', detectedMessageType);

    // Mapear baseado no messageType detectado
    if (detectedMessageType) {
      const typeMap: Record<string, string> = {
        'ImageMessage': 'image',
        'AudioMessage': 'audio',
        'PttMessage': 'ptt',
        'PTTMessage': 'ptt',
        'VideoMessage': 'video',
        'DocumentMessage': 'document',
        'StickerMessage': 'sticker',
        'LocationMessage': 'location',
      };

      const mappedType = typeMap[detectedMessageType];
      if (mappedType) {
        messageType = mappedType;
        console.log('[Type Detection] Mapped from', detectedMessageType, '→', messageType);
      } else if (messageType === 'media') {
        messageType = 'document';
      }

      // Extrair URL da mídia do objeto content
      if (typeof uazPayload.message.content === 'object' && uazPayload.message.content !== null) {
        mediaUrl = uazPayload.message.content.URL || uazPayload.message.content.directPath || mediaUrl;
      }
    }

    // Detectar PTT pelo campo content.PTT (áudios de voz do WhatsApp)
    if (messageType === 'audio' && typeof uazPayload.message.content === 'object' && (uazPayload.message.content as any)?.PTT === true) {
      messageType = 'ptt';
    }

    // Detectar tipo location também pelo type direto
    if (uazPayload.message.type === 'location' || uazPayload.message.messageType === 'LocationMessage') {
      messageType = 'location';
    }

    // Extrair texto da mensagem (sem fallback de label: estilo WhatsApp: a mídia é o conteúdo)
    const messageText = uazPayload.message.text
      || (typeof uazPayload.message.content === 'string' ? uazPayload.message.content : '')
      || '';

    // Validar que mensagem não está vazia (localização é válida mesmo sem texto)
    if (!messageText && !mediaUrl && messageType !== 'location') {
      return {
        success: false,
        error: 'Message text or media URL is required'
      };
    }

    // Validar tipos de mídia conhecidos
    const supportedMediaTypes = ['image', 'video', 'audio', 'ptt', 'document', 'sticker'];
    if (mediaUrl && !supportedMediaTypes.includes(messageType)) {
      console.warn(`[Validation] Unknown media type: ${messageType}, treating as document`);
      messageType = 'document';
    }

    // Mapear fromMe para type
    const type = uazPayload.message.fromMe ? 'outgoing' : 'incoming';

    // Extrair sender_pn, sender_lid e senderName de dentro de message
    const senderPnJid = uazPayload.message.sender_pn;
    const senderLidJid = uazPayload.message.sender_lid;
    const senderName = uazPayload.message.senderName;
    const chatPhone = uazPayload.chat.phone;
    const chatName = uazPayload.chat.name;

    console.log('[Webhook Debug] fromMe:', uazPayload.message.fromMe,
                'sender_pn:', senderPnJid,
                'sender_lid:', senderLidJid,
                'chat.phone:', chatPhone);

    // 1º: Determinar fonte do telefone baseado em fromMe
    let phoneFromPn: string | undefined;
    let lidNumeric: string | undefined;
    let phone: string;
    let isLid = false;
    let clientName: string | undefined;

    if (uazPayload.message.fromMe) {
      console.log('[Outgoing Message] Using chat.phone as client phone');
      const rawChatPhone = chatPhone;
      if (!rawChatPhone) {
        return {
          success: false,
          error: 'chat.phone is required for outgoing messages'
        };
      }
      phone = rawChatPhone.split('@')[0].replace(/\D/g, '');
      clientName = chatName || undefined;

      console.log('[Phone Final] Outgoing - phone:', phone, 'no LID capture (client identified by phone only)');
    } else {
      console.log('[Incoming Message] Using sender_pn/sender_lid as client phone');

      if (senderPnJid) {
        phoneFromPn = senderPnJid.split('@')[0].replace(/\D/g, '');
        console.log('[Phone Extraction] From sender_pn:', phoneFromPn);
      }

      if (senderLidJid) {
        lidNumeric = senderLidJid.split('@')[0].replace(/\D/g, '');
        console.log('[LID Extraction] From sender_lid:', lidNumeric);
      }

      if (phoneFromPn) {
        phone = phoneFromPn;
        console.log('[Phone Final] Using sender_pn:', phone);
      } else if (lidNumeric) {
        phone = lidNumeric;
        if (phone.length === 14) {
          isLid = true;
          console.log('[LID Detection] Phone is a LID (14 digits):', phone);
        }
        console.log('[Phone Final] Using sender_lid number:', phone, 'isLid:', isLid);
      } else if (chatPhone) {
        phone = chatPhone.split('@')[0].replace(/\D/g, '');
        console.log('[Phone Final] Using chat.phone (fallback):', phone);
      } else {
        return {
          success: false,
          error: 'No valid phone number found in message'
        };
      }

      clientName = senderName || chatName;
    }

    if (phone.length < 10 || phone.length > 15) {
      return {
        success: false,
        error: `Invalid phone number format (length: ${phone.length})`
      };
    }

    const whatsappLid: string | undefined = lidNumeric;

    console.log('[Final Values] phone:', phone,
                'whatsapp_lid:', whatsappLid,
                'sender_name:', clientName,
                'fromMe:', uazPayload.message.fromMe);

    // Extrai o ID da mensagem citada/respondida. UAZapi entrega o quoted ID
    // em vários formatos dependendo do tipo de mensagem e versao do provider;
    // varremos todos os caminhos conhecidos ate achar.
    const msgAny: any = uazPayload.message;
    const contentAny: any = typeof msgAny.content === 'object' && msgAny.content !== null ? msgAny.content : {};
    const rawQuotedId: string | undefined =
      msgAny.quoted ||
      msgAny.quotedMsg?.messageid ||
      msgAny.quotedMessageId ||
      msgAny.quoted_msg_id ||
      msgAny.contextInfo?.stanzaId ||
      msgAny.contextInfo?.quotedMessage?.id ||
      contentAny.contextInfo?.stanzaId ||
      contentAny.contextInfo?.quotedMessage?.id ||
      contentAny.stanzaId ||
      undefined;

    // Normaliza: UAZapi pode devolver "owner:stanzaID"; no DB guardamos so stanzaID
    // (fix 5f9b283 garante isso pra mensagens novas). Mantemos o comportamento
    // simetrico aqui pra que o match em findFirst sempre funcione.
    const quotedMessageId: string | undefined =
      typeof rawQuotedId === 'string' && rawQuotedId.includes(':')
        ? rawQuotedId.split(':').pop()
        : rawQuotedId;

    if (quotedMessageId) {
      console.log('[Reply Detection] quoted_message_id:', quotedMessageId, '(raw:', rawQuotedId, ')');
    } else if (msgAny.contextInfo || contentAny.contextInfo || msgAny.quotedMsg) {
      // Ajuda a diagnosticar quando há sinal de reply mas nao extraimos o ID
      console.warn('[Reply Detection] contextInfo presente mas quoted_id nao extraido. Chaves:',
        Object.keys(msgAny.contextInfo || contentAny.contextInfo || msgAny.quotedMsg || {}));
    }

    if (mediaUrl) {
      try {
        new URL(mediaUrl);
      } catch {
        console.warn(`[Validation] Invalid media URL: ${mediaUrl}`);
      }
    }

    // Extract Meta CTWA ad tracking data
    let adTracking: AdTrackingData | undefined;
    const referral = uazPayload.message.referral;
    const extAdReply = uazPayload.message.contextInfo?.externalAdReply;
    // Also check raw payload for non-schema fields
    const rawRef = (rawPayload as any)?.message?.referral;
    const rawCtx = (rawPayload as any)?.message?.contextInfo?.externalAdReply;

    if (referral || extAdReply || rawRef || rawCtx) {
      const ref = referral || rawRef;
      const ext = extAdReply || rawCtx;
      adTracking = {
        ad_id: ref?.source_id || ext?.sourceId,
        ad_headline: ref?.headline || ext?.title,
        ad_body: ref?.body || ext?.body,
        ad_media_url: ref?.media_url || ref?.thumbnail_url || ext?.mediaUrl || ext?.thumbnailUrl,
        ad_source_url: ref?.source_url || ext?.sourceUrl,
        ad_platform: 'meta',
        ctwa_clid: ref?.ctwa_clid || ext?.ctwaClid,
      };
      console.log('[Ad Tracking] CTWA data detected:', JSON.stringify(adTracking));
    }

    return {
      success: true,
      data: {
        instance_name: uazPayload.instanceName,
        type,
        phone,
        whatsapp_lid: whatsappLid,
        sender_name: clientName,
        is_lid_phone: isLid,
        real_phone: phoneFromPn,
        message: messageText,
        message_type: messageType,
        channel: 'whatsapp',
        media_url: mediaUrl,
        profile_picture_url: uazPayload.chat?.imagePreview,
        uaz_message_id: uazPayload.message.messageid,
        quoted_message_id: quotedMessageId,
        was_sent_by_api: uazPayload.message.wasSentByApi || false,
        ad_tracking: adTracking,
        metadata: {
          uaz_full_id: uazPayload.message.id,
          chat_name: uazPayload.chat.name,
          sender_name: senderName,
          sender_pn: senderPnJid,
          sender_lid: senderLidJid,
          validated: true,
          validation_timestamp: new Date().toISOString(),
          ...(messageType === 'location' && typeof uazPayload.message.content === 'object' && uazPayload.message.content !== null ? {
            latitude: (uazPayload.message.content as any).degreesLatitude || (uazPayload.message.content as any).latitude,
            longitude: (uazPayload.message.content as any).degreesLongitude || (uazPayload.message.content as any).longitude,
            address: (uazPayload.message.content as any).address || (uazPayload.message.content as any).name,
            name: (uazPayload.message.content as any).name,
          } : {}),
          ...(messageType === 'document' && typeof uazPayload.message.content === 'object' && uazPayload.message.content !== null ? {
            docName: (uazPayload.message.content as any).fileName
              || (uazPayload.message.content as any).title
              || (uazPayload.message.content as any).name
              || null,
            fileSize: (uazPayload.message.content as any).fileLength
              || (uazPayload.message.content as any).fileSize
              || null,
            mimeType: (uazPayload.message.content as any).mimetype || null,
          } : {}),
        },
      }
    };
  } catch (error) {
    console.error('[Validation] Unexpected error during validation:', error);
    return {
      success: false,
      error: 'Erro interno do servidor'
    };
  }
}

/**
 * Download de mídia do UAZapi usando endpoint /message/download
 */
async function downloadMediaFromWhatsApp(
  messageId: string,
  instanceApiKey: string,
  instanceApiUrl: string
): Promise<{ data: string; mimeType: string } | null> {
  try {
    console.log('[Media Download] Requesting media from UAZapi, messageId:', messageId);

    const response = await fetch(`${instanceApiUrl}/message/download`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'token': instanceApiKey,
      },
      body: JSON.stringify({
        id: messageId,
        return_base64: true,
        generate_mp3: false,
        return_link: false,
        transcribe: false,
        download_quoted: false,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Media Download] UAZapi error:', response.status, errorText);
      return null;
    }

    const result = await response.json();

    // Nao logar o response completo: contem base64 do arquivo (pesado/sensivel).
    console.log('[Media Download] Response keys:', Object.keys(result));

    const base64Data = result.base64Data || result.base64 || result.data || result.file || result.content;
    const mimeType = result.mimetype || result.mimeType || result.mime_type || 'application/octet-stream';

    if (!base64Data) {
      console.error('[Media Download] No base64 data found in response');
      console.error('[Media Download] Available fields:', Object.keys(result));
      return null;
    }

    return {
      data: base64Data,
      mimeType: mimeType,
    };
  } catch (error) {
    console.error('[Media Download] Exception:', error);
    return null;
  }
}

/**
 * Upload de mídia para o Backblaze B2 (S3-compatible)
 */
async function uploadMediaToStorage(
  base64Data: string,
  messageType: string,
  companyId: string,
  conversationId: string,
  mimeType: string
): Promise<string | null> {
  try {
    console.log('[Storage Upload] Starting B2 upload, type:', messageType, 'mime:', mimeType);

    const buffer = Buffer.from(base64Data, 'base64');
    const extension = MIME_TO_EXT[mimeType] || mimeType.split('/')[1] || 'bin';
    const key = buildB2Key(messageType, companyId, conversationId, extension);

    const publicUrl = await uploadToB2(buffer, key, mimeType);

    console.log('[Storage Upload] B2 success, url:', publicUrl);
    return publicUrl;
  } catch (error) {
    console.error('[Storage Upload] B2 Exception:', error);
    return null;
  }
}

/**
 * Transcreve áudio diretamente via OpenAI Whisper API usando base64
 */
async function transcribeAudioWithWhisper(
  base64Data: string,
  mimeType: string,
  openAiKey: string
): Promise<string | null> {
  try {
    console.log('[Whisper] Starting direct transcription, mimeType:', mimeType, 'base64 length:', base64Data.length);

    const buffer = Buffer.from(base64Data, 'base64');
    const bytes = new Uint8Array(buffer);

    const extMap: Record<string, string> = {
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/wav': 'wav',
      'audio/webm': 'webm',
      'audio/x-m4a': 'm4a',
    };
    const ext = extMap[mimeType] || 'ogg';

    const formData = new FormData();
    const blob = new Blob([bytes], { type: mimeType });
    formData.append('file', blob, `audio.${ext}`);
    formData.append('model', 'whisper-1');
    formData.append('language', 'pt');

    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${openAiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Whisper] API error:', response.status, errorText);
      return null;
    }

    const result = await response.json();
    const transcription = result.text;

    if (transcription && transcription.trim()) {
      console.log('[Whisper] ✅ Transcription success:', transcription.substring(0, 100));
      return transcription.trim();
    } else {
      console.warn('[Whisper] Empty transcription returned');
      return null;
    }
  } catch (error) {
    console.error('[Whisper] Exception:', error);
    return null;
  }
}

/**
 * Transcreve uma mensagem de áudio usando UAZapi + OpenAI (método legado)
 */
async function transcribeAudioViaUazapi(
  uazMessageId: string,
  instanceApiKey: string,
  apiUrl: string,
  openAiKey: string
): Promise<string | null> {
  try {
    console.log('[Transcription UAZapi] Starting for message:', uazMessageId);

    const transcriptionUrl = `${apiUrl}/message/download`;
    const response = await fetch(transcriptionUrl, {
      method: 'POST',
      headers: {
        'token': instanceApiKey,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        id: uazMessageId,
        return_base64: false,
        generate_mp3: false,
        return_link: false,
        transcribe: true,
        openai_apikey: openAiKey,
        download_quoted: false,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Transcription UAZapi] API error:', response.status, errorText);
      return null;
    }

    const data = await response.json();
    console.log('[Transcription UAZapi] Response keys:', Object.keys(data));
    const transcription = data.transcription || data.text;

    if (transcription) {
      console.log('[Transcription UAZapi] Success:', transcription.substring(0, 100));
      return transcription;
    } else {
      console.warn('[Transcription UAZapi] No transcription in response, keys:', Object.keys(data));
      return null;
    }
  } catch (error) {
    console.error('[Transcription UAZapi] Exception:', error);
    return null;
  }
}

export async function OPTIONS(req: NextRequest) {
  return handleCors(req) || jsonResponse(null);
}

export async function POST(req: NextRequest) {
  // Trava do buscar-ou-criar contato/conversa (passos 2 e 3); solta no catch se der erro.
  let soltarTravaContato: () => Promise<void> = async () => {};
  try {
    // Seguranca OPT-IN: se WHATSAPP_WEBHOOK_SECRET estiver setado, exige ?token=
    // igual (timing-safe). Sem o env, mantem compat (aceita como hoje): assim
    // ativa a protecao sem quebrar a integracao UAZapi ate reconfigurar a URL.
    const webhookSecret = process.env.WHATSAPP_WEBHOOK_SECRET;
    if (webhookSecret) {
      const provided = Buffer.from(req.nextUrl.searchParams.get('token') || '');
      const expected = Buffer.from(webhookSecret);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
    }

    // Parse e validar payload RAW da UAZapi
    const rawPayload = await req.json();

    const eventType: string | undefined = rawPayload?.EventType;
    const eventTypeLower = (eventType || '').toLowerCase();
    const instanceName: string | undefined = rawPayload?.instanceName;

    // Eventos de sistema/baixo-valor: ignorados ou logados de forma curta
    // Sao numerosos e poluem o log se entrarem no fluxo verbose normal.
    const systemEvents = ['connection', 'status', 'qrcode', 'presence', 'typing', 'connected', 'disconnected', 'connecting'];
    if (eventType && systemEvents.includes(eventTypeLower)) {
      // 1 linha so: eventos sistema sao alta-frequencia e nao mudam estado da app
      return jsonResponse({ status: 'ignored', reason: 'system_event', event_type: eventType });
    }

    // Eventos que tem handler proprio mais abaixo mas nao precisam do log
    // verboso de mensagem (todos os campos de message vem `undefined` neles).
    // Continuam sendo processados normalmente: so nao sujam o log.
    const lowVerbosityEvents = ['messages_update', 'message_update'];
    const isLowVerbosity = lowVerbosityEvents.includes(eventTypeLower);

    // Log detalhado: somente pra eventos relevantes (mensagens recebidas/enviadas).
    // Pra status updates, transcricoes, etc: log resumido de 1 linha.
    if (isLowVerbosity || rawPayload.type === 'ReadReceipt' || rawPayload.type === 'TranscribedMessage') {
      const messageIds = rawPayload?.event?.MessageIDs || rawPayload?.message?.id || '';
      console.log(
        `[Webhook] ${eventType || rawPayload.type} instance=${instanceName} state=${rawPayload.state || ''} ids=${Array.isArray(messageIds) ? messageIds.length : (messageIds ? 1 : 0)}`
      );
    } else {
      const debugInfo = {
        EventType: eventType,
        instanceName,
        chatPhone: rawPayload?.chat?.phone,
        chatName: rawPayload?.chat?.name,
        isGroup: rawPayload?.chat?.wa_isGroup,
        messageId: rawPayload?.message?.id,
        messageFromMe: rawPayload?.message?.fromMe,
        messageType: rawPayload?.message?.type,
        messageText:
          rawPayload?.message?.text?.substring(0, 50) ||
          (typeof rawPayload?.message?.content === 'string' ? rawPayload.message.content.substring(0, 50) : ''),
        senderPn: rawPayload?.message?.sender_pn,
        senderName: rawPayload?.message?.senderName,
        senderLid: rawPayload?.message?.sender_lid,
      };

      console.log('========== [WEBHOOK RECEIVED] ==========');
      console.log('[Event]', debugInfo.EventType);
      console.log('[Instance]', debugInfo.instanceName);
      console.log('[Chat] phone:', debugInfo.chatPhone, '| name:', debugInfo.chatName, '| isGroup:', debugInfo.isGroup);
      console.log('[Message] id:', debugInfo.messageId, '| fromMe:', debugInfo.messageFromMe, '| type:', debugInfo.messageType);
      console.log('[Message] text:', debugInfo.messageText);
      console.log('[Sender] pn:', debugInfo.senderPn, '| name:', debugInfo.senderName, '| lid:', debugInfo.senderLid);
      console.log('========================================');
    }

    // Dump do payload cru: opt-in via env. Util pra debug pontual sem encher o log
    // em producao (UazAPI manda payload BEM grande em mensagens de midia).
    if (process.env.WHATSAPP_DEBUG_VERBOSE === '1') {
      console.log('[Receive] Full raw payload:', JSON.stringify(rawPayload, null, 2));
    }

    // ===== PROCESSAMENTO DE TRANSCRIÇÃO AUTOMÁTICA DA UAZAPI =====
    if (rawPayload.type === 'TranscribedMessage' && rawPayload.state === 'Transcribed' && rawPayload.event?.Text) {
      console.log('[TranscribedMessage] Received transcription from UAZapi');
      console.log('[TranscribedMessage] Text:', rawPayload.event.Text);
      console.log('[TranscribedMessage] MessageIDs:', rawPayload.event.MessageIDs);

      const transcriptionText = rawPayload.event.Text as string;
      const messageIds = (rawPayload.event.MessageIDs || []) as string[];

      if (messageIds.length === 0) {
        console.log('[TranscribedMessage] No MessageIDs found, ignoring');
        return jsonResponse({ status: 'ignored', reason: 'no_message_ids' });
      }

      // Localizar a mensagem original pelo uaz_message_id
      let originalMessage: any = null;

      for (const msgId of messageIds) {
        // Tentar buscar pelo ID exato
        const exactMatch = await prisma.message.findFirst({
          where: { uazMessageId: msgId },
          select: { id: true, conversationId: true, messageText: true, metadata: true, senderType: true },
        });

        if (exactMatch) {
          originalMessage = exactMatch;
          console.log('[TranscribedMessage] Found message by exact match:', msgId);
          break;
        }

        // Tentar buscar por sufixo (formato phone:id)
        const suffixMatches = await prisma.message.findMany({
          where: { uazMessageId: { endsWith: msgId } },
          select: { id: true, conversationId: true, messageText: true, metadata: true, senderType: true },
          take: 1,
        });

        if (suffixMatches && suffixMatches.length > 0) {
          originalMessage = suffixMatches[0];
          console.log('[TranscribedMessage] Found message by suffix match:', msgId);
          break;
        }
      }

      if (!originalMessage) {
        console.log('[TranscribedMessage] Original message not found in DB for IDs:', messageIds);
        return jsonResponse({ status: 'not_found', reason: 'original_message_not_found', message_ids: messageIds });
      }

      // Atualizar a mensagem com a transcrição
      const existingMetadata = (originalMessage.metadata || {}) as Record<string, any>;
      const updatedMetadata = {
        ...existingMetadata,
        transcription: transcriptionText,
        transcription_source: 'uazapi_auto',
        transcribed_at: new Date().toISOString(),
      };

      await prisma.message.update({
        where: { id: originalMessage.id },
        data: {
          messageText: transcriptionText,
          metadata: updatedMetadata,
        },
      });

      console.log('[TranscribedMessage] Message updated with transcription:', originalMessage.id);

      return jsonResponse({ status: 'transcription_processed', message_id: originalMessage.id });
    }
    // ===== FIM: PROCESSAMENTO DE TRANSCRIÇÃO AUTOMÁTICA =====

    // Ignorar webhooks sem estrutura de mensagem válida (exceto ReadReceipt que é tratado abaixo)
    if (!rawPayload.chat && !rawPayload.message && rawPayload.type !== 'ReadReceipt') {
      console.log(`[Receive] Ignoring non-message webhook: ${rawPayload.EventType || rawPayload.type || 'unknown'}`);
      return jsonResponse({ status: 'ignored', reason: 'not_a_message', event_type: rawPayload.EventType || rawPayload.type });
    }

    // ===== PROCESSAMENTO DE READ RECEIPTS =====
    if (rawPayload.type === 'ReadReceipt' && rawPayload.event?.MessageIDs) {
      console.log('[ReadReceipt] Processing message status update...');

      const messageIds = rawPayload.event.MessageIDs as string[];
      const state = rawPayload.state;

      let readStatus: 'sent' | 'delivered' | 'read' = 'sent';
      if (state === 'Delivered') {
        readStatus = 'delivered';
      } else if (state === 'Read') {
        readStatus = 'read';
      }

      console.log(`[ReadReceipt] Updating ${messageIds.length} messages to status: ${readStatus}`);
      console.log(`[ReadReceipt] Message IDs from webhook:`, messageIds);

      // Try exact match first
      const updateResult = await prisma.message.updateMany({
        where: { uazMessageId: { in: messageIds } },
        data: {
          readStatus,
          ...(state === 'Read' ? { readAt: new Date() } : {}),
        },
      });

      let updatedCount = updateResult.count;

      // If no exact match found, try suffix match
      if (updatedCount === 0 && messageIds.length > 0) {
        console.log('[ReadReceipt] No exact match found, trying suffix match...');

        for (const msgId of messageIds) {
          const suffixResult = await prisma.message.updateMany({
            where: { uazMessageId: { endsWith: msgId } },
            data: {
              readStatus,
              ...(state === 'Read' ? { readAt: new Date() } : {}),
            },
          });

          if (suffixResult.count > 0) {
            console.log(`[ReadReceipt] Found ${suffixResult.count} messages with suffix match for ${msgId}`);
            updatedCount += suffixResult.count;
          }
        }
      }

      console.log(`[ReadReceipt] Successfully updated ${updatedCount} messages`);

      // Publica eventos realtime para as mensagens afetadas
      if (updatedCount > 0) {
        const updated = await prisma.message.findMany({
          where: {
            OR: [
              { uazMessageId: { in: messageIds } },
              ...messageIds.map((mid) => ({ uazMessageId: { endsWith: mid } })),
            ],
          },
          select: {
            id: true,
            conversationId: true,
            conversation: { select: { companyId: true } },
          },
        });
        await Promise.all(updated.map(m =>
          publishEvent(m.conversation.companyId, {
            type: 'message:update',
            conversationId: m.conversationId,
            messageId: m.id,
            patch: { readStatus, ...(state === 'Read' ? { readAt: new Date().toISOString() } : {}) },
          })
        ));
      }

      return jsonResponse({
        success: true,
        message: 'Message status updated',
        updated_count: updatedCount,
        status: readStatus,
      });
    }
    // ===== FIM: PROCESSAMENTO DE READ RECEIPTS =====

    // ===== PROCESSAMENTO DE DELETE / REVOKE DE MENSAGEM =====
    // UazAPI pode sinalizar revoke de varias formas:
    //   1. rawPayload.type === 'MessageUpdate' com state === 'Revoked'/'Deleted'
    //   2. message.messageType === 'ProtocolMessage' com type REVOKE
    //   3. rawPayload.EventType === 'messages.delete'
    const isDeleteEvent = (() => {
      if (rawPayload.type === 'MessageUpdate' && ['Revoked', 'Deleted', 'revoked', 'deleted'].includes(rawPayload.state)) return true;
      if (['messages.delete', 'message.revoke', 'message.delete'].includes((rawPayload.EventType || '').toLowerCase())) return true;
      const msgType = rawPayload.message?.messageType || rawPayload.message?.type;
      if (msgType === 'ProtocolMessage') {
        const protocolType = rawPayload.message?.content?.type || rawPayload.message?.content?.protocolType;
        if (protocolType === 'REVOKE' || protocolType === 0) return true;
      }
      return false;
    })();

    if (isDeleteEvent) {
      // Coleta IDs da mensagem alvo: pode vir em varios campos
      const targetIds: string[] = [
        ...(rawPayload.event?.MessageIDs || []),
        rawPayload.message?.content?.key?.id,
        rawPayload.message?.content?.stanzaId,
        rawPayload.message?.content?.messageId,
        rawPayload.message?.quoted,
        rawPayload.message?.quotedMsg?.messageid,
      ].filter((v: unknown): v is string => typeof v === 'string' && v.length > 0);

      if (targetIds.length === 0) {
        console.log('[MessageDelete] Evento de delete sem IDs alvo, ignorando');
        return jsonResponse({ status: 'ignored', reason: 'no_target_ids' });
      }

      console.log('[MessageDelete] Deletando mensagens com uazMessageIds:', targetIds);

      // Primeiro busca as mensagens (para pegar companyId/conversationId e publicar o evento)
      const toDelete = await prisma.message.findMany({
        where: {
          OR: [
            { uazMessageId: { in: targetIds } },
            ...targetIds.map((tid) => ({ uazMessageId: { endsWith: tid } })),
          ],
        },
        select: {
          id: true,
          conversationId: true,
          mediaUrl: true,
          conversation: { select: { companyId: true } },
        },
      });

      if (toDelete.length === 0) {
        console.log('[MessageDelete] Nenhuma mensagem encontrada para os IDs');
        return jsonResponse({ success: true, deleted_count: 0 });
      }

      const ids = toDelete.map((m) => m.id);
      const deleted = await prisma.message.deleteMany({ where: { id: { in: ids } } });
      const deletedCount = deleted.count;

      // Cleanup das midias no B2 e publica evento realtime
      await Promise.all(toDelete.map(async (m) => {
        if (m.mediaUrl) {
          deleteMediaFromUrl(m.mediaUrl).catch(() => {});
        }
        await publishEvent(m.conversation.companyId, {
          type: 'message:delete',
          conversationId: m.conversationId,
          messageId: m.id,
        });
      }));

      console.log(`[MessageDelete] Deletadas ${deletedCount} mensagens`);

      return jsonResponse({
        success: true,
        message: 'Message(s) deleted',
        deleted_count: deletedCount,
      });
    }
    // ===== FIM: PROCESSAMENTO DE DELETE / REVOKE =====

    // ===== FAST PATH: Validate format and enqueue for async processing =====
    // This allows the webhook to respond in <5ms even under 5000+ concurrent messages
    const isQueueProcessed = req.headers.get('x-queue-processed') === 'true';
    const validationResult = validateAndAdaptPayload(rawPayload);

    if (!validationResult.success) {
      console.error('[Receive] Validation failed:', (validationResult as any).error);
      return jsonResponse({
        success: false,
        error: 'Erro de validação',
      }, 400);
    }

    // If NOT already processed by queue worker, enqueue and return fast
    if (!isQueueProcessed) {
      try {
        await enqueueInboundMessage({
          rawPayload: rawPayload as Record<string, unknown>,
          receivedAt: new Date().toISOString(),
        });
        console.log('[Receive] Message enqueued for async processing');
        return jsonResponse({ success: true, message: 'Message queued for processing' });
      } catch (queueError) {
        console.error('[Receive] Failed to enqueue, falling back to sync processing:', queueError);
        // Fall through to synchronous processing if Redis/queue is unavailable
      }
    }

    // ===== SYNCHRONOUS PROCESSING (queue worker callback or fallback) =====
    const payload = (validationResult as { success: true; data: InternalMessagePayload }).data;

    // Verificar duplicata por uaz_message_id
    const existingMessage = await prisma.message.findFirst({
      where: { uazMessageId: payload.uaz_message_id },
      select: { id: true },
    });

    if (existingMessage) {
      console.log('Duplicate message detected:', payload.uaz_message_id);
      return jsonResponse({
        success: true,
        message: 'Duplicate message ignored',
        message_id: existingMessage.id
      });
    }

    // 1. Buscar company_id e ID da inbox através da tabela inboxes
    const instance = await prisma.inbox.findFirst({
      where: { instanceName: payload.instance_name },
      select: { id: true, companyId: true, isActive: true },
    });

    if (!instance) {
      console.error('WhatsApp instance not found:', payload.instance_name);
      return jsonResponse({
        error: `WhatsApp instance "${payload.instance_name}" not found. Please check if the instance is properly configured.`
      }, 404);
    }

    if (!instance.isActive) {
      console.warn('WhatsApp instance is inactive:', payload.instance_name);
      return jsonResponse({
        error: `WhatsApp instance "${payload.instance_name}" is inactive`
      }, 403);
    }

    const companyId = instance.companyId;
    const inboxId = instance.id; // FK pra vincular conversa a inbox
    console.log('Found company via inbox:', companyId, 'inbox:', inboxId);

    // Eco do aviso que o CRM mandou para a equipe (Solicitacoes): nao e conversa
    // de cliente. Ignora ANTES de criar contato/conversa para o numero da equipe.
    if (payload.type === 'outgoing' && (await ehEcoDeAviso(payload.uaz_message_id))) {
      return jsonResponse({ success: true, message: 'Aviso da equipe ignorado', uaz_message_id: payload.uaz_message_id });
    }

    // Trava por contato: mensagens do MESMO telefone chegam juntas e a fila as
    // processa em paralelo; cada uma achava "nenhum contato/conversa" e criava
    // o seu (conversas duplicadas, mensagens espalhadas). Os passos 2 e 3
    // (buscar-ou-criar contato e conversa) rodam um por vez por restaurante +
    // telefone. Solta logo depois do passo 3 (e no catch, se der erro).
    soltarTravaContato = await pegarTravaEsperando(
      `inbound-contato:${companyId}:${payload.is_lid_phone ? payload.phone : canonicalPhone(payload.phone)}`,
      30,
      15_000
    );

    // 2. Buscar ou criar cliente
    let clientId: string;
    let existingClient: any = null;

    // CENÁRIO 1: Phone é LID (14 dígitos)
    if (payload.is_lid_phone) {
      console.log('[LID Scenario] Phone is LID, searching by whatsapp_lid:', payload.phone);

      const clientByLid = await prisma.client.findFirst({
        where: { companyId, whatsappLid: payload.phone },
        select: { id: true, firstName: true, phone: true, whatsappLid: true, avatarUrl: true },
      });

      if (clientByLid) {
        clientId = clientByLid.id;
        existingClient = clientByLid;
        console.log('[LID Scenario] Found client by LID:', clientId);

        if (payload.real_phone && payload.real_phone !== clientByLid.phone) {
          await prisma.client.update({ where: { id: clientId }, data: { phone: payload.real_phone } });
          console.log('[LID Scenario] Updated phone from LID to real phone:', payload.real_phone);
        }

        if (payload.profile_picture_url && payload.profile_picture_url !== clientByLid.avatarUrl) {
          await prisma.client.update({ where: { id: clientId }, data: { avatarUrl: payload.profile_picture_url } });
          console.log('[LID Scenario] Updated avatar_url');
        }

        if (payload.sender_name &&
            (clientByLid.firstName === clientByLid.phone ||
             clientByLid.firstName === 'Novo Cliente' ||
             !clientByLid.firstName)) {
          await prisma.client.update({ where: { id: clientId }, data: { firstName: payload.sender_name } });
          console.log('[LID Scenario] Updated name from senderName:', payload.sender_name);
        }
      } else {
        console.log('[LID Scenario] Client not found, creating new with LID');
        const clientName = payload.sender_name || payload.metadata?.chat_name || payload.phone;

        const newClient = await prisma.client.create({
          data: {
            companyId,
            phone: payload.real_phone || payload.phone,
            whatsappLid: payload.phone,
            firstName: clientName,
            source: payload.ad_tracking ? `meta_ad` : (payload.channel || 'whatsapp'),
            avatarUrl: payload.profile_picture_url || null,
            ...(payload.ad_tracking ? {
              utmSource: 'meta',
              utmMedium: 'ctwa',
              adId: payload.ad_tracking.ad_id,
              adHeadline: payload.ad_tracking.ad_headline,
              adBody: payload.ad_tracking.ad_body,
              adMediaUrl: payload.ad_tracking.ad_media_url,
              adSourceUrl: payload.ad_tracking.ad_source_url,
              adPlatform: payload.ad_tracking.ad_platform,
            } : {}),
          },
          select: { id: true },
        });

        clientId = newClient.id;
        existingClient = newClient;
        console.log('[LID Scenario] Created client with LID:', payload.phone, 'and real phone:', payload.real_phone, payload.ad_tracking ? '(from Meta ad)' : '');
      }
    } else {
      // CENÁRIO 2: Phone é número normal (10-13 dígitos)
      console.log('[Normal Scenario] Phone is regular number:', payload.phone);

      // Gera todas as variações (com/sem 9 na frente) para matching robusto
      const variants = phoneVariants(payload.phone);
      const orConditions: any[] = [{ phone: { in: variants } }];
      if (payload.whatsapp_lid) {
        orConditions.push({ whatsappLid: payload.whatsapp_lid });
      }

      const clients = await prisma.client.findMany({
        where: { companyId, OR: orConditions },
        select: { id: true, firstName: true, phone: true, whatsappLid: true, avatarUrl: true },
        orderBy: { createdAt: 'asc' },
        take: 1,
      });

      existingClient = clients[0] || null;
      console.log('[Client Search] By phone/lid:', payload.phone, payload.whatsapp_lid, 'Found:', !!existingClient);

      if (existingClient) {
        clientId = existingClient.id;
        console.log('[Normal Scenario] Found existing client:', clientId);

        if (payload.whatsapp_lid && !existingClient.whatsappLid) {
          await prisma.client.update({ where: { id: clientId }, data: { whatsappLid: payload.whatsapp_lid } });
          console.log('[Client Update] Added whatsapp_lid:', payload.whatsapp_lid);
        }

        if (payload.profile_picture_url && payload.profile_picture_url !== existingClient.avatarUrl) {
          await prisma.client.update({ where: { id: clientId }, data: { avatarUrl: payload.profile_picture_url } });
          console.log('[Client Update] Updated avatar');
        }

        if (payload.sender_name &&
            (existingClient.firstName === existingClient.phone ||
             existingClient.firstName === 'Novo Cliente' ||
             !existingClient.firstName)) {
          await prisma.client.update({ where: { id: clientId }, data: { firstName: payload.sender_name } });
          console.log('[Client Update] Updated name from senderName:', payload.sender_name);
        }
      } else {
        const clientName = payload.sender_name || payload.metadata?.chat_name || payload.phone;

        const newClient = await prisma.client.create({
          data: {
            companyId,
            phone: canonicalPhone(payload.phone),
            whatsappLid: payload.whatsapp_lid,
            firstName: clientName,
            source: payload.ad_tracking ? `meta_ad` : (payload.channel || 'whatsapp'),
            avatarUrl: payload.profile_picture_url || null,
            ...(payload.ad_tracking ? {
              utmSource: 'meta',
              utmMedium: 'ctwa',
              adId: payload.ad_tracking.ad_id,
              adHeadline: payload.ad_tracking.ad_headline,
              adBody: payload.ad_tracking.ad_body,
              adMediaUrl: payload.ad_tracking.ad_media_url,
              adSourceUrl: payload.ad_tracking.ad_source_url,
              adPlatform: payload.ad_tracking.ad_platform,
            } : {}),
          },
          select: { id: true },
        });

        clientId = newClient.id;
        existingClient = newClient;
        console.log('[Normal Scenario] Created new client:', clientName, payload.ad_tracking ? '(from Meta ad)' : '');
      }
    }

    // 2.5 Update ad tracking on existing client if this message has ad data and client doesn't have it yet
    if (payload.ad_tracking && clientId && existingClient) {
      const currentClient = await prisma.client.findUnique({
        where: { id: clientId },
        select: { adId: true },
      });
      if (currentClient && !currentClient.adId) {
        await prisma.client.update({
          where: { id: clientId },
          data: {
            source: 'meta_ad',
            utmSource: 'meta',
            utmMedium: 'ctwa',
            adId: payload.ad_tracking.ad_id,
            adHeadline: payload.ad_tracking.ad_headline,
            adBody: payload.ad_tracking.ad_body,
            adMediaUrl: payload.ad_tracking.ad_media_url,
            adSourceUrl: payload.ad_tracking.ad_source_url,
            adPlatform: payload.ad_tracking.ad_platform,
          },
        });
        console.log('[Ad Tracking] Updated existing client with ad data:', clientId);
      }
    }

    // 3. Buscar conversa ATIVA; sem ativa, reabrir a fechada; sem nenhuma, criar.
    // A ativa vem primeiro: antes, mensagem do cliente reabria uma fechada
    // MESMO havendo ativa, e cliente com 2+ conversas fechadas tinha as
    // mensagens novas espalhadas (cada mensagem reabria uma).
    let conversationId: string | undefined;
    let conversationReopened = false;

    if (!conversationId) {
      // Filtra "nao fechadas" em vez de lista explicita de status. Cobre qualquer
      // valor residual (incluindo o antigo 'transferred' ou 'waiting') e protege
      // contra futuras mudancas de enum criarem conversa duplicada.
      const activeConversations = await prisma.conversation.findMany({
        where: {
          companyId,
          clientId,
          status: { not: 'closed' },
          channel: (payload.channel || 'whatsapp') as any,
        },
        select: { id: true, startedAt: true, updatedAt: true, status: true },
        orderBy: { updatedAt: 'desc' },
      });

      if (activeConversations && activeConversations.length > 0) {
        conversationId = activeConversations[0].id;

        if (activeConversations.length > 1) {
          console.warn(`[Warning] Client ${clientId} has ${activeConversations.length} open conversations. Using most recent: ${conversationId}. Duplicates: ${activeConversations.slice(1).map(c => c.id).join(', ')}`);
        }

        console.log('Found existing open conversation:', conversationId, 'status:', activeConversations[0].status);

        // Backfill: se a conversa existia sem inbox vinculada, vincula agora
        // (caso tipico de conversas criadas antes da migracao multi-channel).
        await prisma.conversation.updateMany({
          where: { id: conversationId, inboxId: null },
          data: { inboxId },
        }).catch(() => {});
      }
    }

    // Sem conversa ativa: mensagem do cliente reabre a ultima fechada.
    if (!conversationId && payload.type === 'incoming') {
      const closedConversation = await prisma.conversation.findFirst({
        where: {
          companyId,
          clientId,
          channel: (payload.channel || 'whatsapp') as any,
          status: 'closed',
        },
        select: { id: true, status: true },
        orderBy: { endedAt: 'desc' },
      });

      if (closedConversation) {
        const reopenedConv = await prisma.conversation.update({
          where: { id: closedConversation.id },
          data: {
            status: 'active',
            endedAt: null,
            updatedAt: new Date(),
          },
          select: { id: true },
        });

        conversationId = reopenedConv.id;
        conversationReopened = true;
        console.log('Reopened closed conversation:', conversationId);
      }
    }

    if (!conversationId) {
      try {
        const newConversation = await prisma.conversation.create({
          data: {
            companyId,
            clientId,
            channel: (payload.channel || 'whatsapp') as any,
            status: 'active',
            aiHandled: payload.type === 'outgoing',
            stage: 'mensagem_fixa',
            inboxId,
            // Sem isto a conversa ficava sem data de inicio (filtros por periodo).
            startedAt: new Date(),
          },
          select: { id: true },
        });

        conversationId = newConversation.id;
        console.log('Created new conversation:', conversationId);
      } catch (createErr: any) {
        // P2002 = unique constraint violation. Com o partial unique index
        // idx_conversations_one_open_per_client, significa que OUTRO processo
        // concorrente ja criou a conversa entre o findMany e este create.
        // Recuperamos buscando de novo em vez de explodir.
        if (createErr?.code === 'P2002') {
          console.warn('[Race] Outra instancia criou a conversa primeiro, buscando existente');
          const existing = await prisma.conversation.findFirst({
            where: {
              companyId,
              clientId,
              channel: (payload.channel || 'whatsapp') as any,
              status: { not: 'closed' },
            },
            orderBy: { updatedAt: 'desc' },
            select: { id: true },
          });
          if (!existing) throw createErr; // caso raro: nao achamos mesmo depois do conflito
          conversationId = existing.id;
          await prisma.conversation.updateMany({
            where: { id: conversationId, inboxId: null },
            data: { inboxId },
          }).catch(() => {});
        } else {
          throw createErr;
        }
      }
    }

    // Contato e conversa resolvidos: a proxima mensagem desse telefone ja os encontra.
    await soltarTravaContato();

    // 3.5. Buscar a inbox completa (com API keys para mídia e transcrição)
    // Credenciais da inbox QUE RECEBEU a mensagem. Antes pegava a primeira
    // inbox ativa do restaurante: com dois numeros (ex: QR + WhatsApp Cloud)
    // a midia era baixada com o token do numero errado.
    const whatsappInstance = await prisma.inbox.findFirst({
      where: { id: inboxId, companyId, isActive: true },
      select: { instanceApiKey: true, apiUrl: true, channelConfig: true, channelType: true },
    });

    // Conexao "Espelho (somente leitura)": copia das conversas de outro sistema
    // (src/lib/channels/espelho.ts). Os dados extras so valem pra essa conexao.
    const espelho: EspelhoNoPayload | null =
      whatsappInstance?.channelType === 'espelho' ? ((rawPayload?.espelho ?? {}) as EspelhoNoPayload) : null;
    const dataEspelho = espelho ? dataDaMensagem(espelho.data) : null;
    // Historico (ou reenvio atrasado): entra sem notificar a equipe.
    const ehHistorico = !!dataEspelho && Date.now() - dataEspelho.getTime() > ESPELHO_HISTORICO_MS;

    const aiConfig = await prisma.aiAgent.findFirst({
      where: { companyId },
      select: { apiKeys: true },
      orderBy: { createdAt: 'desc' },
    });

    const openAiKey =
      (aiConfig?.apiKeys as any)?.openai ||
      (await getSystemSetting('default_openai_api_key'));
    console.log('[AI Config] OpenAI key source:', (aiConfig?.apiKeys as any)?.openai ? 'company' : 'default_secret');

    // 3.6. Processar mídia do WhatsApp
    const mediaTypes = ['image', 'video', 'audio', 'ptt', 'document', 'sticker'];
    const isMediaMessage = mediaTypes.includes(payload.message_type || '');
    const hasMediaUrl = !!payload.media_url;
    const hasMessageId = !!rawPayload.message?.id;
    const hasInstance = !!whatsappInstance;
    const isAudioMessage = ['audio', 'ptt'].includes(payload.message_type || '');

    console.log('[Media Check] isMediaMessage:', isMediaMessage,
                '| isAudio:', isAudioMessage,
                '| hasMediaUrl:', hasMediaUrl,
                '| hasMessageId:', hasMessageId,
                '| hasInstance:', hasInstance,
                '| message_type:', payload.message_type,
                '| openAiKey available:', !!openAiKey);

    const mediaMessageId = rawPayload.message?.messageid || rawPayload.message?.id;

    const shouldQueueMedia = isMediaMessage && mediaMessageId && hasInstance && conversationId;
    // Espelho: sem API do provedor pra transcrever; o audio entra como midia.
    let shouldQueueTranscription = isAudioMessage && openAiKey && hasInstance && mediaMessageId && !espelho;
    if (isAudioMessage && !openAiKey) {
      console.warn('[Audio Transcription] Skipped! openAiKey not available');
    }
    if (isAudioMessage && !espelho) {
      payload.message = payload.message || '[Áudio - transcrevendo...]';
    }

    // 4. Verificar duplicatas: ignorar apenas mensagens enviadas VIA API.
    // Excecao: instancia adotada de OUTRO sistema (ex.: NicoChat). Ali "via API"
    // tambem e o robo/atendente de la; so ignora se a mensagem for NOSSA, o
    // resto e gravado pra mapear a conversa (ver `origemExterna` abaixo).
    // Espelho: toda enviada e do outro sistema (o CRM nunca envia por ela).
    const origemExterna =
      payload.type !== 'outgoing'
        ? null
        : espelho
          ? espelho.origem_externa || 'outro sistema'
          : payload.was_sent_by_api && whatsappInstance
            ? sistemaDeOrigem(whatsappInstance.apiUrl, instanciaAdotada(whatsappInstance.channelConfig))
            : null;

    if (origemExterna) {
      // O CRM grava o id sem o prefixo "numero:" (e a fila, em metadata.wa_message_id).
      const idCurto = payload.uaz_message_id.split(':').pop() || payload.uaz_message_id;
      const nossa = await prisma.message.findFirst({
        where: {
          conversationId,
          OR: [
            { uazMessageId: { in: [payload.uaz_message_id, idCurto] } },
            { uazMessageId: { endsWith: `:${idCurto}` } },
            { metadata: { path: ['wa_message_id'], equals: idCurto } },
          ],
        },
        select: { id: true },
      });
      if (nossa) {
        return jsonResponse({
          success: true,
          message: 'API-sent message ignored (already processed)',
          uaz_message_id: payload.uaz_message_id,
        });
      }
    } else if (payload.type === 'outgoing' && payload.was_sent_by_api) {
      console.log('[Duplicate Prevention] Ignoring API-sent message (already saved by send-message)');
      console.log('[Duplicate Prevention] UAZ Message ID:', payload.uaz_message_id);

      return jsonResponse({
        success: true,
        message: 'API-sent message ignored (already processed)',
        uaz_message_id: payload.uaz_message_id,
      });
    }

    // 4.1 Rede de segurança para ecos outgoing: se UAZapi não sinalizou was_sent_by_api,
    // tentar "casar" este webhook com uma Message recém-criada pelo send-* route
    // (mesma conversa, sender agent/ai, sem uazMessageId, últimos 2 minutos).
    // Quando casa, faz UPDATE do uazMessageId em vez de criar duplicata.
    if (payload.type === 'outgoing') {
      const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000);
      const candidate = await prisma.message.findFirst({
        where: {
          conversationId,
          senderType: { in: ['agent', 'ai'] },
          uazMessageId: null,
          createdAt: { gte: twoMinutesAgo },
          ...(payload.message_type ? { messageType: payload.message_type } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });

      if (candidate) {
        try {
          await prisma.message.update({
            where: { id: candidate.id },
            data: { uazMessageId: payload.uaz_message_id },
          });
          console.log('[Duplicate Prevention] Matched echo to existing message, updated uazMessageId:', candidate.id);
          return jsonResponse({
            success: true,
            message: 'Outgoing echo matched to existing message',
            message_id: candidate.id,
          });
        } catch (matchErr: any) {
          // Se já existe outra mensagem com esse uazMessageId (unique constraint), é duplicata: ignora
          if (matchErr?.code === 'P2002') {
            console.log('[Duplicate Prevention] uazMessageId already exists, treating as duplicate');
            return jsonResponse({
              success: true,
              message: 'Duplicate outgoing echo ignored',
            });
          }
          throw matchErr;
        }
      }
    }

    // 5. Determinar sender_type e inserir mensagem.
    // Do outro sistema entra como 'ai': como 'agent' pausaria a NOSSA IA pra
    // esse cliente (o cadastro e compartilhado entre os WhatsApp do restaurante).
    // Quem responde ou nao por aqui continua sendo a chave "IA atendendo".
    const senderType: 'client' | 'agent' | 'ai' =
      payload.type === 'incoming' ? 'client' : origemExterna ? 'ai' : 'agent';
    const metadataMensagem = {
      ...payload.metadata,
      ...(origemExterna ? { origem_externa: origemExterna } : {}),
      // Espelho: o que o sistema de origem mandou alem da mensagem (etapa, botoes...).
      ...(espelho
        ? {
            espelho: {
              enviado_por: espelho.enviado_por ?? null,
              origem: espelho.origem ?? null,
              botoes: espelho.botoes ?? null,
              etapa: espelho.etapa ?? null,
            },
          }
        : {}),
    };
    let message: { id: string; createdAt: Date };
    try {
      message = await prisma.message.create({
        data: {
          conversationId,
          senderType,
          // Espelho: horario real da mensagem (reenvio e historico chegam fora de ordem).
          ...(dataEspelho ? { createdAt: dataEspelho } : {}),
          messageText: payload.message,
          messageType: payload.message_type || 'text',
          mediaUrl: payload.media_url,
          uazMessageId: payload.uaz_message_id,
          quotedMessageId: payload.quoted_message_id,
          metadata: {
            ...metadataMensagem,
            channel: payload.channel as any,
            profile_picture_url: payload.profile_picture_url,
            uaz_message_id: payload.uaz_message_id,
            quoted_message_id: payload.quoted_message_id,
          },
        },
        select: { id: true, createdAt: true },
      });
    } catch (createErr: any) {
      // P2002: outro processo/worker já criou a mesma mensagem (uazMessageId unique)
      if (createErr?.code === 'P2002') {
        const existing = await prisma.message.findFirst({
          where: { uazMessageId: payload.uaz_message_id },
          select: { id: true, createdAt: true },
        });
        if (existing) {
          console.log('[Duplicate Prevention] Race caught by unique constraint:', existing.id);
          return jsonResponse({
            success: true,
            message: 'Duplicate message ignored (unique constraint)',
            message_id: existing.id,
          });
        }
      }
      throw createErr;
    }

    console.log('Created message:', message.id);

    // Quando o atendente manda mensagem direto pelo WhatsApp Web/Mobile dele,
    // a UAZapi ecoa pra ca como senderType='agent'. Pausa a IA pra nao haver
    // atropelamento entre humano e IA respondendo o mesmo cliente.
    if (senderType === 'agent') {
      pauseClientAIByConversation(conversationId, 'phone').catch(err => {
        console.warn('[webhook] auto-pause falhou (nao bloqueante):', err?.message);
      });
    }

    // Historico do espelho nao sobe a conversa pro topo da lista.
    if (!ehHistorico) {
      try {
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        });
      } catch (bumpErr) {
        console.error('[Conversation Update] failed to bump updatedAt', bumpErr);
      }
    }

    // Publica evento realtime para clientes SSE conectados (awaited: fire-and-forget
    // pode ser cancelado pelo event loop antes do Redis confirmar o publish)
    await publishEvent(companyId, {
      type: 'message:new',
      conversationId,
      message: {
        id: message.id,
        conversationId,
        senderType,
        messageText: payload.message,
        messageType: payload.message_type || 'text',
        mediaUrl: payload.media_url,
        uazMessageId: payload.uaz_message_id,
        quotedMessageId: payload.quoted_message_id,
        createdAt: message.createdAt,
        metadata: metadataMensagem,
      },
    });
    console.log(`[Realtime] publicado message:new para conversation ${conversationId} (company ${companyId})`);

    // Espelho: o status ("lida"...) costuma chegar antes da mensagem sair da fila.
    if (espelho && payload.type === 'outgoing') {
      await aplicarStatusPendente(companyId, payload.uaz_message_id);
    }

    // Push notification: so para mensagens incoming (cliente enviou). Historico
    // do espelho entra em silencio (seriam centenas de notificacoes de uma vez).
    if (payload.type === 'incoming' && !ehHistorico) {
      const notifTitle = payload.sender_name || payload.metadata?.chat_name || 'Nova mensagem';
      const notifBody =
        payload.message_type === 'image' ? '📷 Imagem' :
        payload.message_type === 'video' ? '🎥 Vídeo' :
        payload.message_type === 'audio' || payload.message_type === 'ptt' ? '🎤 Áudio' :
        payload.message_type === 'document' ? '📄 Documento' :
        payload.message_type === 'location' ? '📍 Localização' :
        (payload.message || '').substring(0, 120);

      sendPushToCompany(companyId, {
        title: notifTitle,
        body: notifBody,
        tag: `conversation-${conversationId}`,
        icon: payload.profile_picture_url || '/icon-192x192.png',
        data: {
          url: `/app/conversations?conversation=${conversationId}`,
          conversationId,
          messageId: message.id,
        },
      }).catch((err) => console.warn('[Push] falha ao enviar:', err));
    }

    // 5. Enviar webhook para N8N via fila (non-blocking)
    if (payload.type === 'incoming' || payload.type === 'outgoing') {
      const [clientDataResult, apiKeyResult, companyDataResult, convDataResult] = await Promise.all([
        prisma.client.findUnique({
          where: { id: clientId },
          select: { firstName: true, lastName: true, phone: true, aiPaused: true, aiPausedUntil: true },
        }),
        // `apiKey.key` guarda a chave CRIPTOGRAFADA (iv:dados:tag): o n8n
        // precisa da chave real pra chamar a API de volta.
        getDecryptedApiKey(companyId),
        prisma.company.findUnique({
          where: { id: companyId },
          select: { name: true, settings: true },
        }),
        prisma.conversation.findUnique({
          where: { id: conversationId },
          select: {
            stage: true,
            status: true,
            friendlyId: true,
            aiThreadId: true,
            resumeUrl: true,
            resumeUrlExpiresAt: true,
            evaluationStatus: true,
            evaluationStartedAt: true,
            evaluationEndedAt: true,
            evaluationEndReason: true,
            transferredTo: true,
            transferAgent: { select: { id: true, fullName: true } },
            departmentId: true,
            department: { select: { id: true, name: true } },
            inboxId: true,
            inbox: {
              select: { id: true, displayName: true, instanceName: true, channelType: true, phoneNumber: true, apiUrl: true, instanceApiKey: true, channelConfig: true, aiAgentId: true, aiAgent: { select: { id: true, name: true } } },
            },
          },
        }),
      ]);

      // AI config agora e POR INBOX (Inbox.aiAgentId: M:1).
      // Fallback: se a inbox nao tiver AiAgent vinculado, pega o primeiro
      // do restaurante pra nao quebrar fluxo antigo.
      // O agente da inbox vem MESMO desligado: desligado = o restaurante
      // desligou a IA deste WhatsApp (chave "IA atendendo"). Antes ele sumia e
      // a mensagem caia no fluxo padrao do sistema, ou seja, a IA respondia.
      const aiConfigResult = convDataResult?.inbox?.aiAgentId
        ? await prisma.aiAgent.findFirst({
            where: { id: convDataResult.inbox.aiAgentId, companyId },
            select: { id: true, engine: true, isActive: true, onlyPhone: true, n8nWebhookUrl: true, knowledge: true, memoryKey: true, productsKnowledge: true },
          })
        : await prisma.aiAgent.findFirst({
            where: { companyId, isActive: true },
            select: { id: true, engine: true, isActive: true, onlyPhone: true, n8nWebhookUrl: true, knowledge: true, memoryKey: true, productsKnowledge: true },
          });

      // Desligada, ou ligada so para outro numero (teste): a equipe atende este cliente.
      const telefoneDoCliente = clientDataResult?.phone || payload.real_phone || payload.phone;
      const motivoDesligada = aiConfigResult ? motivoIaNaoAtende(aiConfigResult, telefoneDoCliente) : null;
      // Numero da equipe (recebe os avisos do CRM): se o gerente responder o
      // aviso, a IA nao atende ele como cliente. A lista de teste da IA ganha.
      const numeroDaEquipe =
        !motivoDesligada && !espelho && payload.type === 'incoming'
          ? await ehNumeroDaEquipe(companyId, telefoneDoCliente, aiConfigResult?.onlyPhone)
          : false;
      const motivoSemIA = motivoDesligada ?? (numeroDaEquipe ? MOTIVOS.NUMERO_DA_EQUIPE : null);
      // Espelho nunca tem IA: nao ha por onde responder (somente leitura).
      const iaDesligada = motivoSemIA !== null || !!espelho;
      const companyAiConfig = aiConfigResult;
      const clientData = clientDataResult;
      const companyApiKey = apiKeyResult;
      const companyData = companyDataResult;
      const conversationData = convDataResult;

      // Se a mensagem e uma resposta a outra, buscar a original.
      // Mensagens antigas podem estar salvas com prefixo "owner:stanzaID",
      // por isso aceitamos match exato OU sufixo ":<stanzaID>".
      const quotedMessage = payload.quoted_message_id
        ? await prisma.message.findFirst({
            where: {
              conversationId,
              OR: [
                { uazMessageId: payload.quoted_message_id },
                { uazMessageId: { endsWith: `:${payload.quoted_message_id}` } },
              ],
            },
            select: { id: true, messageText: true, messageType: true, senderType: true, mediaUrl: true, createdAt: true },
          })
        : null;

      if (payload.quoted_message_id && !quotedMessage) {
        console.warn('[N8N Webhook] quoted_message_id presente mas nao achamos a mensagem original:', payload.quoted_message_id);
      }

      // Avaliacao em andamento (src/lib/avaliacao): o fluxo da avaliacao e dono
      // da conversa. A mensagem do cliente vai so para ele (se ele ainda esta
      // pensando, ela espera a proxima pergunta) e nunca para o atendimento.
      const emAvaliacao = conversationData
        ? avaliacaoSegura(
            estadoDaAvaliacao({
              evaluationStatus: conversationData.evaluationStatus,
              evaluationStartedAt: conversationData.evaluationStartedAt,
              evaluationEndedAt: conversationData.evaluationEndedAt,
              evaluationEndReason: conversationData.evaluationEndReason,
              resumeUrl: conversationData.resumeUrl,
              resumeUrlExpiresAt: conversationData.resumeUrlExpiresAt,
            })
          )
        : false;

      // IA desligada: nenhum fluxo de IA (so o desvio de fluxo externo, abaixo).
      const n8nWebhookUrl = iaDesligada || emAvaliacao
        ? null
        : companyAiConfig?.n8nWebhookUrl || (await getSystemSetting('n8n_ai_webhook_url'));

      // Desvio de fluxo externo (ex: avaliacao no n8n): se a conversa tem uma
      // resumeUrl registrada, a resposta do cliente vai pra ela em vez do
      // webhook de IA padrao. ONE-SHOT: gasta, some. O fluxo re-registra via
      // POST /api/conversations/execution-url a cada nova espera. So mensagens
      // INCOMING resumem o fluxo.
      //
      // A url NAO e consumida aqui pro caminho de TEXTO: com o debounce, o job
      // desta mensagem pode ser cancelado pela mensagem seguinte, e a url teria
      // sido queimada por um envio que nunca aconteceu. Quem consome e quem
      // envia (ver `consumirExecutionUrl` no worker). Audio e midia continuam
      // consumindo aqui: os jobs deles nao sao cancelaveis.
      const podeDesviarPraFluxo = payload.type === 'incoming' && (!!conversationData?.resumeUrl || emAvaliacao);

      // Quem responde: n8n (como sempre) ou Maestro (IA do proprio CRM). Decisao
      // unica em src/lib/maestro/despacho.ts: conversa sob fluxo externo e agente
      // 'n8n' ficam no n8n; agente 'maestro' ativo recebe um turno (e o n8n NAO
      // e chamado: seriam duas IAs na mesma conversa).
      const destinoIA = await decidirDestinoIA({
        companyId,
        conversationId,
        // Agente do Maestro desligado segue pro Maestro, que registra "desligado" e nao responde.
        // Numero da equipe nao vai pra nenhuma IA: fica no registro abaixo como "numero da equipe".
        agente: companyAiConfig && !numeroDaEquipe
          ? { id: companyAiConfig.id, engine: companyAiConfig.engine, isActive: companyAiConfig.isActive && !espelho }
          : null,
        conversa: conversationData
          ? { resumeUrl: conversationData.resumeUrl, resumeUrlExpiresAt: conversationData.resumeUrlExpiresAt }
          : null,
      });
      const targetWebhookUrl = n8nWebhookUrl;
      const knowledgeName = companyAiConfig?.knowledge || null;
      const memoryKeyName = companyAiConfig?.memoryKey || null;
      const productsKnowledgeName = companyAiConfig?.productsKnowledge || null;

      const defaultAppointmentSettings = {
        duracao_padrao_minutos: 45,
        intervalo_slots_minutos: 5,
        antecedencia_minima_horas: 2,
        antecedencia_maxima_dias: 30,
      };

      const companyAppointmentSettings = (companyData?.settings as Record<string, unknown>)?.appointment_settings as Record<string, unknown> | undefined;
      const noticeMinutes = companyAppointmentSettings
        ? (typeof companyAppointmentSettings.min_notice_minutes === 'number'
            ? companyAppointmentSettings.min_notice_minutes
            : ((companyAppointmentSettings.min_notice_hours as number) || 2) * 60)
        : 120;
      const configuracoesAgendamento = companyAppointmentSettings ? {
        duracao_padrao_minutos: companyAppointmentSettings.default_duration_minutes || 45,
        intervalo_slots_minutos: companyAppointmentSettings.slot_interval_minutes || 15,
        antecedencia_minima_minutos: noticeMinutes,
        antecedencia_minima_horas: noticeMinutes / 60,
        antecedencia_maxima_dias: companyAppointmentSettings.advance_booking_days || 30,
      } : defaultAppointmentSettings;

      const clientName = clientData
        ? `${clientData.firstName} ${clientData.lastName || ''}`.trim()
        : payload.phone;

      const aiStatus = isAiPausedNow(clientData) ? 'paused' : 'active';

      let fullMediaUrl: string | null = null;
      if (payload.media_url) {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
        fullMediaUrl = payload.media_url.startsWith('http')
          ? payload.media_url
          : `${appUrl}/uploads/${payload.media_url}`;
      }

      const webhookPayload = {
        tipo_mensagem: payload.message_type || 'text',
        conteudo: payload.message,
        nome_cliente: clientName,
        numero_cliente: payload.phone,
        company_id: companyId,
        conversation_id: conversationId,
        conversation_friendly_id: conversationData?.friendlyId || null,
        // Thread do orquestrador (Maestro) registrada pelo proprio fluxo via
        // /api/conversations/execution-url: null na primeira mensagem.
        ai_thread_id: conversationData?.aiThreadId || null,
        conversation_status: conversationData?.status || null,
        client_id: clientId,
        // Atendente humano (legado: 'agent' aqui = atendente, nao agente do canal)
        agent_id: conversationData?.transferAgent?.id || null,
        nome_agente: conversationData?.transferAgent?.fullName || null,
        // Inbox (canal) que recebeu a mensagem.
        // Use estes campos no N8N pra rotear por inbox / aplicar prompt diferente.
        inbox_id: conversationData?.inbox?.id || null,
        inbox_name: conversationData?.inbox?.displayName || null,
        inbox_instance_name: conversationData?.inbox?.instanceName || null,
        inbox_channel_type: conversationData?.inbox?.channelType || null,
        inbox_phone: conversationData?.inbox?.phoneNumber || null,
        // Credenciais da instancia (UAZapi) da inbox que recebeu a mensagem.
        // O N8N usa pra responder pelo MESMO numero/instancia (send/text etc).
        // Vem da inbox da conversa: nao da "primeira inbox ativa": pra nao
        // responder pelo numero errado quando ha varias caixas de entrada.
        inbox_api_url: conversationData?.inbox?.apiUrl || null,
        inbox_instance_api_key: conversationData?.inbox?.instanceApiKey || null,
        // Identificador do restaurante no sistema de reservas. Fica dentro do
        // channelConfig da inbox, mas sobe pro topo do payload porque e chave
        // de negocio: sem ele o fluxo nao tem como consultar mesa, horario
        // nem criar reserva pro estabelecimento certo.
        restaurant_id: restaurantIdDaInbox(conversationData?.inbox?.channelConfig),
        // AiAgent vinculado a inbox (quando aplicavel)
        ai_agent_id: conversationData?.inbox?.aiAgent?.id || null,
        ai_agent_name: conversationData?.inbox?.aiAgent?.name || null,
        is_transferred: !!conversationData?.transferredTo,
        department_id: conversationData?.department?.id || null,
        department_name: conversationData?.department?.name || null,
        ...(quotedMessage && {
          reply_to: {
            message_id: quotedMessage.id,
            uaz_message_id: payload.quoted_message_id,
            text: quotedMessage.messageText,
            message_type: quotedMessage.messageType,
            sender_type: quotedMessage.senderType,
            media_url: quotedMessage.mediaUrl,
            created_at: quotedMessage.createdAt,
          },
        }),
        fromMe: payload.type === 'outgoing',
        stage: conversationData?.stage || null,
        media_url: fullMediaUrl,
        company_name: companyData?.name || null,
        configuracoes_agendamento: configuracoesAgendamento,
        ai_status: aiStatus,
        // Ate quando a IA esta pausada (null = ativa, ou pausada sem prazo se ai_status=paused).
        // Resposta da IA durante a pausa e barrada no envio de qualquer jeito.
        ai_paused_until: aiStatus === 'paused' ? clientData?.aiPausedUntil ?? null : null,
        knowledge: knowledgeName,
        memory_key: memoryKeyName,
        products_knowledge: productsKnowledgeName,
        api_key: companyApiKey,
        message_id: message.id,
        timestamp: new Date().toISOString(),
      };

      // For audio messages: skip N8N, transcription worker sends it after transcription
      if (shouldQueueTranscription && whatsappInstance && mediaMessageId) {
        console.log(`[N8N Webhook] ⏳ Skipping for audio message ${message.id}: will send after transcription`);
        try {
          // Audio nao passa pelo debounce: o job nao e cancelavel, entao da pra
          // gastar a url do fluxo aqui mesmo.
          const urlFluxo = podeDesviarPraFluxo ? await consumirResumeUrl(conversationId) : null;
          if (urlFluxo) {
            console.log(`[N8N Webhook] 🔀 Desviando audio ${message.id} pra resumeUrl do fluxo externo`);
          }
          await enqueueTranscription({
            messageId: message.id,
            conversationId,
            companyId,
            audioUrl: payload.media_url || '',
            instanceApiUrl: whatsappInstance.apiUrl || '',
            instanceApiKey: whatsappInstance.instanceApiKey || '',
            messageKey: mediaMessageId,
            n8nWebhookUrl: urlFluxo || targetWebhookUrl || undefined,
            n8nPayload: webhookPayload,
            destinoIA,
            // Avaliacao sem espera agora: o audio aguarda a proxima pergunta do fluxo.
            aguardarAvaliacao: emAvaliacao && !urlFluxo,
          });
          console.log('[Audio Transcription] ✅ Queued transcription job for message', message.id);
        } catch (queueError) {
          console.error('[Audio Transcription] Failed to queue transcription:', queueError);
        }
      } else if (shouldQueueMedia && whatsappInstance && mediaMessageId) {
        console.log(`[N8N Webhook] ⏳ Skipping for media message ${message.id}: will send after S3 upload`);
        try {
          // Idem audio: job nao cancelavel, consome a url do fluxo aqui.
          const urlFluxo = podeDesviarPraFluxo ? await consumirResumeUrl(conversationId) : null;
          if (urlFluxo) {
            console.log(`[N8N Webhook] 🔀 Desviando midia ${message.id} pra resumeUrl do fluxo externo`);
          }
          await enqueueMediaProcessing({
            messageId: message.id,
            conversationId,
            companyId,
            mediaUrl: payload.media_url || '',
            mediaType: (payload.message_type as any) || 'document',
            mimeType: rawPayload.message?.content && typeof rawPayload.message.content === 'object'
              ? (rawPayload.message.content as any).mimetype || 'application/octet-stream'
              : 'application/octet-stream',
            instanceApiUrl: whatsappInstance.apiUrl || '',
            instanceApiKey: whatsappInstance.instanceApiKey || '',
            messageKey: mediaMessageId,
            n8nWebhookUrl: urlFluxo || targetWebhookUrl || undefined,
            n8nPayload: webhookPayload,
            destinoIA,
            aguardarAvaliacao: emAvaliacao && !urlFluxo,
          });
          console.log('[Media Processing] ✅ Queued for message', message.id);
        } catch (queueError) {
          console.error('[Media Processing] Failed to queue:', queueError);
        }
      } else if (destinoIA === 'maestro') {
        // Texto do cliente (ou eco do atendente, que nao dispara nada): vira um
        // turno do Maestro com a mesma espera de agrupamento do n8n.
        try {
          const destino = await despacharParaIA({
            companyId,
            conversationId,
            messageId: message.id,
            doCliente: payload.type === 'incoming',
            destino: 'maestro',
          });
          console.log(`[Maestro] despacho da mensagem ${message.id}: ${destino}`);
        } catch (maestroError) {
          // Sem fallback pro n8n de proposito (duas IAs na mesma conversa). O erro
          // ja ficou no Registro da IA.
          console.error('[Maestro] falha ao enfileirar o turno:', maestroError instanceof ErroDespacho ? maestroError.message : maestroError);
        }
      } else if (targetWebhookUrl || podeDesviarPraFluxo) {
        try {
          // Mensagem de TEXTO do cliente espera um instante antes de ir pro
          // fluxo: se vierem outras em seguida, todas seguem juntas numa
          // chamada so. O tempo vem das Configuracoes de avaliacao do
          // restaurante; N8N_DEBOUNCE_MS e so o padrao de quem nunca ajustou.
          const ajuste = await prisma.reviewSettings.findUnique({
            where: { companyId },
            select: { agruparSegundos: true },
          }).catch(() => null);
          const esperaMs = (ajuste?.agruparSegundos ?? Math.round(N8N_DEBOUNCE_MS / 1000)) * 1000;
          await despacharParaIA({
            companyId,
            conversationId,
            messageId: message.id,
            doCliente: payload.type === 'incoming',
            destino: 'n8n',
            n8n: {
              data: {
                webhookUrl: targetWebhookUrl || '',
                payload: webhookPayload,
                companyId,
                conversationId,
                messageId: message.id,
                // O worker e quem decide o destino final: se a conversa ainda tiver
                // uma resumeUrl na hora do envio, ela ganha do webhook geral.
                // Deixar isso pra la e o que impede o debounce de queimar a url de
                // resume num job que acaba cancelado.
                resolverResumeUrl: podeDesviarPraFluxo,
              },
              opts: { debounceMs: payload.type === 'incoming' ? esperaMs : 0 },
            },
          });
          console.log(`[N8N Webhook] ✅ Queued for message ${message.id} (ai_status: ${aiStatus}, fluxo externo: ${podeDesviarPraFluxo})`);
        } catch (queueError) {
          console.error('[N8N Webhook] Failed to queue, falling back to sync:', queueError);
          try {
            // Sem fila, este request e o envio: consome a url aqui mesmo.
            const urlFluxo = podeDesviarPraFluxo ? await consumirResumeUrl(conversationId) : null;
            const destino = urlFluxo || targetWebhookUrl;
            if (destino) {
              await fetch(destino, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(webhookPayload),
              });
            }
          } catch (syncError) {
            console.error('[N8N Webhook] Sync fallback also failed:', syncError);
          }
        }
      } else {
        console.log('[N8N Webhook] No webhook URL configured, skipping');
        if (payload.type === 'incoming') {
          await registrarTurno({
            companyId,
            conversationId,
            messageIds: [message.id],
            texto: payload.message || null,
            status: 'ignorado',
            motivo: motivoSemIA ?? MOTIVOS.SEM_FLUXO,
          });
        }
      }
    }

    // ===== INÍCIO: Criar jobs de follow-up =====
    if (payload.type === 'incoming') {
      console.log('[Follow-up] Processing incoming message for follow-up jobs...');

      // Cancelar jobs de follow-up pendentes quando cliente responde
      await prisma.followUpJob.updateMany({
        where: { conversationId, status: 'pending' },
        data: { status: 'cancelled' },
      });
      console.log('[Follow-up] Cancelled pending jobs due to client response');

      // GUARD: Verificar se a IA está pausada para este cliente (atendimento manual)
      const followUpClient = await prisma.client.findUnique({
        where: { id: clientId },
        select: { aiPaused: true, aiPausedUntil: true },
      });

      // GUARD: Verificar se a conversa está ativa
      const followUpConv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: {
          status: true,
          resumeUrl: true,
          resumeUrlExpiresAt: true,

        },
      });

      // Conversa de avaliacao (ja tem review vinculada) nao recebe follow-up:
      // o cliente respondeu a pesquisa; insistir depois disso e spam.
      const conversaDeAvaliacao = await prisma.review.findFirst({
        where: { conversationId, companyId },
        select: { id: true },
      });

      // ...mas a Review so nasce no FIM do fluxo, quando o n8n chama
      // POST /api/reviews. Durante a conversa inteira ela nao existe, e era por
      // isso que toda resposta do cliente agendava follow-up: 24h depois a IA
      // acordava numa conversa que nao era dela e mandava mensagem sem pe nem
      // cabeca. Quem cobre essa janela e a marca de fluxo externo.
      const souFluxoExterno = followUpConv ? emFluxoExterno(followUpConv) : false;

      const shouldCreateFollowUps =
        !isAiPausedNow(followUpClient) &&
        followUpConv?.status !== 'closed' &&
        !conversaDeAvaliacao &&
        !souFluxoExterno;

      if (!shouldCreateFollowUps) {
        console.log(`[Follow-up] Skipping follow-up creation: ai_paused=${followUpClient?.aiPaused}, conv_status=${followUpConv?.status}, avaliacao=${!!conversaDeAvaliacao}, fluxo_externo=${souFluxoExterno}`);
      } else {
        // Resolve AiAgent vinculado a inbox da conversa atual (se houver),
        // senao usa o primeiro AiAgent ativo do restaurante (back-compat).
        const followUpConvData = await prisma.conversation.findUnique({
          where: { id: conversationId },
          select: { inbox: { select: { aiAgentId: true, id: true } } },
        });
        const followUpAiConfig = followUpConvData?.inbox?.aiAgentId
          ? await prisma.aiAgent.findFirst({
              where: { id: followUpConvData.inbox.aiAgentId, companyId, isActive: true },
              select: { followUpStages: true, followUpEnabled: true },
            })
          : await prisma.aiAgent.findFirst({
              where: { companyId, isActive: true },
              select: { followUpStages: true, followUpEnabled: true },
            });
        const followUpInboxId = followUpConvData?.inbox?.id || null;

        if (followUpAiConfig?.followUpEnabled && (followUpAiConfig.followUpStages as any)?.length > 0) {
          const followUpStages = (followUpAiConfig.followUpStages as any[]).filter((s: any) => s.enabled !== false);
          const messageReceivedAt = new Date(message.createdAt);

          if (followUpStages.length === 0) {
            console.log('[Follow-up] All stages are disabled, skipping job creation');
          } else {
            console.log(`[Follow-up] Creating ${followUpStages.length} jobs for conversation ${conversationId} (${(followUpAiConfig.followUpStages as any[]).length - followUpStages.length} disabled)`);

            const followUpClientData = await prisma.client.findUnique({
              where: { id: clientId },
              select: { firstName: true, phone: true },
            });

            const jobsToUpsert = followUpStages.map((stage: any) => {
              const scheduledFor = new Date(messageReceivedAt);
              scheduledFor.setHours(scheduledFor.getHours() + (stage.delay_hours || 24));

              let messageText = stage.message || '';
              if (followUpClientData) {
                messageText = messageText
                  .replace(/\[client_name\]/g, followUpClientData.firstName || 'Cliente')
                  .replace(/\[client_phone\]/g, followUpClientData.phone || '');
              }

              return {
                conversationId: conversationId!,
                companyId,
                clientId,
                stageOrder: stage.order,
                scheduledFor,
                messageText,
                inboxId: followUpInboxId,
                status: 'pending' as const,
              };
            });

            // Use transactions to upsert follow-up jobs
            for (const job of jobsToUpsert) {
              try {
                const existing = await prisma.followUpJob.findFirst({
                  where: { conversationId: job.conversationId, stageOrder: job.stageOrder },
                });

                if (existing) {
                  await prisma.followUpJob.update({
                    where: { id: existing.id },
                    data: job,
                  });
                } else {
                  await prisma.followUpJob.create({ data: job });
                }
              } catch (jobError) {
                console.error('[Follow-up] Error upserting job:', jobError);
              }
            }

            console.log(`[Follow-up] Successfully created/updated ${jobsToUpsert.length} jobs`);
          }
        } else {
          console.log('[Follow-up] Follow-up disabled or no stages configured');
        }
      }
    }
    // ===== FIM: Criar jobs de follow-up =====

    // Retornar sucesso
    return jsonResponse({
      success: true,
      data: {
        message_id: message.id,
        conversation_id: conversationId,
        client_id: clientId,
        company_id: companyId,
        created_at: message.createdAt,
        conversation_reopened: conversationReopened,
      },
    });
  } catch (error) {
    await soltarTravaContato();
    return handleApiErrorCors(error, 'Error in receive-message function')
  }
}
