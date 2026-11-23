import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import {
  AI_MODELS,
  FORNECEDORES,
  dataDoModeloBR,
  formatoDoModelo,
  getModelLabel,
  getModelPricing,
  motivoModeloIndisponivel,
  situacaoDoModelo,
  temChaveDoFornecedor,
} from '@/lib/aiConfig'
import { comoRecord, lerConfigMaestro } from '@/lib/maestro/config'
import { autorizar, dadosInvalidos, responderErro } from '@/lib/mcp-crm/rota'

/**
 * Modelos que o Maestro roda, para o MCP (Hermes) escolher o que testar.
 *   GET ?agentId= -> modelo ativo do agente + cada modelo com preco (US$ por
 *                    1 milhao de tokens), niveis de raciocinio e se a chave do
 *                    fornecedor esta cadastrada (sim/nao: o valor nunca sai daqui).
 * Modelo ja desligado pelo fornecedor nao aparece.
 */

export async function GET(req: NextRequest) {
  try {
    const r = await autorizar(req, false)
    if ('erro' in r) return r.erro
    const agentId = z.string().uuid().safeParse(req.nextUrl.searchParams.get('agentId'))
    if (!agentId.success) return dadosInvalidos(agentId.error)

    // IDOR: o agente precisa ser deste restaurante.
    const agente = await prisma.aiAgent.findFirst({
      where: { id: agentId.data, companyId: r.companyId },
      select: { id: true, name: true, prompts: true, behaviorSettings: true, apiKeys: true },
    })
    if (!agente) return NextResponse.json({ error: 'Agente não encontrado neste restaurante. Use listar_agentes.' }, { status: 404 })

    const config = lerConfigMaestro(agente)
    const b = comoRecord(agente.behaviorSettings)
    const salvo = typeof b.preferred_model === 'string' ? b.preferred_model.trim() : ''

    const modelos = AI_MODELS.filter((m) => situacaoDoModelo(m) !== 'desligado').map((m) => {
      const preco = getModelPricing(m.value)
      const motivo = motivoModeloIndisponivel(m.value, { apiKeys: agente.apiKeys, escolhaDireta: true })
      return {
        modelo: m.value,
        rotulo: m.label,
        fornecedor: FORNECEDORES[m.provider].label,
        formato: formatoDoModelo(m.value),
        precoEntradaUsd: preco?.inputPer1M ?? null,
        precoSaidaUsd: preco?.outputPer1M ?? null,
        raciocinio: m.raciocinio ?? [],
        chaveCadastrada: temChaveDoFornecedor(agente.apiKeys, m.provider),
        podeTestar: motivo === null,
        ...(motivo ? { motivo } : {}),
        ...(m.desligaEm ? { saiEm: dataDoModeloBR(m.desligaEm) } : {}),
      }
    })

    return NextResponse.json({
      agente: { id: agente.id, nome: agente.name },
      ativo: {
        modelo: config.modelo,
        rotulo: getModelLabel(config.modelo),
        fornecedor: FORNECEDORES[config.fornecedor].label,
        raciocinio: config.raciocinio,
        // Salvo diferente do que roda (sem chave, desligado, escolha antiga): o Maestro usa o padrao.
        ...(salvo && salvo !== config.modelo ? { salvoNaTela: salvo } : {}),
      },
      modelos,
    })
  } catch (error) {
    return responderErro(error, 'Erro ao listar os modelos')
  }
}
