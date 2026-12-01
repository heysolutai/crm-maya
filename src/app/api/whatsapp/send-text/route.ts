import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { authenticate } from '@/lib/api/auth';
import { getWhatsAppInstance, findOrCreateConversation, saveMessage, getUAZMessageId, getClientPhoneByConversationId } from '@/lib/api/database';
import { sendToWhatsApp, marcarFalhaEnvio } from '@/lib/api/whatsapp';
import { explicarFalhaEnvio, type FalhaExplicada } from '@/lib/erros/envio';
import { validateTextPayload } from '@/lib/api/utils';
import { handleCors, jsonResponse, errorResponse } from '@/lib/api/cors';
import { handleApiErrorCors } from '@/lib/api/errors'
import { getAdapter, hasAdapter } from '@/lib/channels/registry';
import { isChannelType } from '@/lib/channels/types';
import { prepararTextoParaWhatsApp } from '@/lib/whatsapp/texto-whatsapp';
import { checarEnvioDaIA, marcarRespondido, registrarBloqueio } from '@/lib/ai/turns';
import { prepararEnvioDaAvaliacao } from '@/lib/avaliacao/ciclo';
import { reservarEnvioUnico, liberarEnvioUnico, type ReservaDoEnvio } from '@/lib/whatsapp/envio-unico';

const apiError = (message: string, errorCode: string, status: number, extra?: Record<string, unknown>) =>
  jsonResponse({ success: false, error: errorCode, message, ...extra }, status);

// Numero sem WhatsApp nao e falha do sistema: o WhatsApp recusou o destinatario.
// Responde 200 com success:false e o motivo, pro fluxo do n8n seguir em vez de
// quebrar com "Bad gateway". As demais falhas continuam como erro.
const falhaDeEnvio = (falha: FalhaExplicada, messageId: string, errorCode: string, status: number) => {
  const numeroSemWhatsApp = falha.codigo === 'numero_invalido';
  return apiError(falha.motivo, numeroSemWhatsApp ? 'PHONE_NOT_ON_WHATSAPP' : errorCode, numeroSemWhatsApp ? 200 : status, {
    message_id: messageId,
    motivo: falha.motivo,
    o_que_fazer: falha.oQueFazer,
  });
};

const sendTextSchema = z.object({
  conversationId: z.string().uuid().optional(),
  message: z.string().min(1, 'Message is required'),
  phone: z.string().optional(),
  /// Inbox (canal/agente) por onde enviar. Sem informar, usa a inbox
  /// vinculada a conversa; sem vinculo, a primeira inbox ativa do restaurante.
  inboxId: z.string().uuid().optional(),
  fromAI: z.boolean().optional(),
  replyToMessageId: z.string().uuid().optional(),
  replyid: z.string().optional(),
  linkPreview: z.boolean().optional(),
  linkPreviewTitle: z.string().optional(),
  linkPreviewDescription: z.string().optional(),
  linkPreviewImage: z.string().optional(),
  linkPreviewLarge: z.boolean().optional(),
  mentions: z.any().optional(),
  readchat: z.boolean().optional(),
  readmessages: z.boolean().optional(),
  delay: z.number().optional(),
  forward: z.boolean().optional(),
  track_source: z.string().optional(),
  track_id: z.string().optional(),
});

export async function OPTIONS(req: NextRequest) { return handleCors(req) || jsonResponse(null); }

export async function POST(req: NextRequest) {
  // Anti-duplicado do fluxo (chave de API): devolvida se o envio falhar.
  let reserva: ReservaDoEnvio | null = null;
  try {
    const t0 = Date.now();
    console.log('[send-message-text] Processing request...');

    const body = await req.json();
    const validation = sendTextSchema.safeParse(body);

    if (!validation.success) {
      return apiError('Dados inválidos', 'INVALID_PAYLOAD', 400, { details: validation.error.flatten().fieldErrors });
    }

    const payload = validation.data;
    // IA/n8n mandam markdown e "\n" literal; normaliza antes de gravar, assim
    // a tela e o WhatsApp mostram o mesmo texto.
    if (typeof payload.message === 'string') payload.message = prepararTextoParaWhatsApp(payload.message);

    // Fetch phone from conversation if not provided
    let phone = payload.phone;
    if (!phone && payload.conversationId) {
      const fetchedPhone = await getClientPhoneByConversationId(payload.conversationId);
      if (!fetchedPhone) return apiError('Não foi possível encontrar o telefone do cliente para esta conversa.', 'CLIENT_PHONE_NOT_FOUND', 404);
      phone = fetchedPhone;
      payload.phone = phone;
    }

    try { validateTextPayload(payload); } catch (validationError) {
      return apiError(`Dados inválidos: ${(validationError as Error).message}`, 'INVALID_PAYLOAD', 400);
    }

    console.log('[send-message-text] Phone:', payload.phone, '| FromAI:', payload.fromAI || false);

    // Parallel: auth + reply lookup
    const authPromise = authenticate(req);
    const replyPromise = payload.replyToMessageId ? getUAZMessageId(payload.replyToMessageId) : Promise.resolve(null);
    const [authResult, replyid] = await Promise.all([authPromise, replyPromise]);
    const { agentId, companyId } = authResult;

    if (!companyId) return apiError('Restaurante não identificada.', 'COMPANY_NOT_FOUND', 400);

    console.log('[send-message-text] Auth done:', Date.now() - t0, 'ms');

    // Inbox explicita no body tem prioridade. IDOR: precisa ser do restaurante.
    let requestedInbox = null;
    if (payload.inboxId) {
      requestedInbox = await prisma.inbox.findFirst({
        where: { id: payload.inboxId, companyId, isActive: true },
      });
      if (!requestedInbox) {
        return apiError('Inbox não encontrada ou inativa.', 'INBOX_NOT_FOUND', 404);
      }
    }

    // Resolve a conversa antes pra descobrir qual agente envia (multi-canal).
    // Conversa nova criada por telefone ja nasce vinculada a inbox pedida.
    const conversationId = payload.conversationId
      ? payload.conversationId
      : await findOrCreateConversation(payload.phone || '', companyId, requestedInbox?.id);

    // Busca a conversa pra saber qual agente esta vinculado
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, companyId },
      select: { id: true, inboxId: true },
    });
    if (!conversation) return apiError('Conversa não encontrada.', 'CONVERSATION_NOT_FOUND', 404);

    // Chave de API = fluxo de avaliacao (n8n). Comeca o ciclo, ou pula quem
    // esta conversando agora: nada sai e o fluxo segue sem erro.
    if (!agentId && !authResult.viaMcpAdmin) {
      const avaliacao = await prepararEnvioDaAvaliacao(companyId, conversationId);
      if (!avaliacao.enviar) {
        return jsonResponse({ success: true, skipped: true, motivo: avaliacao.motivo, message_id: null, conversation_id: conversationId });
      }
    }

    // Pausa da IA vale pro fluxo INTEIRO: resposta da IA (n8n, Maestro...)
    // enquanto o cliente esta pausado nao sai, e fica no Registro da IA.
    if (payload.fromAI) {
      const envio = await checarEnvioDaIA(companyId, conversationId);
      if (!envio.permitido) {
        await registrarBloqueio(companyId, conversationId, envio.ate);
        return apiError('IA pausada para este cliente: resposta não enviada.', 'AI_PAUSED', 409, {
          paused_until: envio.ate,
        });
      }
    }

    // Fluxo (chave de API) pedindo o mesmo texto de novo, sem o cliente ter
    // respondido no meio: nao sai. Responde ok para o fluxo seguir normal.
    if (!agentId && !authResult.viaMcpAdmin) {
      reserva = await reservarEnvioUnico(conversationId, payload.message);
      if (reserva.duplicado) {
        console.log('[send-message-text] Envio repetido do fluxo ignorado:', conversationId);
        return jsonResponse({ success: true, skipped: true, motivo: 'duplicada', message_id: null, conversation_id: conversationId });
      }
    }

    // Inbox de envio: a explicita do body > a vinculada a conversa
    const sendInboxId = requestedInbox?.id || conversation.inboxId;

    // Se a inbox de envio tem adapter, manda pelo adapter
    if (sendInboxId) {
      const agent = requestedInbox || await prisma.inbox.findFirst({
        where: { id: sendInboxId, companyId },
      });

      if (agent && isChannelType(agent.channelType) && hasAdapter(agent.channelType as any)) {
        const message = await saveMessage(conversationId, payload.message, 'text', payload.fromAI || false, agentId, undefined, { adapter_payload: payload, channel: agent.channelType });

        try {
          const adapter = getAdapter(agent.channelType as any);
          const result = await adapter.sendText(
            {
              id: agent.id,
              companyId: agent.companyId,
              channelType: agent.channelType as any,
              instanceName: agent.instanceName,
              displayName: agent.displayName,
              phoneNumber: agent.phoneNumber,
              apiUrl: agent.apiUrl,
              instanceApiKey: agent.instanceApiKey,
              channelConfig: agent.channelConfig as any,
              metadata: agent.metadata as any,
            },
            {
              to: payload.phone || '',
              text: payload.message,
              quotedMessageId: replyid || payload.replyid,
              linkPreview: payload.linkPreview,
              linkPreviewTitle: payload.linkPreviewTitle,
              linkPreviewDescription: payload.linkPreviewDescription,
              linkPreviewImage: payload.linkPreviewImage,
              linkPreviewLarge: payload.linkPreviewLarge,
            }
          );

          // Grava o ID do provider pra dedup do webhook de eco
          if (result.providerMessageId) {
            await prisma.message.update({
              where: { id: message.id },
              data: { uazMessageId: result.providerMessageId },
            }).catch(() => {});
          }

          console.log('[send-message-text] adapter send done:', Date.now() - t0, 'ms');
          if (payload.fromAI) await marcarRespondido(companyId, conversationId, payload.message);
          return jsonResponse({
            success: true,
            message_id: message.id,
            conversation_id: conversationId,
            sender_type: payload.fromAI ? 'ai' : 'agent',
            channel: agent.channelType,
          });
        } catch (sendErr) {
          // Texto cru fica na mensagem (o super-admin ve); quem chamou recebe
          // a explicacao em portugues simples.
          const raw = await marcarFalhaEnvio(message.id, sendErr, { companyId });
          await liberarEnvioUnico(reserva);
          return falhaDeEnvio(explicarFalhaEnvio(raw), message.id, 'ADAPTER_SEND_FAILED', 502);
        }
      }
    }

    // Fallback: fluxo legado UazAPI (sem channel adapter). Respeita a inbox
    // explicita do body; sem ela, primeira instancia ativa do restaurante.
    const instance = requestedInbox
      ? {
          id: requestedInbox.id,
          instance_name: requestedInbox.instanceName,
          api_url: requestedInbox.apiUrl ?? '',
          instance_api_key: requestedInbox.instanceApiKey ?? '',
          company_id: requestedInbox.companyId,
          is_active: requestedInbox.isActive,
        }
      : await getWhatsAppInstance(companyId).catch(() => null);
    if (!instance) {
      await liberarEnvioUnico(reserva);
      return apiError('WhatsApp não configurado ou desconectado.', 'WHATSAPP_NOT_CONNECTED', 503);
    }

    console.log('[send-message-text] Instance + Conv done:', Date.now() - t0, 'ms');

    const message = await saveMessage(conversationId, payload.message, 'text', payload.fromAI || false, agentId, undefined, { uaz_payload: payload });

    console.log('[send-message-text] Message saved:', Date.now() - t0, 'ms');

    // Build UAZapi payload
    const uazPayload: Record<string, unknown> = {
      number: payload.phone, text: payload.message, fromAI: payload.fromAI || false, company_id: companyId,
    };
    if (payload.linkPreview !== undefined) uazPayload.linkPreview = payload.linkPreview;
    if (payload.linkPreviewTitle) uazPayload.linkPreviewTitle = payload.linkPreviewTitle;
    if (payload.linkPreviewDescription) uazPayload.linkPreviewDescription = payload.linkPreviewDescription;
    if (payload.linkPreviewImage) uazPayload.linkPreviewImage = payload.linkPreviewImage;
    if (payload.linkPreviewLarge !== undefined) uazPayload.linkPreviewLarge = payload.linkPreviewLarge;
    if (replyid) uazPayload.replyid = replyid;
    else if (payload.replyid) uazPayload.replyid = payload.replyid;
    if (payload.mentions) uazPayload.mentions = payload.mentions;
    if (payload.readchat !== undefined) uazPayload.readchat = payload.readchat;
    if (payload.readmessages !== undefined) uazPayload.readmessages = payload.readmessages;
    if (payload.delay) uazPayload.delay = payload.delay;
    if (payload.forward !== undefined) uazPayload.forward = payload.forward;
    if (payload.track_source) uazPayload.track_source = payload.track_source;
    if (payload.track_id) uazPayload.track_id = payload.track_id;

    const { success, error } = await sendToWhatsApp(instance, '/send/text', uazPayload, message.id);

    console.log('[send-message-text] Total time:', Date.now() - t0, 'ms');

    if (!success) {
      await liberarEnvioUnico(reserva);
      return falhaDeEnvio(explicarFalhaEnvio(error), message.id, 'WHATSAPP_SEND_FAILED', 500);
    }

    if (payload.fromAI) await marcarRespondido(companyId, conversationId, payload.message);

    return jsonResponse({ success: true, message_id: message.id, conversation_id: conversationId, sender_type: payload.fromAI ? 'ai' : 'agent' });
  } catch (error) {
    await liberarEnvioUnico(reserva);
    return handleApiErrorCors(error, '[send-message-text] Error')
  }
}
