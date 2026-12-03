import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { podeConfigurarIA } from '@/lib/api/company-admin'
import { tipoNegocio } from '@/lib/tipoNegocio'
import { QUALIFICACAO_PADRAO, lerQualificacao, qualificacaoSchema } from '@/lib/comercial/qualificacao'
import { ErroConfig, alterarQualificacao, versaoDaQualificacao } from '@/lib/mcp-crm/configuracao'

/**
 * Qualificacao do lead (modo Comercial): quando vira oportunidade, perguntas
 * (obrigatorias travam o encaminhamento) e fora do perfil. Fica em
 * Company.settings.comercial.qualificacao, gravada SO por esta rota (as rotas
 * genericas de settings nao mexem nela).
 *
 * Ler: qualquer chamada autenticada da empresa (sessao, chave de API, MCP).
 * Gravar: administrador da empresa (ou super-admin) e o MCP do super-admin
 * (loopback), a mesma regra das rotas /api/mcp-config. A chave de API da
 * empresa (n8n) nao grava.
 *
 * PUT { ...qualificacao, versao?, simular?, motivo? }: troca a qualificacao
 * inteira. `versao` (do GET) recusa se alguem mexeu no meio; `simular`
 * devolve o antes e o depois sem gravar. Toda gravacao entra no historico
 * (ConfigChange): o MCP lista e desfaz.
 */

function comoObjeto(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

const opcoesSchema = z.object({
  versao: z.string().trim().max(64).optional(),
  simular: z.boolean().optional(),
  motivo: z.string().trim().min(3).max(300).optional(),
})

const NOME_DO_CAMPO: Record<string, string> = {
  interesse: 'Conta como interesse',
  naoInteresse: 'Não conta como interesse',
  perguntas: 'Perguntas de qualificação',
  foraDoPerfil: 'Fora do perfil quando',
  mensagemForaDoPerfil: 'Mensagem de despedida (fora do perfil)',
  versao: 'versao',
  simular: 'simular',
  motivo: 'motivo',
}

/** "perguntas.0.rotulo" -> "Pergunta 1 (nome)". */
function campoLegivel(caminho: PropertyKey[]): string {
  const [raiz, indice, campo] = caminho
  if (raiz === 'perguntas' && typeof indice === 'number') {
    const parte = campo === 'rotulo' ? ' (nome)' : campo === 'pergunta' ? ' (como perguntar)' : ''
    return `Pergunta ${indice + 1}${parte}`
  }
  return NOME_DO_CAMPO[String(raiz)] ?? String(raiz ?? '')
}

function dadosInvalidos(error: z.ZodError): NextResponse {
  const problemas = error.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message, rotulo: campoLegivel(i.path) }))
  return NextResponse.json(
    {
      error: `Dados inválidos. ${problemas.map((p) => (p.rotulo ? `${p.rotulo}: ${p.mensagem}` : p.mensagem)).join(' | ')}`,
      details: error.flatten().fieldErrors,
      problemas,
    },
    { status: 400 }
  )
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })

    const company = await prisma.company.findUnique({ where: { id: auth.companyId }, select: { settings: true } })
    if (!company) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 404 })

    const qualificacao = lerQualificacao(company.settings)
    const salva = !!Object.keys(comoObjeto(comoObjeto(comoObjeto(company.settings).comercial).qualificacao)).length
    return NextResponse.json({
      tipo: tipoNegocio(company.settings),
      qualificacao,
      /** Marca da versao lida: o PUT do MCP exige (recusa se mudou no meio). */
      versao: versaoDaQualificacao(qualificacao),
      padrao: QUALIFICACAO_PADRAO,
      salva,
    })
  } catch (error) {
    return handleApiError(error, 'Erro ao carregar a qualificacao')
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })
    if (!auth.viaMcpAdmin && !(await podeConfigurarIA(auth))) {
      return NextResponse.json({ error: 'Apenas o administrador (ou o gerente liberado) pode alterar a qualificação' }, { status: 403 })
    }

    const corpo = await req.json().catch(() => null)
    const validation = qualificacaoSchema.safeParse(corpo)
    if (!validation.success) return dadosInvalidos(validation.error)
    const opcoes = opcoesSchema.safeParse(comoObjeto(corpo))
    if (!opcoes.success) return dadosInvalidos(opcoes.error)

    const r = await alterarQualificacao(auth.companyId, validation.data, {
      ...opcoes.data,
      origem: auth.viaMcpAdmin ? 'mcp' : 'tela',
    })
    if (r.simulado) return NextResponse.json(r)
    return NextResponse.json({ ...r, qualificacao: lerQualificacao({ comercial: { qualificacao: r.depois } }), salva: true })
  } catch (error) {
    // Frase nossa (empresa nao e Comercial, versao mudou): vai como esta.
    if (error instanceof ErroConfig) return NextResponse.json({ error: error.message }, { status: error.status })
    return handleApiError(error, 'Erro ao salvar a qualificacao')
  }
}
