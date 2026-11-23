import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { NIVEIS_RACIOCINIO, type NivelRaciocinio } from '@/lib/aiConfig'
import {
  ErroPlayground,
  MAX_MENSAGENS_SIMULACAO,
  MAX_REPETICOES_SIMULACAO,
  simularConversaRepetida,
} from '@/lib/maestro/playground'
import { autorizar, dadosInvalidos, responderErro } from '@/lib/mcp-crm/rota'

/**
 * Conversa simulada no motor do Maestro, para o MCP (Hermes): mesmo prompt,
 * modelo, base e regras do atendimento; consultas reais, acoes NAO executadas;
 * nada no WhatsApp nem no CRM. Gasta tokens do fornecedor, por isso so o MCP do
 * super-admin ou o admin do restaurante (como o "Testar a IA").
 *
 *   POST { agentId, inboxId?, cliente?: { nome?, telefone? }, mensagens: string[],
 *          modelo?, raciocinio?, repeticoes? }
 *   - modelo: so para esta simulacao (nao altera o agente); precisa da chave do fornecedor;
 *   - repeticoes 1 a 5 (em paralelo): com mais de 1, volta { repeticoes: [...] }.
 */

const NIVEIS = NIVEIS_RACIOCINIO.map((n) => n.value) as [NivelRaciocinio, ...NivelRaciocinio[]]

const simularSchema = z.object({
  agentId: z.string().uuid(),
  inboxId: z.string().uuid().optional(),
  cliente: z
    .object({
      nome: z.string().trim().max(80).optional(),
      telefone: z
        .string()
        .trim()
        .max(25)
        .refine((t) => !t || /^\d{10,15}$/.test(t.replace(/\D/g, '')), 'Telefone com DDD (10 a 15 números)')
        .optional(),
    })
    .optional(),
  mensagens: z.array(z.string().trim().min(1).max(4000)).min(1).max(MAX_MENSAGENS_SIMULACAO),
  modelo: z.string().trim().min(1).max(100).regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Nome de modelo inválido').optional(),
  raciocinio: z.enum(NIVEIS).optional(),
  repeticoes: z.number().int().min(1).max(MAX_REPETICOES_SIMULACAO).default(1),
})

export async function POST(req: NextRequest) {
  try {
    const r = await autorizar(req, true)
    if ('erro' in r) return r.erro
    const parsed = simularSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return dadosInvalidos(parsed.error)
    const d = parsed.data
    const resultados = await simularConversaRepetida({
      companyId: r.companyId,
      agentId: d.agentId,
      inboxId: d.inboxId ?? null,
      cliente: d.cliente
        ? { nome: d.cliente.nome || null, telefone: d.cliente.telefone ? d.cliente.telefone.replace(/\D/g, '') : null }
        : null,
      mensagens: d.mensagens,
      modelo: d.modelo ?? null,
      raciocinio: d.raciocinio ?? null,
      repeticoes: d.repeticoes,
    })
    if (resultados.length === 1) return NextResponse.json(resultados[0])
    const custoUsd = Number(resultados.reduce((t, x) => t + x.custoUsd, 0).toFixed(6))
    return NextResponse.json({ modelo: resultados[0].modelo, custoUsd, repeticoes: resultados })
  } catch (error) {
    // ErroPlayground traz frase pronta (sem chave, agente inexistente...).
    if (error instanceof ErroPlayground) return NextResponse.json({ error: error.message }, { status: error.status })
    return responderErro(error, 'Erro ao simular a conversa')
  }
}
