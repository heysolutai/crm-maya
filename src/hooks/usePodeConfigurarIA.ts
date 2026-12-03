import { useAuth } from './useAuth';
import { useUserPermissions } from './useUserPermissions';

/**
 * Quem configura a IA nas telas (v1.91). Mesma regra do servidor
 * (src/lib/api/company-admin.ts, podeConfigurarIA):
 *   - administrador e super-admin: sempre;
 *   - gerente: só com "Pode configurar a IA" ligado para o papel Gerente.
 *
 * `ehAdmin` separa o que continua só do administrador: conexão do WhatsApp,
 * atendentes da conexão, ferramentas/chaves e pausa geral da IA.
 */
export function usePodeConfigurarIA() {
  const { role, isSuperAdmin, loading } = useAuth();
  const { permissions, isLoading } = useUserPermissions();
  const ehAdmin = isSuperAdmin || role === 'company_admin';
  const gerenteLiberado = role === 'manager' && !isLoading && permissions.can_edit_settings === true;
  return {
    pode: ehAdmin || gerenteLiberado,
    ehAdmin,
    carregando: loading || (!ehAdmin && role === 'manager' && isLoading),
  };
}
