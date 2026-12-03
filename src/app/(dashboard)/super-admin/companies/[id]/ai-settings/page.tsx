import { redirect } from 'next/navigation'

/**
 * A antiga página "Configurações de IA" foi dividida: a parte técnica (quem
 * responde, modelo e chaves, follow-up) virou Detalhes › Módulos e
 * integrações › IA por conexão; prompt, perguntas e respostas e comportamento
 * ficam no agente de cada conexão. Este endereço fica só para os links antigos
 * não darem 404.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  redirect(`/super-admin/companies/${encodeURIComponent(id)}?tab=ia`)
}
