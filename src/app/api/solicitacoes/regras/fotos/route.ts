import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { authenticate } from '@/lib/api/auth'
import { podeConfigurarIA } from '@/lib/api/company-admin'
import { handleApiError } from '@/lib/api/errors'
import { uploadToB2, MIME_TO_EXT } from '@/lib/storage'

/**
 * POST /api/solicitacoes/regras/fotos — foto da apresentacao de uma regra de
 * encaminhamento (JPG, PNG ou WebP, ate 5 MB). Devolve a URL publica.
 * So o administrador do restaurante. (Antes morava em /api/events/upload, que
 * saiu com os eventos legados na v1.76.)
 */

const MAX_SIZE = 5 * 1024 * 1024
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp'])

export async function POST(req: NextRequest) {
  // authenticate lanca AuthError sem sessao: dentro do try, vira 401 (handleApiError).
  try {
    const auth = await authenticate(req)
    if (!auth.companyId) return NextResponse.json({ error: 'Empresa nao encontrada' }, { status: 403 })
    if (!(await podeConfigurarIA(auth))) {
      return NextResponse.json({ error: 'Apenas o administrador (ou o gerente liberado) pode enviar fotos' }, { status: 403 })
    }
    const form = await req.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Nenhuma foto enviada' }, { status: 400 })
    }
    if (file.size > MAX_SIZE) {
      return NextResponse.json({ error: 'A foto é grande demais (máximo 5 MB).' }, { status: 400 })
    }
    if (!ALLOWED.has(file.type)) {
      return NextResponse.json({ error: 'Use fotos JPG, PNG ou WebP.' }, { status: 400 })
    }

    const ext = MIME_TO_EXT[file.type] || 'jpg'
    const key = `media/${auth.companyId}/regras/foto_${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`
    const url = await uploadToB2(Buffer.from(await file.arrayBuffer()), key, file.type)
    return NextResponse.json({ url }, { status: 201 })
  } catch (error) {
    return handleApiError(error, 'Erro ao enviar a foto')
  }
}
