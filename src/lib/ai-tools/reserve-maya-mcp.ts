import { getSystemSetting } from '@/lib/system-settings'

/**
 * MCP do Reserve Maya com a chave da PLATAFORMA (v1.98). O endereço e a chave
 * ficam uma vez só em Super-admin > Sistema; cada WhatsApp liga num clique
 * (Agente de IA > Ferramentas > Servidor MCP), sem colar chave.
 *
 * A chave nunca é copiada para a conexão: é lida na hora de cada chamada.
 * Trocar a chave no Sistema vale para todos os WhatsApps na hora.
 *
 * Segurança: a chave só vai junto quando as DUAS coisas valem:
 *   1. a conexão foi ligada por "Usar o MCP do Reserve Maya" (slug com o
 *      prefixo abaixo; só o super-admin cria assim);
 *   2. o endereço da conexão é exatamente o do Sistema.
 * Assim, ninguém consegue mandar a chave da plataforma para outro servidor.
 */

/** Prefixo do slug das conexões ligadas com a chave da plataforma. */
export const PREFIXO_MCP_RESERVE_MAYA = 'mcp-rm-'

export const CHAVE_URL_MCP_RESERVE_MAYA = 'reserve_maya_mcp_url'
export const CHAVE_TOKEN_MCP_RESERVE_MAYA = 'reserve_maya_mcp_token'

const semBarraFinal = (url: string) => url.trim().replace(/\/+$/, '')

/** Endereço e chave do Sistema; null se faltar um dos dois. */
export async function mcpReserveMayaDaPlataforma(): Promise<{ endereco: string; chave: string } | null> {
  const [url, chave] = await Promise.all([getSystemSetting(CHAVE_URL_MCP_RESERVE_MAYA), getSystemSetting(CHAVE_TOKEN_MCP_RESERVE_MAYA)])
  if (!url?.trim() || !chave?.trim()) return null
  return { endereco: semBarraFinal(url), chave: chave.trim() }
}

/** A conexão foi ligada com a chave da plataforma e aponta para o endereço do Sistema? */
export function usaChaveDaPlataforma(conexao: { slug: string; baseUrl: string }, plataforma: { endereco: string } | null): boolean {
  return !!plataforma && conexao.slug.startsWith(PREFIXO_MCP_RESERVE_MAYA) && semBarraFinal(conexao.baseUrl) === plataforma.endereco
}

const CABECALHOS_DE_CHAVE = new Set(['authorization', 'x-api-key', 'apikey'])

/**
 * Cabeçalhos da chamada ao MCP com a chave da plataforma, quando a conexão usa
 * ela. Chave própria cadastrada na conexão vale mais (não é trocada).
 */
export async function comChaveDaPlataforma(
  conexao: { slug: string; baseUrl: string },
  cabecalhos: Record<string, string>
): Promise<Record<string, string>> {
  if (!conexao.slug.startsWith(PREFIXO_MCP_RESERVE_MAYA)) return cabecalhos
  const plataforma = await mcpReserveMayaDaPlataforma()
  if (!usaChaveDaPlataforma(conexao, plataforma)) return cabecalhos
  if (Object.keys(cabecalhos).some((k) => CABECALHOS_DE_CHAVE.has(k.toLowerCase()))) return cabecalhos
  return { ...cabecalhos, Authorization: `Bearer ${plataforma!.chave}` }
}
