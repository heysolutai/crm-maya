import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { authenticate } from '@/lib/api/auth';
import { handleCors, jsonResponse, errorResponse, badRequestResponse } from '@/lib/api/cors';
import { handleApiErrorCors } from '@/lib/api/errors'
import { manterChavesProtegidas } from '@/lib/tipoNegocio'

const updateSettingsSchema = z.object({
  company_id: z.string().uuid('Invalid company_id format').optional(),
  settings: z.record(z.string(), z.any()).refine(obj => Object.keys(obj).length > 0, { message: 'Settings object cannot be empty' }),
});

export async function OPTIONS(req: NextRequest) {
  return handleCors(req) || jsonResponse(null);
}

export async function GET(req: NextRequest) {
  try {
    const { companyId } = await authenticate(req);

    const company = await prisma.company.findUnique({
      where: { id: companyId! },
      select: { id: true, name: true, settings: true },
    });

    if (!company) {
      return errorResponse('Company not found', 404);
    }

    return jsonResponse({ success: true, settings: company.settings });
  } catch (error) {
    return handleApiErrorCors(error, 'Erro')
  }
}

export async function PUT(req: NextRequest) {
  try {
    const { agentId, companyId: authCompanyId } = await authenticate(req);

    const body = await req.json();
    const validation = updateSettingsSchema.safeParse(body);

    if (!validation.success) {
      return badRequestResponse('Invalid request data: ' + JSON.stringify(validation.error.flatten().fieldErrors));
    }

    const { company_id, settings } = validation.data;

    // Determine target company: use company_id from body if super_admin, otherwise use auth company
    let targetCompanyId = authCompanyId;

    if (company_id && company_id !== authCompanyId) {
      // Only super_admin can update other companies
      if (!agentId) {
        return errorResponse('Cannot update other company settings with API key', 403);
      }
      const isSuperAdmin = await prisma.userRole.findFirst({
        where: { userId: agentId, role: 'super_admin' },
      });
      if (!isSuperAdmin) {
        return errorResponse('Access denied', 403);
      }
      targetCompanyId = company_id;
    }

    // Merge with existing settings
    const existing = await prisma.company.findUnique({
      where: { id: targetCompanyId! },
      select: { settings: true },
    });

    const currentSettings = (existing?.settings as Record<string, unknown>) || {};
    // Tipo de negocio e qualificacao comercial so mudam pelas rotas proprias (validadas).
    const mergedSettings = manterChavesProtegidas(currentSettings, { ...currentSettings, ...settings });

    const updated = await prisma.company.update({
      where: { id: targetCompanyId! },
      data: { settings: mergedSettings as Prisma.InputJsonValue },
      select: { id: true, name: true, settings: true },
    });

    return jsonResponse({ success: true, settings: updated.settings });
  } catch (error) {
    return handleApiErrorCors(error, '[company/settings] Error')
  }
}
