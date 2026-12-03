'use client'
import { useParams } from 'next/navigation'
import InboxDetail from '@/views/pages/app/InboxDetail'
import { ExigeConfigIA } from '@/components/agente-ia/ExigeConfigIA'

export default function Page() {
  const params = useParams<{ id: string }>()
  return (
    <ExigeConfigIA>
      <InboxDetail inboxId={params.id} />
    </ExigeConfigIA>
  )
}
