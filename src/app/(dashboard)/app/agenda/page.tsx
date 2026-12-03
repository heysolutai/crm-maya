'use client'
import { CalendarDays } from 'lucide-react'
import Agenda from '@/views/pages/app/Agenda'
import { EmptyState } from '@/components/ui/empty-state'
import { useTipoNegocio } from '@/hooks/useTipoNegocio'
import { ExigeConfigIA } from '@/components/agente-ia/ExigeConfigIA'

/** Comercial (SDR) nao tem Agenda da Casa (o menu ja esconde; aqui e o acesso pelo endereco). */
export default function Page() {
  const { comercial } = useTipoNegocio()
  if (comercial) {
    return (
      <EmptyState
        icon={CalendarDays}
        title="A Agenda da Casa não faz parte do tipo Comercial"
        description="Ela serve para restaurantes informarem o que muda em cada data. Valores e regras da empresa ficam na base de conhecimento."
      />
    )
  }
  return (
    <ExigeConfigIA>
      <Agenda />
    </ExigeConfigIA>
  )
}
