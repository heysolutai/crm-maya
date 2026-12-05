import type { Personalidade } from './personalidade';

// ============================================================
// CONFIGURAÇÃO CENTRALIZADA DE IA
// Single source of truth para modelos, preços e defaults
// ============================================================

// === Interfaces ===
/**
 * Nivel de raciocinio (reasoning_effort da OpenAI). 'none' = sem raciocinio:
 * o mais rapido, o que o WhatsApp pede.
 */
export type NivelRaciocinio = 'none' | 'low' | 'medium' | 'high';

export const NIVEIS_RACIOCINIO: { value: NivelRaciocinio; label: string; hint: string }[] = [
  { value: 'none', label: 'Nenhum', hint: 'Mais rápido e barato (recomendado no WhatsApp)' },
  { value: 'low', label: 'Baixo', hint: 'Pensa um pouco antes de responder' },
  { value: 'medium', label: 'Médio', hint: 'Mais lento e caro' },
  { value: 'high', label: 'Alto', hint: 'Lento: só para teste' },
];

/** Fornecedores de IA que o Maestro chama. */
export type Fornecedor = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'xai';

/**
 * Formato da chamada com ferramentas (cada fornecedor fala um "idioma"):
 *   'chat'      -> Chat Completions (OpenAI, DeepSeek e Gemini aceitam);
 *   'responses' -> Responses API (OpenAI Terra/Sol/Astra e xAI);
 *   'messages'  -> Messages API da Anthropic (Claude).
 */
export type FormatoChamada = 'chat' | 'responses' | 'messages';

/**
 * Cada fornecedor: nome na tela, campo da chave em AiAgent.apiKeys, formato
 * padrao e o prefixo que identifica um modelo fora da lista.
 */
export const FORNECEDORES: Record<Fornecedor, { label: string; chave: string; formato: FormatoChamada; prefixo: RegExp }> = {
  openai: { label: 'OpenAI', chave: 'openai', formato: 'chat', prefixo: /^(gpt-|o\d)/i },
  anthropic: { label: 'Anthropic (Claude)', chave: 'anthropic', formato: 'messages', prefixo: /^claude-/i },
  google: { label: 'Google (Gemini)', chave: 'gemini', formato: 'chat', prefixo: /^gemini-/i },
  deepseek: { label: 'DeepSeek', chave: 'deepseek', formato: 'chat', prefixo: /^deepseek-/i },
  xai: { label: 'xAI (Grok)', chave: 'xai', formato: 'responses', prefixo: /^grok-/i },
};

export interface AIModel {
  value: string;
  label: string;
  provider: Fornecedor;
  category?: string;
  /**
   * Formato da chamada com ferramentas (pagina oficial de cada modelo).
   * Ausente = o formato padrao do fornecedor (FORNECEDORES).
   */
  api?: FormatoChamada;
  /**
   * Formato quando o raciocinio NAO e "none". Nos GPT-5.4 e 5.6 a OpenAI so
   * aceita ferramentas + raciocinio na Responses API: no Chat Completions o
   * `reasoning_effort` com ferramentas volta HTTP 400 (piloto da Maison,
   * 02-03/12/2026). Com "none" segue o `api` de sempre.
   */
  apiComRaciocinio?: FormatoChamada;
  /**
   * Niveis de raciocinio aceitos com ferramentas (o primeiro e o padrao do
   * Maestro). Ausente = o Maestro nao envia o parametro.
   */
  raciocinio?: NivelRaciocinio[];
  /** Data em que o fornecedor desliga (ou redireciona) o modelo, AAAA-MM-DD. */
  desligaEm?: string;
}

export interface ModelPricing {
  model: string;
  inputPer1M: number;
  outputPer1M: number;
}

export interface BehaviorSettings {
  response_delay_seconds: number;
  formality_level: 'formal' | 'casual' | 'neutral';
  language: string;
  use_emojis: boolean;
  max_messages_before_transfer: number;
  preferred_model: string;
  typing_indicator_delay_ms: number;
  temperature: number;
  message_debounce_seconds: number;
  audio_response_percentage: number;
  /**
   * Nivel de raciocinio do Maestro (so vale para modelos com `raciocinio` na
   * lista). Ausente = o primeiro nivel aceito pelo modelo ('none').
   */
  reasoning_effort?: NivelRaciocinio;
  /**
   * Fornecedor gravado junto com o modelo pela tela de Provedores. Modelo de
   * outro fornecedor ou da Responses API so roda com ele: escolha antiga (de
   * antes desses fornecedores existirem no Maestro) segue no modelo padrao.
   */
  model_provider?: Fornecedor;
  /**
   * Como a IA usa as respostas do FAQ (v1.92): 'exata' envia o texto
   * cadastrado; 'adaptar' escreve do jeito dela. Ausente: Comercial 'exata',
   * restaurante 'adaptar' (ver modoRespostaFaq).
   */
  faq_resposta?: 'exata' | 'adaptar';
  /** Painel de Personalidade (v1.93, src/lib/personalidade.ts). Ausente = nada escolhido. */
  personalidade?: Personalidade;
}

export interface Prompts {
  prompt_completo?: string;    // PROMPT COMPLETO - campo único
  persona?: string;            // PERSONA - quem é a IA (legado)
  behavior?: string;           // COMPORTAMENTO - como agir (legado)
  attendance_funnel?: string;  // FUNIL DE ATENDIMENTO (legado)
  scheduling_funnel?: string;  // FUNIL DE AGENDAMENTO (legado)
  business_rules?: string;     // REGRAS DE NEGÓCIO (legado)
  first_message?: string;      // Mensagem de boas-vindas (campo removido da UI; mantido opcional pra compat com dados antigos)
}

// === Modelos de IA Disponíveis ===
// OpenAI conferido nas paginas oficiais em 22/11/2026 (models, deprecations,
// pricing). Modelo desligado continua na lista (marcado) para nao sumir da
// tela de quem ainda tem ele salvo; o Maestro troca pelo padrao.
const RACIOCINIO_COMPLETO: NivelRaciocinio[] = ['none', 'low', 'medium', 'high'];

export const AI_MODELS: AIModel[] = [
  // === OpenAI atuais: ferramentas no Chat Completions (o Maestro usa) ===
  // GPT-6 Luna: no Chat Completions, ferramentas so com raciocinio "none".
  { value: 'gpt-6-luna', label: 'GPT-6 Luna', provider: 'openai', category: 'reasoning', api: 'chat', raciocinio: ['none'] },
  // GPT-5.4 e 5.6: raciocinio "none" no Chat Completions (como sempre); com
  // raciocinio (low/medium/high) a chamada vai pela Responses API.
  { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', provider: 'openai', category: 'reasoning', api: 'chat', apiComRaciocinio: 'responses', raciocinio: RACIOCINIO_COMPLETO },
  { value: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', provider: 'openai', category: 'reasoning', api: 'chat', apiComRaciocinio: 'responses', raciocinio: RACIOCINIO_COMPLETO },
  { value: 'gpt-5.4-mini-2026-03-17', label: 'GPT-5.4 Mini', provider: 'openai', category: 'reasoning', api: 'chat', apiComRaciocinio: 'responses', raciocinio: RACIOCINIO_COMPLETO },
  { value: 'gpt-5.4-nano-2026-03-17', label: 'GPT-5.4 Nano', provider: 'openai', category: 'reasoning', api: 'chat', apiComRaciocinio: 'responses', raciocinio: RACIOCINIO_COMPLETO, desligaEm: '2027-04-01' },
  { value: 'gpt-5.1-2025-11-13', label: 'GPT-5.1', provider: 'openai', category: 'reasoning', api: 'chat', raciocinio: RACIOCINIO_COMPLETO, desligaEm: '2027-04-01' },

  // === OpenAI atuais: ferramentas so pela Responses API (o Maestro chama nesse formato).
  // Sol e Astra recusam raciocinio "none".
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', provider: 'openai', category: 'reasoning', api: 'responses', raciocinio: RACIOCINIO_COMPLETO },
  { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'openai', category: 'reasoning', api: 'responses', raciocinio: ['low', 'medium', 'high'] },
  { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', provider: 'openai', category: 'reasoning', api: 'responses', raciocinio: ['low', 'medium', 'high'] },

  // === OpenAI GPT-4.1 / 4o (sem raciocinio) ===
  // GPT-4.1 Mini: padrao da plataforma. A OpenAI DESLIGA em 14/01/2027
  // (substituto indicado: gpt-6-luna). Continua o padrao ate decidirmos a troca.
  { value: 'gpt-4.1-mini-2025-04-14', label: 'GPT-4.1 Mini', provider: 'openai', category: 'general', api: 'chat', desligaEm: '2027-01-14' },
  { value: 'gpt-4.1-2025-04-14', label: 'GPT-4.1', provider: 'openai', category: 'general', api: 'chat', desligaEm: '2027-01-14' },
  { value: 'gpt-4o', label: 'GPT-4o (Multimodal)', provider: 'openai', category: 'legacy', api: 'chat', desligaEm: '2027-01-14' },
  { value: 'gpt-4o-mini', label: 'GPT-4o Mini (Multimodal)', provider: 'openai', category: 'legacy', api: 'chat', desligaEm: '2027-01-14' },

  // === OpenAI desligados ou desligando ===
  { value: 'gpt-5-2025-08-07', label: 'GPT-5', provider: 'openai', category: 'reasoning', api: 'chat', desligaEm: '2026-12-11' },
  { value: 'gpt-5-mini-2025-08-07', label: 'GPT-5 Mini', provider: 'openai', category: 'reasoning', api: 'chat', desligaEm: '2026-12-11' },
  { value: 'gpt-5-nano-2025-08-07', label: 'GPT-5 Nano', provider: 'openai', category: 'reasoning', api: 'chat', desligaEm: '2026-12-11' },
  { value: 'o3-2025-04-16', label: 'O3 (Reasoning)', provider: 'openai', category: 'reasoning', api: 'chat', desligaEm: '2026-12-11' },
  { value: 'gpt-4.1-nano-2025-04-14', label: 'GPT-4.1 Nano', provider: 'openai', category: 'general', api: 'chat', desligaEm: '2026-10-23' },
  { value: 'o4-mini-2025-04-16', label: 'O4 Mini (Reasoning)', provider: 'openai', category: 'reasoning', api: 'chat', desligaEm: '2026-10-23' },
  { value: 'gpt-4-turbo', label: 'GPT-4 Turbo', provider: 'openai', category: 'legacy', api: 'chat', desligaEm: '2026-10-23' },
  { value: 'gpt-4', label: 'GPT-4', provider: 'openai', category: 'legacy', api: 'chat', desligaEm: '2026-10-23' },
  { value: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo', provider: 'openai', category: 'legacy', api: 'chat', desligaEm: '2026-10-23' },
  
  // === Anthropic (Claude): Messages API. Sem temperatura; raciocinio = effort.
  // "Nenhum" so onde a Anthropic deixa desligar (Haiku: disabled; Sonnet: between_tools).
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'anthropic', category: 'general', raciocinio: ['low', 'none', 'medium', 'high'] },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic', category: 'general', raciocinio: ['low', 'none', 'medium', 'high'] },
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'anthropic', category: 'reasoning', raciocinio: ['low', 'medium', 'high'] },

  // === Google (Gemini): Chat Completions compativel. Nos 3 e 4 o raciocinio nao desliga.
  { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', provider: 'google', category: 'general', raciocinio: ['low', 'medium', 'high'] },
  { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', provider: 'google', category: 'general', raciocinio: ['low', 'medium', 'high'] },
  { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', provider: 'google', category: 'general', raciocinio: ['low', 'medium', 'high'] },
  { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', provider: 'google', category: 'reasoning', raciocinio: ['low', 'medium', 'high'] },
  { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', provider: 'google', category: 'general', raciocinio: ['none', 'low', 'medium', 'high'] },
  // O Google redireciona estes dois para outros modelos em 01/12/2026.
  { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'google', category: 'reasoning', desligaEm: '2026-12-01' },
  { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', provider: 'google', category: 'general', desligaEm: '2026-12-01' },

  // === DeepSeek: Chat Completions compativel, sempre com o modo de raciocinio
  // DESLIGADO (o mais rapido; e com ferramentas o raciocinio exigiria ser devolvido).
  { value: 'deepseek-flash', label: 'DeepSeek Flash', provider: 'deepseek', category: 'general' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', provider: 'deepseek', category: 'general' },

  // === xAI (Grok): Responses API (o caminho principal da xAI para ferramentas).
  { value: 'grok-4.20-0309-non-reasoning', label: 'Grok 4.20 (sem raciocínio)', provider: 'xai', category: 'general' },
  { value: 'grok-4.20-0309-reasoning', label: 'Grok 4.20 (com raciocínio)', provider: 'xai', category: 'reasoning' },
  { value: 'grok-4.7', label: 'Grok 4.7', provider: 'xai', category: 'reasoning' },
];

// === Preços por 1 Milhão de Tokens (USD) ===
export const AI_MODEL_PRICING: ModelPricing[] = [
  // === OpenAI atuais (pagina de pricing, 22/11/2026, Standard, contexto curto) ===
  { model: 'gpt-6-luna', inputPer1M: 0.1, outputPer1M: 0.5 },
  { model: 'gpt-5.6-luna', inputPer1M: 0.2, outputPer1M: 1.2 },
  { model: 'gpt-5.6-terra', inputPer1M: 2.0, outputPer1M: 12.0 },
  { model: 'gpt-5.4-mini-2026-03-17', inputPer1M: 0.75, outputPer1M: 4.5 },
  { model: 'gpt-5.4-nano-2026-03-17', inputPer1M: 0.2, outputPer1M: 1.25 },
  { model: 'gpt-5.1-2025-11-13', inputPer1M: 1.25, outputPer1M: 10.0 },
  { model: 'gpt-6.1-terra', inputPer1M: 1.0, outputPer1M: 5.0 },
  { model: 'gpt-6.2-sol', inputPer1M: 2.0, outputPer1M: 10.0 },
  { model: 'gpt-6.2-astra', inputPer1M: 8.0, outputPer1M: 40.0 },

  // === OpenAI GPT-5 Series ===
  { model: 'gpt-5-2025-08-07', inputPer1M: 10.0, outputPer1M: 30.0 },
  { model: 'gpt-5-mini-2025-08-07', inputPer1M: 0.4, outputPer1M: 1.6 },
  { model: 'gpt-5-nano-2025-08-07', inputPer1M: 0.15, outputPer1M: 0.6 },
  
  // === OpenAI GPT-4.1 Series ===
  { model: 'gpt-4.1-2025-04-14', inputPer1M: 2.0, outputPer1M: 8.0 },
  { model: 'gpt-4.1-mini-2025-04-14', inputPer1M: 0.3, outputPer1M: 1.2 },
  { model: 'gpt-4.1-nano-2025-04-14', inputPer1M: 0.1, outputPer1M: 0.4 },
  
  // === OpenAI O-Series (Reasoning) ===
  { model: 'o3-2025-04-16', inputPer1M: 15.0, outputPer1M: 60.0 },
  { model: 'o4-mini-2025-04-16', inputPer1M: 1.1, outputPer1M: 4.4 },
  
  // === OpenAI Legacy ===
  { model: 'gpt-4o', inputPer1M: 2.5, outputPer1M: 10.0 },
  { model: 'gpt-4o-mini', inputPer1M: 0.15, outputPer1M: 0.6 },
  { model: 'gpt-4-turbo', inputPer1M: 10.0, outputPer1M: 30.0 },
  { model: 'gpt-4', inputPer1M: 30.0, outputPer1M: 60.0 },
  { model: 'gpt-3.5-turbo', inputPer1M: 0.5, outputPer1M: 1.5 },
  
  // === Google Gemini (pagina de pricing, 23/11/2026, texto, contexto curto) ===
  { model: 'gemini-3.1-flash-lite', inputPer1M: 0.25, outputPer1M: 1.5 },
  { model: 'gemini-3.5-flash-lite', inputPer1M: 0.3, outputPer1M: 2.5 },
  // Preco promocional ate 31/12/2026; depois US$ 1,50 / 7,50.
  { model: 'gemini-3.8-flash', inputPer1M: 0.75, outputPer1M: 3.75 },
  { model: 'gemini-4-hydrogen', inputPer1M: 1.5, outputPer1M: 7.5 },
  { model: 'gemini-2.5-pro', inputPer1M: 1.25, outputPer1M: 10.0 },
  { model: 'gemini-2.5-flash', inputPer1M: 0.3, outputPer1M: 2.5 },
  { model: 'gemini-2.5-flash-lite', inputPer1M: 0.1, outputPer1M: 0.4 },

  // === Anthropic Claude (tabela de modelos da Anthropic, 03/11/2026) ===
  // Haiku 5.5: ate 100 mil tokens de entrada (acima, US$ 0,50 / 2,50).
  { model: 'claude-haiku-5-5', inputPer1M: 0.1, outputPer1M: 0.5 },
  { model: 'claude-sonnet-5-5', inputPer1M: 2.0, outputPer1M: 10.0 },
  { model: 'claude-opus-5-5', inputPer1M: 4.0, outputPer1M: 20.0 },

  // === DeepSeek (pagina de pricing, 23/11/2026): preco de horario de pico, sem
  // cache; fora do pico custa metade. A estimativa fica do lado seguro.
  { model: 'deepseek-flash', inputPer1M: 0.3, outputPer1M: 1.2 },
  { model: 'deepseek-v4-pro', inputPer1M: 1.32, outputPer1M: 3.96 },

  // === xAI Grok (pagina de modelos, 23/11/2026, prompt abaixo de 200 mil tokens) ===
  { model: 'grok-4.20-0309-non-reasoning', inputPer1M: 1.25, outputPer1M: 2.5 },
  { model: 'grok-4.20-0309-reasoning', inputPer1M: 1.25, outputPer1M: 2.5 },
  { model: 'grok-4.7', inputPer1M: 2.0, outputPer1M: 6.0 },
];

// === Valores Padrão Centralizados ===
export const DEFAULT_BEHAVIOR_SETTINGS: BehaviorSettings = {
  response_delay_seconds: 3,
  formality_level: 'casual',
  language: 'pt-BR',
  use_emojis: true,
  max_messages_before_transfer: 10,
  preferred_model: 'gpt-4.1-mini-2025-04-14',
  typing_indicator_delay_ms: 30000,
  temperature: 0.4,
  message_debounce_seconds: 35,
  audio_response_percentage: 0,
};

/**
 * "Esperar o cliente terminar de escrever" (message_debounce_seconds) quando o
 * agente e do Maestro e nunca salvou um valor. O padrao acima (35 s) e o do
 * fluxo do n8n, que tem o proprio debounce e le este mesmo campo pela API.
 */
export const ESPERA_PADRAO_MAESTRO_S = 10;

export const DEFAULT_PROMPTS: Prompts = {
  prompt_completo: '',
  first_message: '',
};

// === Helper Functions ===
export const getModelByValue = (value: string): AIModel | undefined => {
  return AI_MODELS.find(model => model.value === value);
};

export const getModelLabel = (value: string): string => {
  return getModelByValue(value)?.label || value;
};

/** Fornecedor do modelo: o da lista; fora da lista, pelo prefixo do nome; senao OpenAI. */
export function fornecedorDoModelo(nome: string): Fornecedor {
  const conhecido = getModelByValue(nome);
  if (conhecido) return conhecido.provider;
  const achado = (Object.keys(FORNECEDORES) as Fornecedor[]).find((f) => f !== 'openai' && FORNECEDORES[f].prefixo.test(nome));
  return achado ?? 'openai';
}

/** Formato da chamada com ferramentas: o do modelo, ou o padrao do fornecedor. */
export function formatoDoModelo(nome: string): FormatoChamada {
  return getModelByValue(nome)?.api ?? FORNECEDORES[fornecedorDoModelo(nome)].formato;
}

/**
 * Formato desta chamada: o do modelo, ou o `apiComRaciocinio` quando vai com
 * raciocinio (low/medium/high). "none" ou sem raciocinio = o formato de sempre.
 */
export function formatoDaChamada(nome: string, raciocinio: string | null | undefined): FormatoChamada {
  const comRaciocinio = !!raciocinio && raciocinio !== 'none';
  const especial = comRaciocinio ? getModelByValue(nome)?.apiComRaciocinio : undefined;
  return especial ?? formatoDoModelo(nome);
}

/**
 * Nivel para repetir a chamada quando o fornecedor recusa o raciocinio pedido:
 * "none" se o modelo aceita; senao null (nao envia o parametro).
 */
export function raciocinioDeRecuo(nome: string): NivelRaciocinio | null {
  return getModelByValue(nome)?.raciocinio?.includes('none') ? 'none' : null;
}

/** O agente tem chave para o fornecedor? OpenAI sempre tem (cai na chave padrao do sistema). */
export function temChaveDoFornecedor(apiKeys: unknown, fornecedor: Fornecedor): boolean {
  if (fornecedor === 'openai') return true;
  const chaves = apiKeys && typeof apiKeys === 'object' ? (apiKeys as Record<string, unknown>) : {};
  const valor = chaves[FORNECEDORES[fornecedor].chave];
  return typeof valor === 'string' && valor.trim().length > 0;
}

/**
 * Modelo que, antes dos outros fornecedores, o Maestro trocava pelo padrao:
 * de outro fornecedor ou so com ferramentas na Responses API.
 */
export function modeloDeFornecedorNovo(nome: string): boolean {
  const conhecido = getModelByValue(nome);
  if (conhecido) return conhecido.provider !== 'openai' || conhecido.api === 'responses';
  return fornecedorDoModelo(nome) !== 'openai';
}

/**
 * Por que o Maestro nao roda este modelo (null = roda):
 *   - desligado pelo fornecedor (a chamada seria recusada);
 *   - de outro fornecedor sem a chave dele no agente;
 *   - de fornecedor novo salvo sem o fornecedor junto (escolha antiga): segue no
 *     padrao como antes, ate alguem escolher de novo em Provedores.
 * `escolhaDireta` = escolhido agora (teste do Hermes): dispensa o ultimo item.
 */
export function motivoModeloIndisponivel(
  nome: string,
  ctx: { apiKeys?: unknown; fornecedorSalvo?: unknown; escolhaDireta?: boolean } = {}
): string | null {
  const conhecido = getModelByValue(nome);
  if (conhecido && situacaoDoModelo(conhecido) === 'desligado') return 'foi desligado pelo fornecedor';
  const fornecedor = fornecedorDoModelo(nome);
  if (!temChaveDoFornecedor(ctx.apiKeys, fornecedor)) {
    return `precisa da chave ${FORNECEDORES[fornecedor].label}`;
  }
  if (!ctx.escolhaDireta && modeloDeFornecedorNovo(nome) && ctx.fornecedorSalvo !== fornecedor) {
    return 'foi escolhido antes do Maestro aceitar esse fornecedor: escolha de novo para ativar';
  }
  return null;
}

/** AAAA-MM-DD -> DD/MM/AAAA. */
export function dataDoModeloBR(iso: string): string {
  const [a, m, d] = iso.split('-');
  return a && m && d ? `${d}/${m}/${a}` : iso;
}

/**
 * Situacao do modelo na OpenAI hoje: 'desligado' (passou da data: a OpenAI
 * recusa), 'sai' (tem data marcada), null (sem data).
 */
export function situacaoDoModelo(m: Pick<AIModel, 'desligaEm'> | undefined, hoje: Date = new Date()): 'desligado' | 'sai' | null {
  if (!m?.desligaEm) return null;
  const hojeIso = hoje.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  return m.desligaEm <= hojeIso ? 'desligado' : 'sai';
}

export function calculateCost(
  model: string,
  inputTokens: number,
  outputTokens: number
): { inputCost: number; outputCost: number; totalCost: number } {
  const pricing = AI_MODEL_PRICING.find(p => p.model === model);
  
  if (!pricing) {
    console.warn(`Pricing not found for model: ${model}`);
    return { inputCost: 0, outputCost: 0, totalCost: 0 };
  }
  
  const inputCost = (inputTokens / 1_000_000) * pricing.inputPer1M;
  const outputCost = (outputTokens / 1_000_000) * pricing.outputPer1M;
  const totalCost = inputCost + outputCost;
  
  return {
    inputCost: Number(inputCost.toFixed(6)),
    outputCost: Number(outputCost.toFixed(6)),
    totalCost: Number(totalCost.toFixed(6)),
  };
}

export function getModelPricing(model: string): ModelPricing | null {
  return AI_MODEL_PRICING.find(p => p.model === model) || null;
}
