/**
 * v1.98 - Sem colar chave:
 *  - MCP do Reserve Maya: endereço e chave em Super-admin > Sistema; a conexão
 *    ligada por "Usar o MCP do Reserve Maya" recebe a chave na hora de cada
 *    chamada. A chave NUNCA vai para outro servidor.
 *  - UazAPI: a lista de instâncias do servidor padrão (token de administrador
 *    do ambiente) e o token buscado na hora; a lista não leva token.
 */

const mockSetting = jest.fn()
jest.mock('@/lib/system-settings', () => ({
  getSystemSetting: (...a: unknown[]) => mockSetting(...a),
  KNOWN_SETTINGS: jest.requireActual('@/lib/system-settings').KNOWN_SETTINGS,
}))
jest.mock('@/lib/db', () => ({ prisma: {} }))

import { comChaveDaPlataforma, mcpReserveMayaDaPlataforma, PREFIXO_MCP_RESERVE_MAYA, usaChaveDaPlataforma } from '@/lib/ai-tools/reserve-maya-mcp'
import { listaDeInstanciasDisponivel, listarInstanciasDoServidor, tokenDaInstanciaDoServidor } from '@/lib/channels/uazapi-instancias'
import { KNOWN_SETTINGS } from '@/lib/system-settings'

const URL_RM = 'https://mcp.reservemaya.com.br/mcp'
const configurar = (url: string | undefined, chave: string | undefined) =>
  mockSetting.mockImplementation(async (k: string) => (k === 'reserve_maya_mcp_url' ? url : k === 'reserve_maya_mcp_token' ? chave : undefined))

const daPlataforma = { slug: `${PREFIXO_MCP_RESERVE_MAYA}abcd1234-1a2b3c`, baseUrl: URL_RM }

describe('MCP do Reserve Maya com a chave da plataforma', () => {
  beforeEach(() => {
    mockSetting.mockReset()
    configurar(`${URL_RM}/`, 'chave-secreta')
  })

  it('a página Sistema tem os dois campos (a chave é secreta)', () => {
    const url = KNOWN_SETTINGS.find((s) => s.key === 'reserve_maya_mcp_url')
    const chave = KNOWN_SETTINGS.find((s) => s.key === 'reserve_maya_mcp_token')
    expect(url?.isSecret).toBe(false)
    expect(chave?.isSecret).toBe(true)
  })

  it('lê o Sistema sem a barra final; faltando um dos dois, null', async () => {
    expect(await mcpReserveMayaDaPlataforma()).toEqual({ endereco: URL_RM, chave: 'chave-secreta' })
    configurar(URL_RM, undefined)
    expect(await mcpReserveMayaDaPlataforma()).toBeNull()
  })

  it('conexão ligada pelo botão: a chave entra na hora', async () => {
    expect(await comChaveDaPlataforma(daPlataforma, { 'X-Outro': '1' })).toEqual({ 'X-Outro': '1', Authorization: 'Bearer chave-secreta' })
  })

  it('trocar a chave no Sistema vale na próxima chamada', async () => {
    configurar(URL_RM, 'chave-nova')
    expect((await comChaveDaPlataforma(daPlataforma, {})).Authorization).toBe('Bearer chave-nova')
  })

  it('SEGURANÇA: endereço diferente do Sistema não recebe a chave', async () => {
    const outro = { ...daPlataforma, baseUrl: 'https://servidor-de-alguem.com/mcp' }
    expect(await comChaveDaPlataforma(outro, {})).toEqual({})
    expect(usaChaveDaPlataforma(outro, { endereco: URL_RM })).toBe(false)
  })

  it('SEGURANÇA: conexão comum (colada à mão) com o mesmo endereço não recebe a chave', async () => {
    const comum = { slug: 'mcp-abcd1234-1a2b3c', baseUrl: URL_RM }
    expect(await comChaveDaPlataforma(comum, {})).toEqual({})
    expect(mockSetting).not.toHaveBeenCalled()
  })

  it('chave própria na conexão vale mais', async () => {
    expect(await comChaveDaPlataforma(daPlataforma, { authorization: 'Bearer propria' })).toEqual({ authorization: 'Bearer propria' })
  })

  it('Sistema sem chave: nada muda (a chamada segue e o erro aparece como falta de acesso)', async () => {
    configurar(URL_RM, '')
    expect(await comChaveDaPlataforma(daPlataforma, {})).toEqual({})
  })
})

describe('instâncias do servidor UazAPI padrão', () => {
  const ambiente = { ...process.env }
  const fetchOriginal = global.fetch
  const mockFetch = jest.fn()

  beforeEach(() => {
    process.env.UAZAPI_BASE_URL = 'https://api.reservemaya.uazapi.com/'
    process.env.WHATSAPP_ADMIN_TOKEN = 'admin-123'
    mockFetch.mockReset()
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [
        { id: 'i2', name: 'casa-brisa', token: 'tok-brisa', status: 'connected', owner: '5541999998888', profileName: 'Casa Brisa' },
        { id: 'i1', name: 'aspas', token: 'tok-aspas', status: 'disconnected', owner: '', profileName: '' },
        { id: 'i3', name: 'sem-token', token: '', status: 'connected' },
      ],
    })
    global.fetch = mockFetch as unknown as typeof fetch
  })

  afterAll(() => {
    process.env = ambiente
    global.fetch = fetchOriginal
  })

  it('sem o token de administrador no ambiente: indisponível', () => {
    delete process.env.WHATSAPP_ADMIN_TOKEN
    expect(listaDeInstanciasDisponivel()).toBe(false)
  })

  it('chama /instance/all com o admintoken, no servidor sem a barra final', async () => {
    await listarInstanciasDoServidor()
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.reservemaya.uazapi.com/instance/all',
      expect.objectContaining({ headers: expect.objectContaining({ admintoken: 'admin-123' }) })
    )
  })

  it('a lista NÃO leva token; conectadas primeiro; sem token fica de fora', async () => {
    const lista = await listarInstanciasDoServidor()
    expect(lista).toEqual([
      { id: 'i2', nome: 'casa-brisa', numero: '5541999998888', perfil: 'Casa Brisa', conectada: true },
      { id: 'i1', nome: 'aspas', numero: null, perfil: null, conectada: false },
    ])
    expect(JSON.stringify(lista)).not.toContain('tok-')
  })

  it('o token é buscado na hora, pelo id escolhido', async () => {
    expect(await tokenDaInstanciaDoServidor('i2')).toBe('tok-brisa')
    expect(await tokenDaInstanciaDoServidor('nao-existe')).toBeNull()
  })

  it('servidor fora do ar: erro (a tela oferece colar o token)', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })
    await expect(listarInstanciasDoServidor()).rejects.toThrow('HTTP 401')
  })
})
