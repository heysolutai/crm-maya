'use client'
import Inboxes from '@/views/pages/app/Inboxes'
import { ExigeConfigIA } from '@/components/agente-ia/ExigeConfigIA'

export default function Page() {
  return (
    <ExigeConfigIA>
      <Inboxes />
    </ExigeConfigIA>
  )
}
