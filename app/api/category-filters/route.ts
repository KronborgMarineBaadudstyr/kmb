import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'

export const dynamic = 'force-dynamic'

// GET — alle filterrækker + vores kategoritræ (kategorier og underkategorier) + kendte egenskabsnavne.
// Underkategorier har nøglen "Kategori > Underkategori" i category_attribute_filters.category.
export async function GET() {
  const denied = await requireAdmin(); if (denied) return denied
  const supabase = createServiceClient()

  const [{ data: filters }, { data: cats }, { data: globalAttrs }] = await Promise.all([
    supabase.from('category_attribute_filters').select('*').order('category').order('position').order('attribute_name'),
    supabase.from('categories').select('name, subcategories, active').order('sort_order'),
    supabase.from('variant_attributes').select('name').order('sort_order'),   // tom før migration 065
  ])

  const tree = ((cats ?? []) as { name: string; subcategories: unknown; active: boolean | null }[])
    .filter(c => c.active !== false)
    .map(c => ({
      name: c.name,
      subcategories: (Array.isArray(c.subcategories) ? c.subcategories as { name?: unknown }[] : [])
        .map(x => typeof x?.name === 'string' ? x.name.trim() : '').filter(Boolean),
    }))
  const knownAttributes = ((globalAttrs ?? []) as { name: string }[]).map(a => a.name)
  return NextResponse.json({ data: filters ?? [], tree, knownAttributes })
}

// POST — gem ét filter (opret eller opdatér på kategori + egenskab), eller kopiér alle filtre fra én kategori til en
// anden: { copy_from, category } (underkategori, der skal have egne filtre i stedet for at arve kategoriens)
export async function POST(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const supabase = createServiceClient()
  const body = await request.json().catch(() => ({}))
  const category = typeof body.category === 'string' ? body.category.trim() : ''
  if (!category) return NextResponse.json({ error: 'Kategori mangler' }, { status: 400 })
  const now = new Date().toISOString()

  if (typeof body.copy_from === 'string') {
    const { data: src, error } = await supabase.from('category_attribute_filters')
      .select('attribute_name, filter_label, use_for_search, position').eq('category', body.copy_from)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const rows = (src ?? []).map(r => ({ ...r, category, updated_at: now }))
    if (rows.length === 0) return NextResponse.json({ data: [] })
    const { data, error: e2 } = await supabase.from('category_attribute_filters')
      .upsert(rows, { onConflict: 'category,attribute_name' }).select()
    if (e2) return NextResponse.json({ error: e2.message }, { status: 500 })
    return NextResponse.json({ data })
  }

  const attribute_name = typeof body.attribute_name === 'string' ? body.attribute_name.trim() : ''
  if (!attribute_name) return NextResponse.json({ error: 'Egenskab mangler' }, { status: 400 })
  const row: Record<string, unknown> = { category, attribute_name, updated_at: now }
  for (const k of ['filter_label', 'use_for_search', 'position'] as const) if (k in body) row[k] = body[k]
  const { data, error } = await supabase.from('category_attribute_filters')
    .upsert(row, { onConflict: 'category,attribute_name' }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ data })
}
