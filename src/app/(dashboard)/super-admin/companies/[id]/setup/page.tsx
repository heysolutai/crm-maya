import { redirect } from 'next/navigation'

/**
 * O antigo "setup guiado" saiu (confundia com as telas definidas): dados da
 * empresa, módulos e IA ficam em Detalhes; a conexão (WhatsApp) e o agente em
 * Conexões. Este endereço fica só para os links antigos não darem 404.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  redirect(`/super-admin/companies/${encodeURIComponent(id)}`)
}
