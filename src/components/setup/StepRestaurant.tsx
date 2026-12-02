"use client";

import { forwardRef, useImperativeHandle, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { OpcoesTipoNegocio, avisoDaTrocaDeTipo } from '@/components/super-admin/company-details/TipoNegocioCard';
import { useTipoNegocioAdmin } from '@/hooks/useTipoNegocioAdmin';
import type { TipoNegocio } from '@/lib/tipoNegocio';
import { sendJson, type SetupStepHandle } from './setup-api';

/**
 * Company como volta do GET /api/companies?id= (linha crua do Prisma, em
 * camelCase). Os aliases snake_case ficam por compatibilidade com quem ainda
 * mapeia a resposta.
 */
export interface SetupCompany {
  id: string;
  name: string;
  tradeName?: string | null;
  trade_name?: string | null;
  phone?: string | null;
  documentNumber?: string | null;
  document_number?: string | null;
  email?: string | null;
  settings?: Record<string, unknown> | null;
}

interface Props {
  company: SetupCompany;
}

interface FormState {
  tradeName: string;
  phone: string;
  documentNumber: string;
  email: string;
}

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const StepRestaurant = forwardRef<SetupStepHandle, Props>(function StepRestaurant({ company }, ref) {
  const queryClient = useQueryClient();
  // Tipo de negocio desta empresa (nao a do login). Escolhido aqui, gravado no "Salvar e continuar".
  const { tipo: tipoSalvo, temCards, carregando: carregandoTipo, trocar } = useTipoNegocioAdmin(company.id);
  const [tipoEscolhido, setTipoEscolhido] = useState<TipoNegocio | null>(null);
  const tipo: TipoNegocio = tipoEscolhido ?? tipoSalvo ?? 'restaurante';
  const comercial = tipo === 'comercial';
  const trocaPendente = !!tipoSalvo && tipoEscolhido !== null && tipoEscolhido !== tipoSalvo;
  const [form, setForm] = useState<FormState>(() => ({
    tradeName: company.tradeName ?? company.trade_name ?? '',
    phone: company.phone ?? '',
    documentNumber: company.documentNumber ?? company.document_number ?? '',
    email: company.email ?? '',
  }));

  const set = (patch: Partial<FormState>) => setForm((p) => ({ ...p, ...patch }));

  useImperativeHandle(
    ref,
    () => ({
      save: async () => {
        const email = form.email.trim();
        if (email && !EMAIL_VALIDO.test(email)) {
          toast.error('E-mail inválido', { description: email });
          return false;
        }
        try {
          await sendJson(
            '/api/companies',
            'PUT',
            {
              id: company.id,
              tradeName: form.tradeName.trim() || null,
              phone: form.phone.trim() || null,
              documentNumber: form.documentNumber.trim() || null,
              email: email || null,
            },
            comercial ? 'Erro ao salvar os dados da empresa' : 'Erro ao salvar os dados do restaurante'
          );
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['company', company.id] }),
            queryClient.invalidateQueries({ queryKey: ['companies'] }),
          ]);
          if (trocaPendente && tipoEscolhido) {
            await trocar(tipoEscolhido);
            setTipoEscolhido(null);
          }
          toast.success(comercial ? 'Dados da empresa salvos' : 'Dados do restaurante salvos');
          return true;
        } catch (e) {
          toast.error((e as Error).message);
          return false;
        }
      },
    }),
    [form, company.id, queryClient, comercial, trocaPendente, tipoEscolhido, trocar]
  );

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2 sm:col-span-2">
        <Label>Tipo de negócio</Label>
        <OpcoesTipoNegocio valor={carregandoTipo ? null : tipo} desabilitado={carregandoTipo} onEscolher={setTipoEscolhido} />
        {trocaPendente && tipoEscolhido && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Ao salvar: {avisoDaTrocaDeTipo(tipoEscolhido, temCards)}
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label>Razão social</Label>
        <Input value={company.name} disabled className="bg-muted" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="setup-trade-name">Nome fantasia</Label>
        <Input
          id="setup-trade-name"
          value={form.tradeName}
          onChange={(e) => set({ tradeName: e.target.value })}
          placeholder={comercial ? 'Ex: Nome da sua empresa' : 'Ex: Cantina da Nonna'}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="setup-phone">Telefone</Label>
        <Input
          id="setup-phone"
          value={form.phone}
          onChange={(e) => set({ phone: e.target.value })}
          placeholder="(11) 99999-9999"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="setup-document">CNPJ / CPF</Label>
        <Input
          id="setup-document"
          value={form.documentNumber}
          onChange={(e) => set({ documentNumber: e.target.value })}
          placeholder="00.000.000/0001-00"
        />
      </div>
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="setup-email">{comercial ? 'E-mail da empresa' : 'E-mail do restaurante'}</Label>
        <Input
          id="setup-email"
          type="email"
          value={form.email}
          onChange={(e) => set({ email: e.target.value })}
          placeholder={comercial ? 'contato@empresa.com.br' : 'contato@restaurante.com.br'}
        />
        {!comercial && (
          <p className="text-xs text-muted-foreground">
            Também recebe o resumo semanal das avaliações quando nenhum e-mail específico for informado.
          </p>
        )}
      </div>
    </div>
  );
});
