import { useState } from "react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Check, Eye, EyeOff } from "lucide-react";
import { APIKeys } from "@/hooks/useAIConfigurations";
import {
  AI_MODELS,
  DEFAULT_BEHAVIOR_SETTINGS,
  FORNECEDORES,
  NIVEIS_RACIOCINIO,
  dataDoModeloBR,
  getModelByValue,
  getModelLabel,
  getModelPricing,
  motivoModeloIndisponivel,
  situacaoDoModelo,
  temChaveDoFornecedor,
  type AIModel,
  type Fornecedor,
  type NivelRaciocinio,
} from "@/lib/aiConfig";
import { REDACTED } from "@/lib/api/redact";

interface APIKeysSectionProps {
  apiKeys: APIKeys;
  preferredModel: string;
  onAPIKeysChange: (keys: APIKeys) => void;
  onPreferredModelChange: (model: string) => void;
  /** Fornecedor gravado junto com o modelo (sem ele, modelo de fornecedor novo segue no padrao). */
  fornecedorSalvo?: string;
  /** Nível de raciocínio do Maestro (só para modelos que aceitam). */
  reasoningEffort?: NivelRaciocinio;
  onReasoningEffortChange?: (nivel: NivelRaciocinio) => void;
}

const PADRAO = DEFAULT_BEHAVIOR_SETTINGS.preferred_model;
const ORDEM: Fornecedor[] = ["openai", "anthropic", "google", "deepseek", "xai"];

/** Chaves na tela, na ordem; `prefixos` só para avisar erro de digitação. */
const CHAVES: { campo: keyof APIKeys; rotulo: string; placeholder: string; prefixos: string[] }[] = [
  { campo: "openai", rotulo: "OpenAI", placeholder: "sk-...", prefixos: ["sk-"] },
  { campo: "anthropic", rotulo: "Anthropic", placeholder: "sk-ant-...", prefixos: ["sk-ant-"] },
  { campo: "gemini", rotulo: "Google Gemini", placeholder: "AIza...", prefixos: ["AIza"] },
  { campo: "deepseek", rotulo: "DeepSeek", placeholder: "sk-...", prefixos: ["sk-"] },
  { campo: "xai", rotulo: "xAI", placeholder: "xai-...", prefixos: ["xai-"] },
  { campo: "elevenlabs", rotulo: "ElevenLabs (voz)", placeholder: "sk_...", prefixos: ["el_", "sk_"] },
];

/** Prefixos esperados por chave (a tela de salvar usa a mesma lista). */
export const PREFIXOS_DAS_CHAVES = CHAVES;

export function chaveComFormatoValido(valor: string | undefined, prefixos: string[]): boolean {
  // Vazia ou já configurada (redigida pelo servidor): não valida formato.
  if (!valor || valor.trim() === "" || valor === REDACTED) return true;
  return prefixos.some((p) => valor.startsWith(p));
}

function textoDoModelo(m: AIModel): string {
  const situacao = situacaoDoModelo(m);
  if (situacao === "desligado" && m.desligaEm) return `${m.label} · desligado em ${dataDoModeloBR(m.desligaEm)}`;
  if (situacao === "sai" && m.desligaEm) return `${m.label} · sai em ${dataDoModeloBR(m.desligaEm)}`;
  return m.label;
}

const dinheiro = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Preço numa linha curta: "US$ 0,30 entrada · 1,20 saída por milhão de tokens". */
function precoDoModelo(valor: string): string | null {
  const p = getModelPricing(valor);
  return p ? `US$ ${dinheiro(p.inputPer1M)} entrada · ${dinheiro(p.outputPer1M)} saída por milhão de tokens` : null;
}

export function APIKeysSection({
  apiKeys,
  preferredModel,
  onAPIKeysChange,
  onPreferredModelChange,
  fornecedorSalvo,
  reasoningEffort,
  onReasoningEffortChange,
}: APIKeysSectionProps) {
  const [visivel, setVisivel] = useState<Partial<Record<keyof APIKeys, boolean>>>({});

  const grupos = ORDEM.map((f) => ({
    fornecedor: f,
    temChave: temChaveDoFornecedor(apiKeys, f),
    itens: AI_MODELS.filter((m) => m.provider === f),
  })).filter((g) => g.itens.length > 0);

  const conhecido = getModelByValue(preferredModel);
  const motivo = motivoModeloIndisponivel(preferredModel, { apiKeys, fornecedorSalvo });
  const preco = precoDoModelo(preferredModel);
  const aceitos = conhecido?.raciocinio ?? [];
  const nivel = reasoningEffort && aceitos.includes(reasoningEffort) ? reasoningEffort : aceitos[0];

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Label htmlFor="preferred-model">Modelo</Label>
        <Select value={preferredModel} onValueChange={onPreferredModelChange}>
          <SelectTrigger id="preferred-model">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {grupos.map((g) => (
              <SelectGroup key={g.fornecedor}>
                <SelectLabel className="text-xs font-medium text-muted-foreground">
                  {FORNECEDORES[g.fornecedor].label}
                  {g.temChave ? "" : " · sem chave"}
                </SelectLabel>
                {g.itens.map((m) => (
                  <SelectItem
                    key={m.value}
                    value={m.value}
                    // Sem chave ou desligado: só fica escolhível se já for o salvo (para não sumir da tela).
                    disabled={(!g.temChave || situacaoDoModelo(m) === "desligado") && m.value !== preferredModel}
                  >
                    {textoDoModelo(m)}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
            {!conhecido && preferredModel && (
              <SelectGroup>
                <SelectLabel className="text-xs font-medium text-muted-foreground">Fora da lista</SelectLabel>
                <SelectItem value={preferredModel}>{preferredModel}</SelectItem>
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        {preco && <p className="text-xs text-muted-foreground">{preco}</p>}
        {motivo && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Este modelo {motivo}. Enquanto isso, a IA usa o {getModelLabel(PADRAO)}.
          </p>
        )}
      </div>

      {aceitos.length > 1 && onReasoningEffortChange && (
        <div className="space-y-2">
          <Label htmlFor="reasoning-effort">Raciocínio</Label>
          <Select value={nivel} onValueChange={(v) => onReasoningEffortChange(v as NivelRaciocinio)}>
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
        </div>
      )}

      <div className="space-y-3">
        <Label>Chaves</Label>
        {CHAVES.map((c) => {
          const valor = apiKeys[c.campo];
          const texto = typeof valor === "string" ? valor : undefined;
          const configurada = texto === REDACTED;
          const valida = chaveComFormatoValido(texto, c.prefixos);
          return (
            <div key={c.campo} className="grid grid-cols-1 sm:grid-cols-[140px_1fr] items-start sm:items-center gap-1.5 sm:gap-3">
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                {c.rotulo}
                {configurada && <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-label="configurada" />}
              </span>
              <div className="space-y-1">
                <div className="flex gap-2">
                  <Input
                    type={visivel[c.campo] ? "text" : "password"}
                    autoComplete="off"
                    value={configurada ? "" : texto ?? ""}
                    onChange={(e) => onAPIKeysChange({ ...apiKeys, [c.campo]: e.target.value })}
                    placeholder={configurada ? "Configurada · digite para trocar" : c.placeholder}
                    className={valida ? "" : "border-destructive focus-visible:ring-destructive"}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={visivel[c.campo] ? "Esconder chave" : "Mostrar chave"}
                    onClick={() => setVisivel((v) => ({ ...v, [c.campo]: !v[c.campo] }))}
                  >
                    {visivel[c.campo] ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </Button>
                </div>
                {!valida && <p className="text-xs text-destructive">Deve começar com {c.prefixos.join(" ou ")}</p>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
