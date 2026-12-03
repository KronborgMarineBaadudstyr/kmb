import type { SupabaseClient } from '@supabase/supabase-js'
import { assignFromDB, loadCategories, type DBCategory } from '@/lib/db-categories'

// Kategori til nye produkter — altid i VORES kategoritræ (categories), aldrig leverandørens egne kategorier.
// Rækkefølge:
//   1. valgt     — admin har valgt på kortet i Saml ens varer
//   2. lært      — en tidligere valgt regel: leverandørens kategori → vores (supplier_category_map, migration 075)
//   3. nøgleord  — vores kategoriers nøgleord matcher navnet (Sortiment → Kategorier)
//   4. varetype  — en varetype matcher navnet og peger på en kategori (Sortiment → Varetyper)
//   5. ingen     — admin skal vælge (kortet viser "Vælg kategori")
// Hvert admin-valg gemmes som regel for leverandørkategorien (learnCategory), så næste import rammer bedre.

export type CategoryChoice = { category: string; subcategory: string | null }
export type CategorySource = 'valgt' | 'lært' | 'nøgleord' | 'varetype'
export type CategorySuggestion = (CategoryChoice & { source: CategorySource; detail?: string }) | null

export type SuggestMember = { supplier_id: string; raw_data: Record<string, unknown> | null }
type ProductTypeRule = { keywords: string[] | null; our_category: string | null; our_subcategory: string | null }

export type CategoryContext = {
  tree:   DBCategory[]
  types:  ProductTypeRule[]
  maps:   Map<string, CategoryChoice>    // `${supplier_id}|${leverandørkategori}` → vores
}

// Leverandørens kategori-sti fra staging-rådata, fx ["Ankring", "Kæder"] → "Ankring > Kæder"
export function supplierCategoryKey(raw: Record<string, unknown> | null | undefined): string | null {
  const c = raw?.categories
  const parts = Array.isArray(c) ? c.map(x => String(x ?? '').trim()).filter(Boolean)
    : typeof c === 'string' && c.trim() ? [c.trim()] : []
  return parts.length ? parts.join(' > ') : null
}

// Er (kategori, underkategori) en del af vores træ? Returnerer den rensede udgave eller null.
export function validChoice(tree: DBCategory[], category: string | null | undefined, sub?: string | null): CategoryChoice | null {
  const cat = tree.find(c => c.name === category)
  if (!cat) return null
  const subOk = sub && cat.subcategories?.some(s => s.name === sub) ? sub : null
  return { category: cat.name, subcategory: subOk }
}

// Ren funktion: bedste kategori-forslag for en vare/gruppe.
export function suggestCategory(
  name: string, members: SuggestMember[], ctx: CategoryContext, chosen?: Partial<CategoryChoice> | null,
): CategorySuggestion {
  const picked = chosen?.category ? validChoice(ctx.tree, chosen.category, chosen.subcategory) : null
  if (picked) return { ...picked, source: 'valgt' }

  for (const m of members) {
    const key = supplierCategoryKey(m.raw_data)
    const hit = key ? ctx.maps.get(`${m.supplier_id}|${key}`) : undefined
    const ok = hit ? validChoice(ctx.tree, hit.category, hit.subcategory) : null
    if (ok) return { ...ok, source: 'lært', detail: key! }
  }

  const kw = assignFromDB(name, ctx.tree)
  if (kw.category) return { category: kw.category, subcategory: kw.subcategory, source: 'nøgleord' }

  const lower = name.toLowerCase()
  for (const t of ctx.types) {
    if (!t.our_category || !(t.keywords ?? []).some(k => k && lower.includes(k.toLowerCase()))) continue
    const ok = validChoice(ctx.tree, t.our_category, t.our_subcategory)
    if (ok) return { ...ok, source: 'varetype' }
  }
  return null
}

export function toCategoriesArray(s: CategoryChoice | null): string[] {
  return s ? [s.category, ...(s.subcategory ? [s.subcategory] : [])] : []
}

export async function loadCategoryContext(supabase: SupabaseClient): Promise<CategoryContext> {
  const [tree, typesRes, mapRes] = await Promise.all([
    loadCategories(supabase),
    supabase.from('product_types').select('keywords, our_category, our_subcategory'),
    supabase.from('supplier_category_map').select('supplier_id, supplier_category, category, subcategory').limit(10000),
  ])
  const maps = new Map<string, CategoryChoice>()
  // Tabellen findes først efter migration 075 — uden den er der bare ingen lærte regler
  for (const r of (mapRes.error ? [] : mapRes.data ?? []) as { supplier_id: string; supplier_category: string; category: string; subcategory: string | null }[])
    maps.set(`${r.supplier_id}|${r.supplier_category}`, { category: r.category, subcategory: r.subcategory })
  return { tree, types: (typesRes.data ?? []) as ProductTypeRule[], maps }
}

// Gem admins valg som regel for hver leverandørkategori i gruppen — næste import/matching bruger den.
export async function learnCategory(
  supabase: SupabaseClient, members: SuggestMember[], choice: CategoryChoice, by: string | null,
): Promise<number> {
  const rows = new Map<string, { supplier_id: string; supplier_category: string }>()
  for (const m of members) {
    const key = supplierCategoryKey(m.raw_data)
    if (key) rows.set(`${m.supplier_id}|${key}`, { supplier_id: m.supplier_id, supplier_category: key })
  }
  if (!rows.size) return 0
  const now = new Date().toISOString()
  const { error } = await supabase.from('supplier_category_map').upsert(
    [...rows.values()].map(r => ({ ...r, category: choice.category, subcategory: choice.subcategory, updated_by: by, updated_at: now })),
    { onConflict: 'supplier_id,supplier_category' },
  )
  if (error) { console.error('learnCategory:', error.message); return 0 }
  return rows.size
}
