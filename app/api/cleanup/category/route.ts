import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/api-admin'
import { loadCategories } from '@/lib/db-categories'
import { validChoice } from '@/lib/category-suggest'

export const dynamic = 'force-dynamic'

// POST /api/cleanup/category { name, category, subcategory } → erstat kategorinavnet med vores kategori på alle produkter
// POST /api/cleanup/category { name, remove: true }           → fjern navnet fra alle produkter
// Kun navne der IKKE er i vores træ kan ændres her.
export async function POST(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const body = await request.json().catch(() => null) as { name?: string; category?: string; subcategory?: string | null; remove?: boolean } | null
  const name = body?.name?.trim()
  if (!name) return NextResponse.json({ error: 'Kategorinavn mangler' }, { status: 400 })
  const supabase = createServiceClient()
  const tree = await loadCategories(supabase)
  if (tree.some(c => c.name === name || (c.subcategories ?? []).some(s => s.name === name)))
    return NextResponse.json({ error: `"${name}" er en af vores egne kategorier` }, { status: 400 })

  let next: string[] = []
  if (!body?.remove) {
    const choice = validChoice(tree, body?.category, body?.subcategory)
    if (!choice) return NextResponse.json({ error: 'Vælg en kategori fra vores kategoritræ' }, { status: 400 })
    next = [choice.category, ...(choice.subcategory ? [choice.subcategory] : [])]
  }
  const { data, error } = await supabase.rpc('replace_product_category', { p_old: name, p_new: next })
  if (error) return NextResponse.json({ error: /replace_product_category/.test(error.message) ? 'Kør migration 078' : error.message }, { status: 500 })
  return NextResponse.json({ ok: true, updated: data as number })
}
