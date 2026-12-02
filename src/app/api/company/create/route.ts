import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { authenticate } from '@/lib/api/auth';
import { handleCors, jsonResponse, errorResponse, badRequestResponse } from '@/lib/api/cors';
import { handleApiErrorCors } from '@/lib/api/errors'
import { TIPO_COMERCIAL } from '@/lib/tipoNegocio'
import { MENSAGENS_CRIACAO_EMPRESA as MSG, ehMensagemDaCriacao } from '@/lib/empresas/mensagens-criacao'

const createCompanySchema = z.object({
  companyName: z.string().trim().min(1, MSG.nomeObrigatorio),
  ownerEmail: z.string().email(MSG.emailInvalido),
  ownerFullName: z.string().optional(),
  ownerPassword: z.string().min(8, MSG.senhaCurta).optional(),
  // Tipo de negocio (v1.83). Sem ele, ou "restaurante", a empresa nasce como sempre.
  tipo: z.enum(['restaurante', 'comercial'], { message: MSG.tipoInvalido }).optional(),
});

export async function OPTIONS(req: NextRequest) {
  return handleCors(req) || jsonResponse(null);
}

export async function POST(req: NextRequest) {
  try {
    const { agentId } = await authenticate(req);

    if (!agentId) {
      return errorResponse(MSG.soSuperAdmin, 403);
    }

    const roles = await prisma.userRole.findFirst({
      where: { userId: agentId, role: 'super_admin' },
    });

    if (!roles) {
      return errorResponse(MSG.soSuperAdmin, 403);
    }

    const body = await req.json();
    const validation = createCompanySchema.safeParse(body);

    if (!validation.success) {
      // A primeira recusa, no texto da tela (o detalhe tecnico fica no log).
      const primeira = validation.error.issues[0]?.message;
      console.warn('[company/create] dados invalidos:', JSON.stringify(validation.error.flatten().fieldErrors));
      return badRequestResponse(ehMensagemDaCriacao(primeira) ? primeira : MSG.dadosInvalidos);
    }

    const { companyName, ownerFullName, ownerPassword, tipo } = validation.data;
    const ownerEmail = validation.data.ownerEmail.toLowerCase();

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: { email: ownerEmail.toLowerCase() },
    });

    let ownerId: string;
    let isNewUser = false;

    if (existingUser) {
      if (existingUser.companyId) {
        return badRequestResponse(MSG.emailDeOutraEmpresa);
      }
      // Conta de super admin sem empresa: nao vira administrador de empresa
      // (o login dela passaria a pertencer a empresa nova sem ninguem notar).
      const ehSuperAdmin = await prisma.userRole.findFirst({
        where: { userId: existingUser.id, role: 'super_admin' },
        select: { id: true },
      });
      if (ehSuperAdmin) {
        return badRequestResponse(MSG.emailDeSuperAdmin);
      }
      ownerId = existingUser.id;
    } else {
      const hash = ownerPassword
        ? await bcrypt.hash(ownerPassword, 12)
        : await bcrypt.hash(Math.random().toString(36).slice(-12), 12);

      const newUser = await prisma.user.create({
        data: {
          email: ownerEmail,
          passwordHash: hash,
          fullName: ownerFullName || ownerEmail.split('@')[0],
        },
      });

      ownerId = newUser.id;
      isNewUser = true;
    }

    // Update user profile
    await prisma.user.update({
      where: { id: ownerId },
      data: {
        email: ownerEmail,
        fullName: ownerFullName || ownerEmail.split('@')[0],
      },
    });

    // Create company and assign owner
    let companyId: string;
    try {
      const newCompany = await prisma.company.create({
        data: {
          name: companyName,
          email: ownerEmail,
          // Comercial (SDR) ja nasce com o tipo gravado; restaurante nasce como sempre.
          ...(tipo === 'comercial' ? { settings: { segment: TIPO_COMERCIAL } } : {}),
        },
      });
      companyId = newCompany.id;

      // Assign user to company
      await prisma.user.update({
        where: { id: ownerId },
        data: { companyId },
      });

      // Assign company_admin role
      await prisma.userRole.create({
        data: { userId: ownerId, role: 'company_admin', companyId },
      });
    } catch (createCompanyError) {
      console.error('Erro ao criar restaurante:', createCompanyError);
      if (isNewUser) {
        await prisma.user.delete({ where: { id: ownerId } });
      }
      return errorResponse(MSG.falhaInterna, 500);
    }

    // O restaurante ja nasce com uma API key ativa (pronta pro N8N). Best-effort -
    // nao quebra o cadastro se falhar. Aparece na checklist de primeiros passos
    // e nas configuracoes pra o dono copiar.
    try {
      await prisma.apiKey.create({
        data: {
          companyId,
          name: 'API padrão',
          key: `rm_${randomBytes(24).toString('hex')}`,
          isActive: true,
          createdBy: ownerId,
        },
      });
    } catch (apiKeyError) {
      console.error('Falha ao auto-criar API key do restaurante:', apiKeyError);
    }

    // Skip link generation (was supabase.auth.admin.generateLink)

    const company = await prisma.company.findUnique({
      where: { id: companyId },
    });

    return jsonResponse({
      success: true,
      data: {
        companyId,
        company,
        ownerId,
        ownerEmail,
        message: isNewUser
          ? (ownerPassword ? 'Restaurante criado com sucesso. Senha definida.' : 'Restaurante criado com sucesso.')
          : 'Restaurante criado com sucesso. Usuário existente associado.',
      },
    });
  } catch (error) {
    return handleApiErrorCors(error, 'Unexpected error')
  }
}
