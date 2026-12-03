import { Worker, Queue } from 'bullmq'
import { getRedisConnection } from '../connection'
import { QUEUE_NAMES, type CronTickJob } from '../queues'
import { prisma } from '@/lib/db'
import { sendCloudTextInWindow } from '@/lib/channels/cloud-window'
import { prepararTextoParaWhatsApp } from '@/lib/whatsapp/texto-whatsapp'
import { finalizarAvaliacoesVencidas } from '@/lib/avaliacao/ciclo'
// Follow-up por etiqueta (v1.86): as travas e o texto de cada envio ficam em
// src/lib/follow-up (conferirEnvio). Aqui só se envia e se registra.
import { conferirEnvio, encerrarSeTerminou, pararFollowUp } from '@/lib/follow-up/servico'

async function processFollowUps() {
  // Avaliacoes que passaram do prazo: fecha e devolve o cliente ao Maestro
  // (mesmo tick de minuto em minuto; nunca lanca).
  await finalizarAvaliacoesVencidas()

  // Fetch pending follow-up jobs that are due
  const jobs = await prisma.followUpJob.findMany({
    where: {
      status: 'pending',
      scheduledFor: { lte: new Date() },
      attempts: { lt: 3 },
    },
    select: {
      id: true,
      companyId: true,
      conversationId: true,
      clientId: true,
      stageOrder: true,
      messageText: true,
      inboxId: true,
      attempts: true,
      createdAt: true,
    },
    orderBy: { scheduledFor: 'asc' },
    take: 30,
  })

  if (!jobs || jobs.length === 0) {
    return { processed: 0, errors: 0 }
  }

  console.log(`[Cron Follow-ups] Processing ${jobs.length} pending follow-up jobs`)

  let processed = 0
  let errors = 0

  for (const job of jobs) {
    try {
      // Increment attempts and mark as processing
      await prisma.followUpJob.update({
        where: { id: job.id },
        data: { attempts: (job.attempts || 0) + 1, status: 'processing' },
      })

      // Get WhatsApp instance
      let instance: { id: string; apiUrl: string; instanceApiKey: string; channelType: string } | null = null

      if (job.inboxId) {
        const foundInstance = await prisma.inbox.findFirst({
          where: { id: job.inboxId, companyId: job.companyId, isActive: true },
          select: { id: true, apiUrl: true, instanceApiKey: true, channelType: true },
        })
        if (foundInstance?.apiUrl && foundInstance?.instanceApiKey) {
          instance = { id: foundInstance.id, apiUrl: foundInstance.apiUrl, instanceApiKey: foundInstance.instanceApiKey, channelType: foundInstance.channelType }
        }
      }

      // Sem a conexão da própria conversa, não sai: mandar por outro número da
      // empresa (o antigo "qualquer conexão ativa") confundiria o cliente.
      if (!instance) {
        console.warn(`[Cron Follow-ups] No active WhatsApp instance for company ${job.companyId}`)
        await prisma.followUpJob.update({
          where: { id: job.id },
          data: { status: 'failed', errorMessage: 'No active WhatsApp instance' },
        })
        errors++
        continue
      }

      // Get client phone
      if (!job.clientId) {
        console.warn(`[Cron Follow-ups] No clientId for job ${job.id}`)
        await prisma.followUpJob.update({
          where: { id: job.id },
          data: { status: 'failed', errorMessage: 'Job has no client ID' },
        })
        errors++
        continue
      }

      const client = await prisma.client.findFirst({
        where: { id: job.clientId, companyId: job.companyId },
        select: { phone: true, firstName: true },
      })

      if (!client?.phone) {
        console.warn(`[Cron Follow-ups] No phone for client ${job.clientId}`)
        await prisma.followUpJob.update({
          where: { id: job.id },
          data: { status: 'failed', errorMessage: 'Client has no phone' },
        })
        errors++
        continue
      }

      // Travas e texto conferidos no envio, contra a configuracao ATUAL do
      // agente e a etiqueta da conversa (ver `conferirEnvio`). O `messageText`
      // do job fica so de registro.
      const conferido = await conferirEnvio(job, client)
      if ('adiarPara' in conferido) {
        // Fora das 9h-20h: volta pra fila no proximo horario, sem gastar tentativa.
        await prisma.followUpJob.update({
          where: { id: job.id },
          data: { status: 'pending', scheduledFor: conferido.adiarPara, attempts: job.attempts || 0 },
        })
        continue
      }
      if ('cancelar' in conferido) {
        console.log(`[Cron Follow-ups] Job ${job.id} cancelado: ${conferido.cancelar}`)
        await prisma.followUpJob.update({
          where: { id: job.id },
          data: { status: 'cancelled', errorMessage: conferido.cancelar },
        })
        if (conferido.pararSequencia && job.conversationId) {
          await pararFollowUp({
            companyId: job.companyId,
            conversationId: job.conversationId,
            motivo: conferido.cancelar,
            tirarEtiqueta: conferido.tirarEtiqueta === true,
          })
        }
        continue
      }
      // Mesma normalizacao de todo texto que sai (markdown, "\n" literal, travessao).
      const texto = prepararTextoParaWhatsApp(conferido.texto)

      // Send WhatsApp message
      const cleanPhone = client.phone.replace(/[^0-9]/g, '')
      let waMessageId: string | undefined
      if (instance.channelType === 'whatsapp_cloud') {
        // API oficial: texto livre so dentro da janela de 24h do cliente.
        const envio = await sendCloudTextInWindow({
          inboxId: instance.id,
          companyId: job.companyId,
          conversationId: job.conversationId,
          to: cleanPhone,
          text: texto,
        })
        if (!envio.sent) {
          console.log(`[Cron Follow-ups] Job ${job.id} cancelado: ${envio.reason}`)
          await prisma.followUpJob.update({
            where: { id: job.id },
            data: { status: 'cancelled', errorMessage: envio.reason },
          })
          continue
        }
        waMessageId = envio.providerMessageId
      } else {
        const response = await fetch(`${instance.apiUrl}/send/text`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'token': instance.instanceApiKey,
          },
          body: JSON.stringify({
            number: cleanPhone,
            text: texto,
          }),
        })

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`WhatsApp API error (${response.status}): ${errorText}`)
        }

        const result = await response.json()
        waMessageId = result?.key?.id || result?.message_id
      }

      // Save message to conversation
      if (job.conversationId) {
        await prisma.message.create({
          data: {
            conversationId: job.conversationId,
            senderType: 'ai',
            messageText: texto,
            messageType: 'text',
            metadata: {
              follow_up_job_id: job.id,
              stage_order: job.stageOrder,
              wa_message_id: waMessageId,
              sent_via: 'cron_worker',
            },
          },
        })
      }

      // Mark as sent
      await prisma.followUpJob.update({
        where: { id: job.id },
        data: {
          status: 'sent',
          lastAttemptAt: new Date(),
        },
      })

      processed++
      console.log(`[Cron Follow-ups] Sent follow-up ${job.id} (stage ${job.stageOrder}) to ${cleanPhone}`)

      // Ultima etapa enviada: a sequencia terminou e a etiqueta sai sozinha.
      if (job.conversationId) await encerrarSeTerminou(job.companyId, job.conversationId)

    } catch (err: any) {
      console.error(`[Cron Follow-ups] Error processing job ${job.id}:`, err.message)

      const newAttempts = (job.attempts || 0) + 1
      await prisma.followUpJob.update({
        where: { id: job.id },
        data: {
          status: newAttempts >= 3 ? 'failed' : 'pending',
          errorMessage: err.message,
        },
      })

      errors++
    }
  }

  console.log(`[Cron Follow-ups] Done: ${processed} sent, ${errors} errors`)
  return { processed, errors }
}

let worker: Worker<CronTickJob> | null = null

export function startFollowUpsWorker() {
  if (worker) return worker

  const queue = new Queue<CronTickJob>(QUEUE_NAMES.CRON_FOLLOW_UPS, {
    connection: getRedisConnection(),
  })

  queue.upsertJobScheduler(
    'follow-ups-scheduler',
    { every: 60000 },
    { name: 'process-follow-ups', data: { triggeredAt: new Date().toISOString() } }
  ).catch(err => console.error('[Cron Follow-ups] Failed to create scheduler:', err.message))

  worker = new Worker<CronTickJob>(
    QUEUE_NAMES.CRON_FOLLOW_UPS,
    async () => {
      return processFollowUps()
    },
    {
      connection: getRedisConnection(),
      concurrency: 1,
    }
  )

  worker.on('completed', (job, result: any) => {
    if (result?.processed > 0) {
      console.log(`[Cron Follow-ups] Job ${job.id} completed: ${result.processed} sent`)
    }
  })

  worker.on('failed', (job, err) => {
    console.error(`[Cron Follow-ups] Job ${job?.id} failed:`, err.message)
  })

  console.log('[Cron Follow-ups] Worker started (every 60s)')
  return worker
}
