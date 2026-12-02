import { randomUUID } from 'node:crypto';

/**
 * Comercial (SDR): conexao criada SEM numero ("Conectar depois").
 *
 * Serve para configurar o Agente de IA, as perguntas e respostas e testar a
 * IA antes de ter o numero em maos. Nenhuma instancia e criada no provedor:
 * a inbox nasce desconectada, sem token, com channelConfig.pendente = true.
 * O numero entra depois pela aba Conexao (/api/agents/[id]/provisionar), que
 * cria a instancia e gera o QR Code como na criacao normal.
 *
 * Sem token a inbox nao recebe nem envia nada, e o cron de status ja pula
 * inbox sem token. Restaurante nao tem essa opcao.
 */
export const CHAVE_PENDENTE = 'pendente';

/** A conexao ainda nao tem instancia no provedor (criada com "Conectar depois"). */
export function ehConexaoPendente(channelConfig: unknown, instanceApiKey: unknown): boolean {
  const cfg =
    channelConfig && typeof channelConfig === 'object' && !Array.isArray(channelConfig)
      ? (channelConfig as Record<string, unknown>)
      : {};
  return cfg[CHAVE_PENDENTE] === true && !instanceApiKey;
}

/** Nome provisorio e unico, ate a instancia real existir. */
export function instanceNamePendente(): string {
  return `pendente-${randomUUID()}`;
}

/** channelConfig sem a marca de pendente (o resto, como o ID do restaurante, fica). */
export function semMarcaPendente(channelConfig: unknown): Record<string, unknown> {
  const cfg =
    channelConfig && typeof channelConfig === 'object' && !Array.isArray(channelConfig)
      ? { ...(channelConfig as Record<string, unknown>) }
      : {};
  delete cfg[CHAVE_PENDENTE];
  return cfg;
}
