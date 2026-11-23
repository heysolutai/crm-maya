import { useState, useMemo } from "react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Eye, EyeOff, Key, AlertTriangle } from "lucide-react";
import { APIKeys } from "@/hooks/useAIConfigurations";
import { AI_MODELS } from "@/lib/aiModels";
import {
  DEFAULT_BEHAVIOR_SETTINGS,
  NIVEIS_RACIOCINIO,
  dataDoModeloBR,
  getModelByValue,
  getModelLabel,
  situacaoDoModelo,
  type AIModel,
  type NivelRaciocinio,
} from "@/lib/aiConfig";
import { REDACTED } from "@/lib/api/redact";

interface APIKeysSectionProps {
  apiKeys: APIKeys;
  preferredModel: string;
  onAPIKeysChange: (keys: APIKeys) => void;
  onPreferredModelChange: (model: string) => void;
  /** Nível de raciocínio do Maestro (só para modelos que aceitam). */
  reasoningEffort?: NivelRaciocinio;
  onReasoningEffortChange?: (nivel: NivelRaciocinio) => void;
}

const PADRAO = DEFAULT_BEHAVIOR_SETTINGS.preferred_model;

/** Nome do modelo na lista, com a data em que a OpenAI desliga (quando houver). */
function textoDoModelo(m: AIModel): string {
  const situacao = situacaoDoModelo(m);
  if (situacao === 'desligado' && m.desligaEm) return `${m.label} · desligado em ${dataDoModeloBR(m.desligaEm)}`;
  if (situacao === 'sai' && m.desligaEm) return `${m.label} · sai em ${dataDoModeloBR(m.desligaEm)}`;
  return m.label;
}

/**
 * Grupos da lista: o que o Maestro usa (Chat Completions), o que só faz
 * ferramentas pela Responses API (o Maestro ainda não usa) e os desligados.
 */
function gruposDeModelos(modelos: AIModel[]): { titulo: string; itens: AIModel[] }[] {
  const desligados = modelos.filter((m) => situacaoDoModelo(m) === 'desligado');
  const ativos = modelos.filter((m) => situacaoDoModelo(m) !== 'desligado');
  return [
    { titulo: 'Chat Completions: funcionam no Maestro', itens: ativos.filter((m) => m.provider === 'openai' && m.api !== 'responses') },
    { titulo: 'Só Responses API: o Maestro ainda não usa', itens: ativos.filter((m) => m.provider === 'openai' && m.api === 'responses') },
    { titulo: 'Outro fornecedor: o Maestro ainda não usa', itens: ativos.filter((m) => m.provider !== 'openai') },
    { titulo: 'Desligados pela OpenAI', itens: desligados },
  ].filter((g) => g.itens.length > 0);
}

/** O que acontece com o modelo escolhido no Maestro, numa frase (null = nada a dizer). */
function explicacaoDoModelo(valor: string): { texto: string; alerta: boolean } | null {
  const m = getModelByValue(valor);
  if (!m) return { texto: 'Modelo fora da lista: o Maestro usa exatamente este nome na OpenAI.', alerta: false };
  const padrao = getModelLabel(PADRAO);
  const situacao = situacaoDoModelo(m);
  if (situacao === 'desligado') {
    return { texto: `A OpenAI já desligou este modelo: o Maestro usa o ${padrao} no lugar. Escolha outro.`, alerta: true };
  }
  const data = situacao === 'sai' && m.desligaEm ? ` A OpenAI desliga este modelo em ${dataDoModeloBR(m.desligaEm)}.` : '';
  if (m.provider !== 'openai') {
    return { texto: `O Maestro ainda não usa este fornecedor: com o Maestro, a IA usa o ${padrao} no lugar.${data}`, alerta: true };
  }
  if (m.api === 'responses') {
    return {
      texto: `Este modelo só usa ferramentas pela Responses API, e o Maestro ainda usa o Chat Completions: a IA usa o ${padrao} no lugar.${data}`,
      alerta: true,
    };
  }
  return { texto: `Chat Completions: funciona no Maestro.${data}`, alerta: !!data };
}

const KEY_VALIDATIONS: Record<string, { prefix: string[]; hint: string }> = {
  openai: { prefix: ['sk-'], hint: 'Deve começar com "sk-"' },
  anthropic: { prefix: ['sk-ant-'], hint: 'Deve começar com "sk-ant-"' },
  gemini: { prefix: ['AIza'], hint: 'Deve começar com "AIza"' },
  elevenlabs: { prefix: ['el_', 'sk_'], hint: 'Deve começar com "el_" ou "sk_"' },
};

export type LLMProvider = 'openai' | 'google';

const LLM_PROVIDERS: { value: LLMProvider; label: string; icon: string; description: string }[] = [
  { value: 'openai', label: 'OpenAI', icon: '🤖', description: 'GPT-6, GPT-5.x, GPT-4.1' },
  { value: 'google', label: 'Google Gemini', icon: '✨', description: 'Gemini 2.5 Pro, Flash, Flash Lite' },
];

function isKeyFormatValid(provider: string, value: string | undefined): boolean {
  // Chave configurada (redigida pelo servidor): nao valida formato.
  if (!value || value.trim() === '' || value === REDACTED) return true;
  const validation = KEY_VALIDATIONS[provider];
  if (!validation) return true;
  return validation.prefix.some(p => value.startsWith(p));
}

export function APIKeysSection({
  apiKeys,
  preferredModel,
  onAPIKeysChange,
  onPreferredModelChange,
  reasoningEffort,
  onReasoningEffortChange,
}: APIKeysSectionProps) {
  const activeProvider: LLMProvider = (apiKeys as any).active_llm_provider || 'openai';

  const setActiveProvider = (provider: LLMProvider) => {
    onAPIKeysChange({ ...apiKeys, active_llm_provider: provider } as any);
    // Trocou de fornecedor: escolhe o padrao da plataforma (ou o primeiro que
    // ainda funciona), nunca um modelo desligado.
    const providerModels = AI_MODELS.filter(m => m.provider === provider);
    if (providerModels.length > 0 && !providerModels.some(m => m.value === preferredModel)) {
      const escolha =
        providerModels.find((m) => m.value === PADRAO) ??
        providerModels.find((m) => situacaoDoModelo(m) !== 'desligado') ??
        providerModels[0];
      onPreferredModelChange(escolha.value);
    }
  };

  const [showKeys, setShowKeys] = useState({
    openai: false,
    gemini: false,
    elevenlabs: false,
    anthropic: false,
  });

  const validations = useMemo(() => ({
    openai: isKeyFormatValid('openai', apiKeys.openai),
    anthropic: isKeyFormatValid('anthropic', apiKeys.anthropic),
    gemini: isKeyFormatValid('gemini', apiKeys.gemini),
    elevenlabs: isKeyFormatValid('elevenlabs', apiKeys.elevenlabs),
  }), [apiKeys]);

  // Nunca mostra o sentinel de chave redigida no input: fica em branco.
  const getKeyDisplay = (key: string | undefined) => (key && key !== REDACTED ? key : "");

  const filteredModels = AI_MODELS.filter(m => m.provider === activeProvider);

  const renderKeyInput = (
    id: string,
    label: string,
    provider: keyof typeof validations,
    placeholder: string,
    value: string | undefined,
    onChange: (val: string) => void,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          type={showKeys[provider] ? "text" : "password"}
          value={getKeyDisplay(value)}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={!validations[provider] ? "border-destructive focus-visible:ring-destructive" : ""}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => setShowKeys(prev => ({ ...prev, [provider]: !prev[provider] }))}
        >
          {showKeys[provider] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </Button>
      </div>
      {value === REDACTED && (
        <p className="text-xs text-emerald-600 dark:text-emerald-400">
          ✓ Chave configurada: deixe em branco para manter, ou digite uma nova para trocar.
        </p>
      )}
      {!validations[provider] && (
        <div className="flex items-center gap-1.5 text-destructive text-xs">
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>Chave inválida: {KEY_VALIDATIONS[provider]?.hint}</span>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Key className="h-4 w-4" />
        <p>As chaves de API são armazenadas de forma segura e criptografada</p>
      </div>

      {/* LLM Provider Selector */}
      <div className="space-y-2">
        <Label>Provedor LLM Ativo</Label>
        <div className="grid grid-cols-2 gap-3">
          {LLM_PROVIDERS.map((provider) => (
            <button
              key={provider.value}
              type="button"
              onClick={() => setActiveProvider(provider.value)}
              className={`flex flex-col items-center gap-1.5 p-4 rounded-lg border-2 transition-all text-left ${
                activeProvider === provider.value
                  ? 'border-primary bg-primary/5 shadow-sm'
                  : 'border-border hover:border-muted-foreground/30 hover:bg-muted/50'
              }`}
            >
              <span className="text-2xl">{provider.icon}</span>
              <span className="font-semibold text-sm">{provider.label}</span>
              <span className="text-xs text-muted-foreground text-center">{provider.description}</span>
              {activeProvider === provider.value && (
                <span className="text-xs font-medium text-primary mt-1">✓ Ativo</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* API Key for selected provider */}
      {activeProvider === 'openai' && renderKeyInput(
        "openai-key", "OpenAI API Key", "openai", "sk-proj-...",
        apiKeys.openai, (v) => onAPIKeysChange({ ...apiKeys, openai: v })
      )}

      {activeProvider === 'google' && renderKeyInput(
        "gemini-key", "Google Gemini API Key", "gemini", "AIza...",
        apiKeys.gemini, (v) => onAPIKeysChange({ ...apiKeys, gemini: v })
      )}

      <div className="space-y-2">
        <Label htmlFor="preferred-model">Modelo Preferido ({activeProvider === 'openai' ? 'OpenAI' : 'Gemini'})</Label>
        <Select value={preferredModel} onValueChange={onPreferredModelChange}>
          <SelectTrigger id="preferred-model">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {gruposDeModelos(filteredModels).map((grupo) => (
              <SelectGroup key={grupo.titulo}>
                <SelectLabel className="text-xs font-medium text-muted-foreground">{grupo.titulo}</SelectLabel>
                {grupo.itens.map((model) => (
                  <SelectItem
                    key={model.value}
                    value={model.value}
                    // Desligado: só fica escolhível se já for o salvo (para não sumir da tela).
                    disabled={situacaoDoModelo(model) === 'desligado' && model.value !== preferredModel}
                  >
                    {textoDoModelo(model)}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
        {(() => {
          const info = explicacaoDoModelo(preferredModel);
          return info ? (
            <p className={`text-xs ${info.alerta ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>{info.texto}</p>
          ) : null;
        })()}
      </div>

      {(() => {
        // Nível de raciocínio: só para modelo que aceita (com ferramentas no Chat Completions).
        const aceitos = getModelByValue(preferredModel)?.raciocinio;
        if (!aceitos?.length || !onReasoningEffortChange) return null;
        if (aceitos.length === 1) {
          const unico = NIVEIS_RACIOCINIO.find((n) => n.value === aceitos[0]);
          return (
            <div className="space-y-1">
              <Label>Nível de raciocínio</Label>
              <p className="text-xs text-muted-foreground">
                {unico?.label}: com ferramentas no Chat Completions, este modelo só aceita este nível.
              </p>
            </div>
          );
        }
        const atual = reasoningEffort && aceitos.includes(reasoningEffort) ? reasoningEffort : aceitos[0];
        return (
          <div className="space-y-2">
            <Label htmlFor="reasoning-effort">Nível de raciocínio</Label>
            <Select value={atual} onValueChange={(v) => onReasoningEffortChange(v as NivelRaciocinio)}>
              <SelectTrigger id="reasoning-effort">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NIVEIS_RACIOCINIO.filter((n) => aceitos.includes(n.value)).map((n) => (
                  <SelectItem key={n.value} value={n.value}>
                    {n.label} · {n.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Quanto mais raciocínio, mais a IA pensa antes de responder: tende a seguir melhor as regras, mas fica mais
              lenta e cara. No WhatsApp, comece por Nenhum ou Baixo.
            </p>
          </div>
        );
      })()}

      {renderKeyInput("elevenlabs-key", "ElevenLabs API Key (Text-to-Speech)", "elevenlabs", "el_...",
        apiKeys.elevenlabs, (v) => onAPIKeysChange({ ...apiKeys, elevenlabs: v }))}

      {renderKeyInput("anthropic-key", "Anthropic API Key (Claude)", "anthropic", "sk-ant-...",
        apiKeys.anthropic, (v) => onAPIKeysChange({ ...apiKeys, anthropic: v }))}
    </div>
  );
}
