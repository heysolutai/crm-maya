/**
 * Instâncias do servidor UazAPI PADRÃO (o mesmo do Reserve Maya), lidas com o
 * token de administrador que o CRM já tem no ambiente (WHATSAPP_ADMIN_TOKEN).
 * Serve para o "Usar token existente" sem colar o token (v1.98): o
 * super-admin escolhe a instância numa lista e o CRM pega o token sozinho.
 *
 * O token das instâncias NUNCA sai daqui para o navegador: a lista leva só
 * nome, número e situação; o token é buscado de novo na hora de conectar.
 * Só o servidor padrão: dos outros (ex.: NicoChat) o CRM não tem o token de
 * administrador, e lá continua o token colado à mão.
 */

export interface InstanciaDoServidor {
  /** Identificador da instância no servidor (o que a tela devolve ao conectar). */
  id: string
  nome: string
  /** WhatsApp conectado (só dígitos), quando o servidor informa. */
  numero: string | null
  /** Nome do perfil do WhatsApp. */
  perfil: string | null
  conectada: boolean
}

const semBarraFinal = (url: string) => url.trim().replace(/\/+$/, '')

/** Endereço do servidor padrão (UAZAPI_BASE_URL), sem barra final. */
export function servidorPadraoUazapi(): string {
  return semBarraFinal(process.env.UAZAPI_BASE_URL || '')
}

/** Dá para listar? (servidor padrão e token de administrador no ambiente) */
export function listaDeInstanciasDisponivel(): boolean {
  return !!servidorPadraoUazapi() && !!(process.env.WHATSAPP_ADMIN_TOKEN || '').trim()
}

const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

async function instanciasComToken(): Promise<Array<InstanciaDoServidor & { token: string }>> {
  const servidor = servidorPadraoUazapi()
  const admin = (process.env.WHATSAPP_ADMIN_TOKEN || '').trim()
  if (!servidor || !admin) throw new Error('servidor UazAPI padrão ou token de administrador não configurado')

  const controle = new AbortController()
  const limite = setTimeout(() => controle.abort(), 15000)
  try {
    const res = await fetch(`${servidor}/instance/all`, {
      headers: { Accept: 'application/json', admintoken: admin },
      signal: controle.signal,
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`UazAPI /instance/all respondeu HTTP ${res.status}`)
    const dados: unknown = await res.json()
    const lista: unknown[] = Array.isArray(dados)
      ? dados
      : dados && typeof dados === 'object' && Array.isArray((dados as { instances?: unknown }).instances)
        ? ((dados as { instances: unknown[] }).instances)
        : []
    return lista
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => {
        const numero = texto(x.owner ?? x.phone).replace(/\D/g, '')
        return {
          id: texto(x.id) || texto(x.name),
          nome: texto(x.name) || texto(x.id),
          numero: numero || null,
          perfil: texto(x.profileName) || null,
          conectada: texto(x.status).toLowerCase() === 'connected',
          token: texto(x.token),
        }
      })
      .filter((i) => i.id && i.token)
  } finally {
    clearTimeout(limite)
  }
}

/** A lista para a tela (sem token): conectadas primeiro, depois por nome. */
export async function listarInstanciasDoServidor(): Promise<InstanciaDoServidor[]> {
  const lista = await instanciasComToken()
  return lista
    .map(({ token: _token, ...resto }) => {
      void _token
      return resto
    })
    .sort((a, b) => Number(b.conectada) - Number(a.conectada) || a.nome.localeCompare(b.nome, 'pt-BR'))
}

/** O token da instância escolhida (null = não está mais no servidor). */
export async function tokenDaInstanciaDoServidor(id: string): Promise<string | null> {
  const lista = await instanciasComToken()
  return lista.find((i) => i.id === id)?.token ?? null
}
