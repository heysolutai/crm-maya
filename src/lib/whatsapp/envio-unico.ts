import { createHash } from 'node:crypto'
import { prisma } from '@/lib/db'
import { getRedisConnection } from '@/lib/queue/connection'

/**
 * Anti-duplicado dos envios do fluxo externo (chave de API = n8n).
 *
 * O mesmo texto para a mesma conversa, sem o cliente ter escrito nada entre
 * um envio e outro, nao sai de novo. Pega o n8n repetindo a chamada e as
 * execucoes que ficaram presas na fila e rodam juntas (30/11: tres disparos
 * presos rodaram no mesmo segundo e o cliente recebeu 3 cumprimentos iguais).
 *
 * Pergunta repetida DEPOIS de o cliente responder sai normal: a ultima
 * mensagem do cliente faz parte da chave.
 *
 * A reserva e atomica (SET NX no Redis): tres envios no mesmo segundo, so um
 * passa. Envio que falha devolve a reserva, para a nova tentativa sair.
 * Sem Redis, nao bloqueia nada: melhor mandar do que travar o fluxo.
 */

/** Janela do anti-duplicado. Menor que o intervalo do disparo diario. */
export const HORAS_ENVIO_UNICO = 12
const LIMITE_REDIS_MS = 1500

export function normalizarTextoDoEnvio(texto: string): string {
  return texto.trim().replace(/\s+/g, ' ')
}

export function chaveDoEnvioUnico(conversationId: string, ultimaDoCliente: string | null, texto: string): string {
  const hash = createHash('sha256').update(normalizarTextoDoEnvio(texto)).digest('hex').slice(0, 32)
  return `envio-unico:${conversationId}:${ultimaDoCliente ?? 'sem-cliente'}:${hash}`
}

export type ReservaDoEnvio = { duplicado: true } | { duplicado: false; chave: string | null }

// A conexao do BullMQ espera o Redis para sempre (maxRetriesPerRequest: null):
// aqui um limite curto, para o envio nunca ficar preso esperando.
function comLimite<T>(p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Redis sem resposta')), LIMITE_REDIS_MS)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
}

/** Reserva o envio. `duplicado: true` = igual a um que ja saiu: nao enviar. */
export async function reservarEnvioUnico(conversationId: string, texto: string): Promise<ReservaDoEnvio> {
  try {
    const ultima = await prisma.message.findFirst({
      where: { conversationId, senderType: 'client' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    const chave = chaveDoEnvioUnico(conversationId, ultima?.id ?? null, texto)
    const resposta = await comLimite(getRedisConnection().set(chave, '1', 'EX', HORAS_ENVIO_UNICO * 3600, 'NX'))
    if (resposta === null) return { duplicado: true }
    return { duplicado: false, chave }
  } catch (err) {
    console.warn('[envio-unico] Sem como checar repeticao; o envio segue:', (err as Error).message)
    return { duplicado: false, chave: null }
  }
}

/** Envio falhou: devolve a reserva para a nova tentativa poder sair. */
export async function liberarEnvioUnico(reserva: ReservaDoEnvio | null): Promise<void> {
  if (!reserva || reserva.duplicado || !reserva.chave) return
  try {
    await comLimite(getRedisConnection().del(reserva.chave))
  } catch {
    // Expira sozinha no prazo.
  }
}
