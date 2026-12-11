import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { loadCategoryRules, validChoice } from '@/lib/category-suggest'
import { loadCategories } from '@/lib/db-categories'

export const dynamic = 'force-dynamic'

// Leverandørkategorier (/admin/matching/kategorier): én beslutning pr. leverandørkategori → vores kategori.
// GET: alle leverandørkategorier (supplier_category_overview, migration 076) med regel, hvis der er en.
// PUT: gem/ret/fjern reglen { supplier_id, supplier_category, category|null, subcategory, auto_confirm }.

type OverviewRow = { supplier_id: string; supplier_category: string; items: number; open_items: number; examples: string[] | null }

export async function GET() {
  const denied = await requireAdmin(); if (denied) return denied
  const supabase = createServiceClient()
  const [tree, rules, { data: suppliers }] = await Promise.all([
    loadCategories(supabase), loadCategoryRules(supabase),
    supabase.from('suppliers').select('id, name, sync_state').order('name'),
  ])
  const overview: OverviewRow[] = []
  let missing = false
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.rpc('supplier_category_overview').range(from, from + 999)
    if (error) { missing = true; break }
    overview.push(...((data ?? []) as OverviewRow[]))
    if ((data ?? []).length < 1000) break
  }
  const names = new Map((suppliers ?? []).map(s => [s.id as string, s.name as string]))
  const ruleOf = new Map(rules.map(r => [`${r.supplier_id}|${r.supplier_category}`, r]))
  const rows = overview.map(o => {
    const r = ruleOf.get(`${o.supplier_id}|${o.supplier_category}`)
    ruleOf.delete(`${o.supplier_id}|${o.supplier_category}`)
    return { ...o, items: Number(o.items), open_items: Number(o.open_items), supplier_name: names.get(o.supplier_id) ?? '?', rule: r ?? null }
  })
  // Regler for leverandørkategorier, der ikke længere findes i importen, vises også (de kan fjernes)
  for (const r of ruleOf.values())
    rows.push({ supplier_id: r.supplier_id, supplier_category: r.supplier_category, items: 0, open_items: 0, examples: null, supplier_name: names.get(r.supplier_id) ?? '?', rule: r })
  // Leverandører uden kategorier i filen (Scanmarine): vis filens kolonner fra seneste import
  const feeds = (suppliers ?? []).flatMap(s => {
    const st = (s.sync_state ?? {}) as { feed_columns?: string[]; feed_columns_at?: string }
    return Array.isArray(st.feed_columns) && st.feed_columns.length ? [{ name: s.name as string, columns: st.feed_columns, at: st.feed_columns_at ?? null }] : []
  })
  return NextResponse.json({
    migration_missing: missing,
    feeds,
    tree: tree.map(c => ({ name: c.name, subcategories: (c.subcategories ?? []).map(s => s.name) })),
    rows,
  })
}

export async function PUT(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const body = await request.json().catch(() => null) as { supplier_id?: string; supplier_category?: string; category?: string | null; subcategory?: string | null; auto_confirm?: boolean } | null
  if (!body?.supplier_id || !body.supplier_category) return NextResponse.json({ error: 'Leverandør og leverandørkategori mangler' }, { status: 400 })
  const supabase = createServiceClient()
  const key = { supplier_id: body.supplier_id, supplier_category: body.supplier_category }

  if (!body.category) {
    const { error } = await supabase.from('supplier_category_map').delete().match(key)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, rule: null })
  }
  const choice = validChoice(await loadCategories(supabase), body.category, body.subcategory)
  if (!choice) return NextResponse.json({ error: 'Kategorien findes ikke i vores kategoritræ' }, { status: 400 })
  const admin = await getCurrentAdmin()
  const row: Record<string, unknown> = {
    ...key, category: choice.category, subcategory: choice.subcategory,
    updated_by: admin?.email ?? null, updated_at: new Date().toISOString(),
  }
  if (typeof body.auto_confirm === 'boolean') row.auto_confirm = body.auto_confirm
  const { error } = await supabase.from('supplier_category_map').upsert(row, { onConflict: 'supplier_id,supplier_category' })
  if (error) {
    const hint = /auto_confirm/.test(error.message) ? ' — kør migration 076' : ''
    return NextResponse.json({ error: error.message + hint }, { status: 500 })
  }
  return NextResponse.json({ ok: true, rule: { ...row, auto_confirm: body.auto_confirm ?? true } })
}
