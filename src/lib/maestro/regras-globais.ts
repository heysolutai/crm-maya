import { montarRoteiro, type FerramentaDoRoteiro } from '@/lib/ai-tools/roteiro'
import { getNativeTool } from '@/lib/ai-tools/native'
import { FERRAMENTAS_DO_FUNIL } from '@/lib/comercial/roteiro'
import { montarPartesDoPrompt } from './prompt'

/**
 * As regras globais da IA da plataforma (Maestro), v1.113: o que vale para
 * TODAS as empresas de um tipo, sem nada de uma empresa específica. É o que a
 * tela Super-admin › Regras da IA e o Hermes (ver_regras_globais) mostram.
 *
 * Montado pelo mesmo código do atendimento (montarPartesDoPrompt e o
 * roteiro), com todas as ferramentas do tipo ligadas e marcadores [entre
 * colchetes] onde entra o que é de cada empresa. Mudar uma regra global é
 * mudar o código (uma versão nova, com testes), não um texto salvo no banco.
 */

export type TipoDasRegras = 'restaurante_reserve_maya' | 'restaurante' | 'comercial'

export const TIPOS_DAS_REGRAS: { valor: TipoDasRegras; rotulo: string }[] = [
  { valor: 'restaurante_reserve_maya', rotulo: 'Restaurante com Reserve Maya' },
  { valor: 'restaurante', rotulo: 'Restaurante sem Reserve Maya' },
  { valor: 'comercial', rotulo: 'Comercial (SDR)' },
]

/** De onde vem cada parte e onde se muda. */
export const ORIGEM_DAS_PARTES = [
  {
    parte: 'Texto do agente',
    escopo: 'De cada empresa',
    onde: 'Agente de IA › Prompt (modo simples ou avançado). Hermes: alterar_campos / alterar_prompt.',
  },
  {
    parte: 'Personalidade',
    escopo: 'De cada empresa',
    onde: 'Agente de IA › Personalidade. Hermes: alterar_personalidade.',
  },
  {
    parte: 'Como responder (regras de conversa)',
    escopo: 'Global',
    onde: 'Código: src/lib/maestro/prompt.ts. Muda numa versão nova do sistema.',
  },
  {
    parte: 'Ferramentas: quando e como usar (roteiro)',
    escopo: 'Global, com trechos de cada empresa',
    onde:
      'Código: src/lib/ai-tools/roteiro.ts (restaurante) e src/lib/comercial/roteiro.ts (Comercial). Os trechos [entre colchetes] vêm de cada empresa: regras de encaminhamento, qualificação, assuntos da Agenda e as ferramentas ligadas.',
  },
  {
    parte: 'Contexto do atendimento',
    escopo: 'Gerado a cada mensagem',
    onde: 'Data, calendário dos próximos dias, nome do cliente e primeira resposta. Código: src/lib/maestro/prompt.ts.',
  },
] as const

function nativa(nome: string, tipo: 'restaurante' | 'comercial', roteiro?: string[]): FerramentaDoRoteiro | null {
  const t = getNativeTool(nome, tipo)
  return t ? { name: t.name, label: t.label, promptHint: t.promptHint, isWrite: t.isWrite, source: 'native', ...(roteiro ? { roteiro } : {}) } : null
}

/** As ferramentas do MCP do Reserve Maya, pelo nome que elas têm lá. */
const RESERVE_MAYA: { nome: string; label: string; isWrite: boolean }[] = [
  { nome: 'verificar_disponibilidade', label: 'Verificar disponibilidade', isWrite: false },
  { nome: 'criar_reserva', label: 'Criar reserva', isWrite: true },
  { nome: 'consultar_reserva', label: 'Consultar reserva', isWrite: false },
  { nome: 'alterar_reserva', label: 'Alterar reserva', isWrite: true },
  { nome: 'cancelar_reserva', label: 'Cancelar reserva', isWrite: true },
  { nome: 'get_restaurant_info', label: 'Informações da casa', isWrite: false },
  { nome: 'listar_eventos_especiais', label: 'Eventos especiais', isWrite: false },
]

function ferramentasDoTipo(tipo: TipoDasRegras): FerramentaDoRoteiro[] {
  if (tipo === 'comercial') {
    return [
      nativa('buscar_conhecimento', 'comercial'),
      ...FERRAMENTAS_DO_FUNIL.map((n) =>
        nativa(n, 'comercial', n === 'encaminhar_para_especialista' ? ['[Aqui entram a qualificação e os especialistas de cada empresa: CRM › Oportunidades › Qualificação e especialistas.]'] : undefined)
      ),
      nativa('transferir_para_humano', 'comercial'),
    ].filter((f): f is FerramentaDoRoteiro => !!f)
  }
  const nativas = [
    nativa('buscar_conhecimento', 'restaurante'),
    nativa('consultar_agenda', 'restaurante', [
      '- Assuntos que a casa tem na agenda: [os assuntos de cada casa, ex.: Happy Hour, Open Wine]. Pergunta sobre eles, com ou sem data, se responde com consultar_agenda (sem data: só o assunto).',
    ]),
    nativa('encaminhar_para_eventos', 'restaurante', ['[Aqui entram as regras de eventos personalizados de cada casa: Solicitações › Eventos.]']),
    nativa('transferir_para_humano', 'restaurante', ['[Aqui entram as regras de atendimento humano de cada casa: Solicitações › Atendimento.]']),
  ].filter((f): f is FerramentaDoRoteiro => !!f)
  if (tipo === 'restaurante') return nativas
  return [
    ...nativas,
    ...RESERVE_MAYA.map((t) => ({ name: `rm_${t.nome}`, label: t.label, promptHint: null, isWrite: t.isWrite, source: 'integration' as const, mcp: { toolName: t.nome } })),
  ]
}

export function regrasGlobaisDaIA(tipo: TipoDasRegras, agora: Date = new Date()) {
  const comercial = tipo === 'comercial'
  const partes = montarPartesDoPrompt({
    config: { promptBase: '[Texto do agente de cada empresa: aba Prompt]', usarEmojis: true, personalidade: null },
    empresaNome: comercial ? 'Empresa Exemplo' : 'Restaurante Exemplo',
    clienteNome: 'Maria',
    codigoConversa: null,
    capacidades: montarRoteiro(ferramentasDoTipo(tipo), { tipo: comercial ? 'comercial' : 'restaurante' }),
    primeiraResposta: true,
    tipo: comercial ? 'comercial' : 'restaurante',
    agora,
  })
  return {
    tipo,
    rotulo: TIPOS_DAS_REGRAS.find((t) => t.valor === tipo)?.rotulo ?? tipo,
    regras: partes.regras,
    ferramentas: partes.ferramentas,
    contexto: partes.contexto,
    origem: ORIGEM_DAS_PARTES,
  }
}
