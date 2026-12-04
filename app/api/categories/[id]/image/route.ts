import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/api-admin'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

// POST /api/categories/[id]/image — uploader kategoriens hero-billede (bredformat, øverst på kategorisiden) til Storage og
// sætter categories.image_url. Body: multipart/form-data med "file".
export async function POST(request: Request, { params }: Ctx) {
  const denied = await requireAdmin(); if (denied) return denied
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Ugyldigt id' }, { status: 400 })

  let form: FormData
  try { form = await request.formData() } catch { return NextResponse.json({ error: 'Ugyldig form data' }, { status: 400 }) }
  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Ingen fil' }, { status: 400 })
  const types: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg' }
  const ext = types[file.type]
  if (!ext) return NextResponse.json({ error: 'Filtype ikke understøttet (jpg, png, webp, avif, svg)' }, { status: 400 })
  if (file.size > 8 * 1024 * 1024) return NextResponse.json({ error: 'Filen er større end 8 MB' }, { status: 400 })

  const supabase = createServiceClient()
  const path = `categories/${id}/${Date.now()}.${ext}`
  const { error: upErr } = await supabase.storage.from('product-images')
    .upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: false })
  if (upErr) return NextResponse.json({ error: `Upload fejlede: ${upErr.message}` }, { status: 500 })
  const { data: { publicUrl } } = supabase.storage.from('product-images').getPublicUrl(path)

  const { error } = await supabase.from('categories').update({ image_url: publicUrl }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ image_url: publicUrl })
}
