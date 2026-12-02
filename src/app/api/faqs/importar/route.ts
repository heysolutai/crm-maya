import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { resolveOpenAiKey } from '@/lib/ai/embeddings'
import { conversar } from '@/lib/maestro/llm'
import { modeloAceitaTemperatura } from '@/lib/maestro/config'
import { DEFAULT_BEHAVIOR_SETTINGS } from '@/lib/aiConfig'
import { tipoDaEmpresa } from '@/lib/tipoNegocio.server'

/**
 * Importar para a base de conhecimento (v1.83, so empresa Comercial):
 *   POST { modo: 'texto', texto } -> a IA le o texto (material da empresa:
 *   apresentacao, site, tabela de planos...) e SUGERE perguntas e respostas.
 *   Nada e gravado aqui: a tela mostra a previa, a pessoa revisa e salva cada
 *   uma pela API de FAQ de sempre (POST /api/faqs, que ja indexa na busca).
 *
 * A chave e a da OpenAI da empresa (ou a padrao do sistema), a mesma da busca
 * na base. O texto do cliente nao vai para o log.
 */

const MAX_TEXTO = 20_000
const MAX_ITENS = 40

const pedidoSchema = z.object({
  modo: z.literal('texto'),
  texto: z.string().trim().min(30, 'Cole um texto um pouco maior (pelo menos 30 caracteres).').max(MAX_TEXTO, `No máximo ${MAX_TEXTO.toLocaleString('pt-BR')} caracteres por vez.`),
})

const itemSchema = z.object({
  pergunta: z.string().trim().min(3).max(500),
  resposta: z.string().trim().min(1).max(4000),
})

const INSTRUCAO = [
  'Você monta a base de conhecimento de uma empresa: perguntas e respostas que uma IA de atendimento pelo WhatsApp vai consultar para responder leads e clientes.',
  'Leia o material abaixo e escreva as perguntas que um cliente faria, cada uma com a resposta pronta, só com o que está no material.',
  'Regras:',
  '- Uma pergunta por assunto, do jeito que um cliente perguntaria. Resposta completa, clara e curta, em português do Brasil, sem markdown.',
  '- Nunca invente nada que não esteja no material (preço, prazo, condição, nome, link). Se o material não diz, não crie a pergunta.',
  '- Repita valores, links, prazos e nomes exatamente como estão no material.',
  `- No máximo ${MAX_ITENS} perguntas. Sem perguntas repetidas.`,
  'Responda SOMENTE com JSON, sem texto antes ou depois, neste formato:',
  '{"itens":[{"pergunta":"...","resposta":"..."}]}',
].join('\n')

/** JSON da resposta do modelo (aceita cercas de codigo e texto em volta). */
function lerItens(texto: string): { pergunta: string; resposta: string }[] {
  const inicio = texto.indexOf('{')
  const fim = texto.lastIndexOf('}')
  if (inicio < 0 || fim <= inicio) return []
  let bruto: unknown
  try {
    bruto = JSON.parse(texto.slice(inicio, fim + 1))
  } catch {
    return []
  }
  const lista = bruto && typeof bruto === 'object' && !Array.isArray(bruto) ? (bruto as Record<string, unknown>).itens : null
  if (!Array.isArray(lista)) return []
  const vistos = new Set<string>()
  const itens: { pergunta: string; resposta: string }[] = []
  for (const x of lista) {
    const item = itemSchema.safeParse(x)
    if (!item.success) continue
    const chave = item.data.pergunta.toLowerCase().replace(/\s+/g, ' ')
    if (vistos.has(chave)) continue
    vistos.add(chave)
    itens.push(item.data)
    if (itens.length >= MAX_ITENS) break
  }
  return itens
}

export async function POST(req: NextRequest) {
  try {
    const { companyId } = await authenticate(req)
    if (!companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })

    const validation = pedidoSchema.safeParse(await req.json().catch(() => null))
    if (!validation.success) {
      const mensagem = validation.error.issues[0]?.message || 'Dados inválidos'
      return NextResponse.json({ error: mensagem, details: validation.error.flatten().fieldErrors }, { status: 400 })
    }

    if ((await tipoDaEmpresa(companyId)) !== 'comercial') {
      return NextResponse.json({ error: 'A importação vale só para empresas do tipo Comercial nesta versão.' }, { status: 409 })
    }

    const apiKey = await resolveOpenAiKey(companyId)
    if (!apiKey) {
      return NextResponse.json({ error: 'A IA ainda não tem acesso liberado (falta a chave da OpenAI). Fale com o suporte.' }, { status: 422 })
    }

    const modelo = DEFAULT_BEHAVIOR_SETTINGS.preferred_model
    let resposta: string
    try {
      const r = await conversar({
        apiKey,
        modelo,
        temperatura: modeloAceitaTemperatura(modelo) ? 0.2 : null,
        system: INSTRUCAO,
        historico: [{ role: 'user', content: `MATERIAL DA EMPRESA:\n"""\n${validation.data.texto}\n"""` }],
        tools: [],
        executar: async () => ({ ok: false, texto: 'Sem ferramentas nesta tarefa.' }),
        maxRodadas: 1,
        prazoMs: 90_000,
      })
      resposta = r.texto
    } catch (err) {
      console.error('[faqs/importar] falha ao chamar o modelo:', (err as Error)?.name)
      return NextResponse.json({ error: 'Não consegui ler o texto agora. Tente de novo em instantes.' }, { status: 502 })
    }

    const itens = lerItens(resposta)
    if (!itens.length) {
      return NextResponse.json({ error: 'Não encontrei perguntas e respostas neste texto. Tente um trecho com mais informação.' }, { status: 422 })
    }
    return NextResponse.json({ itens })
  } catch (error) {
    return handleApiError(error, 'Erro ao importar para a base de conhecimento')
  }
}
