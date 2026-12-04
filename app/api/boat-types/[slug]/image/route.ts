import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/api-admin'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { isBoatSlug } from '@/lib/shop/boat-types'
import { setBoatImage } from '@/lib/shop/boat-settings'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ slug: string }> }

// POST /api/boat-types/[slug]/image — uploader bådtypens billede (forsidens bådknap + hero på bådtypesiden).
// Body: multipart/form-data med "file". DELETE fjerner billedet.
export async function POST(request: Request, { params }: Ctx) {
  const denied = await requireAdmin(); if (denied) return denied
  const { slug } = await params
  if (!isBoatSlug(slug)) return NextResponse.json({ error: 'Ukendt bådtype' }, { status: 400 })

  let form: FormData
  try { form = await request.formData() } catch { return NextResponse.json({ error: 'Ugyldig form data' }, { status: 400 }) }
  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Ingen fil' }, { status: 400 })
  const types: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' }
  const ext = types[file.type]
  if (!ext) return NextResponse.json({ error: 'Filtype ikke understøttet (jpg, png, webp, avif)' }, { status: 400 })
  if (file.size > 8 * 1024 * 1024) return NextResponse.json({ error: 'Filen er større end 8 MB' }, { status: 400 })

  const supabase = createServiceClient()
  const path = `boat-types/${slug}/${Date.now()}.${ext}`
  const { error: upErr } = await supabase.storage.from('product-images')
    .upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: false })
  if (upErr) return NextResponse.json({ error: `Upload fejlede: ${upErr.message}` }, { status: 500 })
  const { data: { publicUrl } } = supabase.storage.from('product-images').getPublicUrl(path)

  const err = await setBoatImage(slug, publicUrl, (await getCurrentAdmin())?.email ?? null)
  if (err) return NextResponse.json({ error: err }, { status: 500 })
  return NextResponse.json({ image_url: publicUrl })
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const denied = await requireAdmin(); if (denied) return denied
  const { slug } = await params
  const err = await setBoatImage(slug, null, (await getCurrentAdmin())?.email ?? null)
  if (err) return NextResponse.json({ error: err }, { status: 400 })
  return NextResponse.json({ ok: true })
}
