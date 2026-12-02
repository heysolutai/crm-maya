import { CHANNEL_REGISTRY, type ChannelType } from './types';

/**
 * Nome e descricao do canal na tela. Restaurante: exatamente o
 * CHANNEL_REGISTRY de sempre ("API Reservemaya"...). Comercial (SDR): nomes
 * sem a marca de reservas.
 */
const NO_COMERCIAL: Partial<Record<ChannelType, { label: string; description: string }>> = {
  uazapi: {
    label: 'WhatsApp (QR Code)',
    description: 'WhatsApp conectado pelo QR Code, lido no celular da empresa.',
  },
};

export function rotuloDoCanal(tipo: ChannelType, comercial: boolean): { label: string; description: string } {
  const base = CHANNEL_REGISTRY[tipo];
  const troca = comercial ? NO_COMERCIAL[tipo] : undefined;
  return {
    label: troca?.label ?? base?.label ?? tipo,
    description: troca?.description ?? base?.description ?? '',
  };
}
