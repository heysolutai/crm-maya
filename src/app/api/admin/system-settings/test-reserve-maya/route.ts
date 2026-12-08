import { NextRequest, NextResponse } from 'next/server'
import { authenticate } from '@/lib/api/auth'
import { handleApiError } from '@/lib/api/errors'
import { prisma } from '@/lib/db'
import { restaurantIdDaInbox } from '@/lib/api/utils'
import { getSystemSettingFresh } from '@/lib/system-settings'
import { IntegrationHttpError } from '@/lib/ai-tools/http'
import { mcpListarFerramentas } from '@/lib/ai-tools/mcp'
import { mcpReserveMayaDaPlataforma } from '@/lib/ai-tools/reserve-maya-mcp'
import { hojeNaCasa } from '@/lib/agenda/regras'
import {
  CHAVE_SEGREDO_AVISO,
  configuracaoDoCalendario,
  testarConsultaDoCalendario,
  ultimosAvisos,
} from '@/lib/reserve-maya/calendario'

/**
 * GET /api/admin/system-settings/test-reserve-maya (só super-admin)
 *
 * Testa, com os valores SALVOS no Sistema, as três ligações com o Reserve Maya:
 *  - MCP da IA: lista as ferramentas com a chave da plataforma;
 *  - calendário: lê o mês atual do primeiro restaurante com ID na conexão;
 *  - aviso: o segredo está salvo e qual foi o último aviso aceito ou recusado.
 * Nada é gravado. Nenhuma chave sai daqui.
 */

type Estado = 'ok' | 'erro' | 'pendente' | 'desligado'
interface Resultado {
  estado: Estado
  mensagem: string
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** "08/12 às 10:05" (horário de Brasília) */
function quando(iso: string): string {
  const d = new Date(iso)
  const dia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(d)
  const hora = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).format(d)
  return `${dia} às ${hora}`
}

async function testarMcp(): Promise<Resultado> {
  const plataforma = await mcpReserveMayaDaPlataforma()
  if (!plataforma) return { estado: 'desligado', mensagem: 'Preencha o endereço e a chave do MCP e salve.' }
  try {
    const ferramentas = await mcpListarFerramentas(plataforma.endereco, { Authorization: `Bearer ${plataforma.chave}` })
    return { estado: 'ok', mensagem: `Conectou: ${ferramentas.length} ${ferramentas.length === 1 ? 'ferramenta' : 'ferramentas'} no MCP.` }
  } catch (err) {
    const status = err instanceof IntegrationHttpError ? err.status : undefined
    if (status === 401 || status === 403) return { estado: 'erro', mensagem: 'O MCP recusou a chave. Confira a chave do MCP.' }
    if (status === 404) return { estado: 'erro', mensagem: 'Endereço do MCP não encontrado. Confira o endereço.' }
    console.warn('[test-reserve-maya] MCP:', err instanceof Error ? err.message : err)
    return { estado: 'erro', mensagem: 'O MCP não respondeu. Confira o endereço ou tente de novo em alguns minutos.' }
  }
}

async function testarCalendario(): Promise<Resultado> {
  if (!(await configuracaoDoCalendario())) return { estado: 'desligado', mensagem: 'Preencha o endereço e a chave da consulta e salve.' }
  const conexoes = await prisma.inbox.findMany({
    where: { isActive: true },
    select: { channelConfig: true, company: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
    take: 500,
  })
  const alvo = conexoes.map((c) => ({ id: restaurantIdDaInbox(c.channelConfig), nome: c.company?.name ?? 'restaurante' })).find((c) => c.id)
  if (!alvo?.id) return { estado: 'erro', mensagem: 'Nenhuma conexão tem o ID do restaurante (Reserve Maya) preenchido.' }

  const mes = hojeNaCasa().slice(0, 7)
  try {
    const r = await testarConsultaDoCalendario(alvo.id, mes)
    if (r.status === 200) {
      const fechados = r.dias.filter((d) => !d.aberto).length
      const nomeMes = MESES.at(Number(mes.slice(5)) - 1) ?? mes
      return {
        estado: 'ok',
        mensagem: `Leu ${nomeMes} de ${alvo.nome}: ${r.dias.length} dias, ${fechados} ${fechados === 1 ? 'fechado' : 'fechados'}.`,
      }
    }
    if (r.status === 401 || r.status === 403) return { estado: 'erro', mensagem: 'O Reserve Maya recusou a chave da consulta. Ela deve ser igual ao MAYA_CHAT_TOKEN de lá.' }
    if (r.status === 404) return { estado: 'erro', mensagem: 'Endereço da consulta não encontrado. Confira o endereço ou se a função foi publicada no Reserve Maya.' }
    return { estado: 'erro', mensagem: `O Reserve Maya respondeu HTTP ${r.status}.` }
  } catch {
    return { estado: 'erro', mensagem: 'O Reserve Maya não respondeu em 3 segundos.' }
  }
}

async function testarAviso(): Promise<Resultado> {
  if (!(await getSystemSettingFresh(CHAVE_SEGREDO_AVISO))) return { estado: 'desligado', mensagem: 'Preencha o segredo do aviso e salve.' }
  const { aceito, recusado } = await ultimosAvisos()
  if (recusado && (!aceito || recusado.em > aceito.em)) {
    return {
      estado: 'erro',
      mensagem: `O último aviso (${quando(recusado.em)}) foi recusado: a assinatura não bate. O segredo daqui e o MAYA_CHAT_WEBHOOK_SECRET do Reserve Maya estão diferentes.`,
    }
  }
  if (aceito) {
    return { estado: 'ok', mensagem: `Último aviso recebido em ${quando(aceito.em)}${aceito.nome ? ` (${aceito.nome})` : ''}.` }
  }
  return {
    estado: 'pendente',
    mensagem: 'Nenhum aviso recebido ainda. Feche e reabra uma data de teste no Reserve Maya e teste de novo.',
  }
}

export async function GET(req: NextRequest) {
  const auth = await authenticate(req)
  if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  try {
    const [mcp, calendario, aviso] = await Promise.all([testarMcp(), testarCalendario(), testarAviso()])
    return NextResponse.json({ mcp, calendario, aviso })
  } catch (error) {
    return handleApiError(error, 'Erro ao testar o Reserve Maya')
  }
}
