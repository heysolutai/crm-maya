/**
 * Recusas da criacao de empresa (POST /api/company/create), ja no texto da
 * tela. A rota responde com elas e a janela "Nova empresa" mostra a mensagem
 * exatamente como veio (o tradutor generico de erros nao as reconhece e caia
 * em "Ocorreu um erro inesperado"). Arquivo puro: rota e tela usam o mesmo.
 */
export const MENSAGENS_CRIACAO_EMPRESA = {
  soSuperAdmin: 'Só o super admin pode criar empresas. Entre de novo com a conta de super admin.',
  nomeObrigatorio: 'Informe o nome da empresa.',
  emailInvalido: 'O e-mail do administrador é inválido. Confira e tente de novo.',
  senhaCurta: 'A senha do administrador precisa ter pelo menos 8 caracteres.',
  tipoInvalido: 'Tipo de negócio inválido. Escolha Restaurante ou Comercial (SDR).',
  dadosInvalidos: 'Confira os dados da nova empresa e tente de novo.',
  emailDeOutraEmpresa:
    'Este e-mail já é o login de um usuário de outra empresa. Use outro e-mail para o administrador.',
  emailDeSuperAdmin:
    'Este e-mail é de uma conta de super admin e não pode ser o administrador de uma empresa. Use outro e-mail.',
  falhaInterna: 'Não foi possível criar a empresa agora. Tente de novo em instantes.',
} as const

const CONHECIDAS = new Set<string>(Object.values(MENSAGENS_CRIACAO_EMPRESA))

/** A mensagem veio da rota de criacao e pode ir direto para a tela. */
export function ehMensagemDaCriacao(mensagem: unknown): mensagem is string {
  return typeof mensagem === 'string' && CONHECIDAS.has(mensagem)
}
