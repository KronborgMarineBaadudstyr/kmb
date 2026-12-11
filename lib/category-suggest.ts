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
// rule = `${supplier_id}|${leverandørkategori}` for en lært regel (bruges til auto_confirm-tjek)
export type CategorySuggestion = (CategoryChoice & { source: CategorySource; detail?: string; rule?: string }) | null

export type SuggestMember = { supplier_id: string; raw_data: Record<string, unknown> | null }
type ProductTypeRule = { keywords: string[] | null; our_category: string | null; our_subcategory: string | null }

export type CategoryContext = {
  tree:   DBCategory[]
  types:  ProductTypeRule[]
  maps:   Map<string, CategoryChoice>    // `${supplier_id}|${leverandørkategori}` → vores
  noAuto: Set<string>                    // regler, hvor automatisk bekræftelse er slået fra (migration 076)
}

// Leverandørens kategori(er) fra staging-rådata:
//   categories ["Ankring", "Kæder"] → ["Ankring > Kæder"]  (Engholm, Columbus, Kap-Horn, HF Industri)
//   Palby sender kun katalognumre: catalog_node_ids "12,44" → ["Katalog 12", "Katalog 44"] — hvert nummer
//   oversættes for sig til vores kategori (Leverandørkategorier). Scanmarine sender ingen kategori.
// Samme regel i SQL: supplier_category_keys() (migration 077) — ret begge steder.
export function supplierCategoryKeys(raw: Record<string, unknown> | null | undefined): string[] {
  const c = raw?.categories
  const parts = Array.isArray(c) ? c.map(x => String(x ?? '').trim()).filter(Boolean)
    : typeof c === 'string' && c.trim() ? [c.trim()] : []
  if (parts.length) return [parts.join(' > ')]
  const nodes = raw?.catalog_node_ids
  if (typeof nodes !== 'string') return []
  return [...new Set(nodes.split(/[\s,;|]+/).filter(Boolean))].map(n => `Katalog ${n}`)
}
// Første kategori (til visning)
export function supplierCategoryKey(raw: Record<string, unknown> | null | undefined): string | null {
  return supplierCategoryKeys(raw)[0] ?? null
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

  // Flere katalognumre (Palby) kan hver have en regel — en regel med underkategori er den mest præcise
  let best: CategorySuggestion = null
  for (const m of members) for (const key of supplierCategoryKeys(m.raw_data)) {
    const hit = ctx.maps.get(`${m.supplier_id}|${key}`)
    const ok = hit ? validChoice(ctx.tree, hit.category, hit.subcategory) : null
    if (ok && (!best || (!best.subcategory && ok.subcategory))) best = { ...ok, source: 'lært', detail: key, rule: `${m.supplier_id}|${key}` }
  }
  if (best) return best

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
    loadCategoryRules(supabase),
  ])
  const maps = new Map<string, CategoryChoice>()
  const noAuto = new Set<string>()
  for (const r of mapRes) {
    const k = `${r.supplier_id}|${r.supplier_category}`
    maps.set(k, { category: r.category, subcategory: r.subcategory })
    if (r.auto_confirm === false) noAuto.add(k)
  }
  return { tree, types: (typesRes.data ?? []) as ProductTypeRule[], maps, noAuto }
}

export type CategoryRule = { supplier_id: string; supplier_category: string; category: string; subcategory: string | null; auto_confirm: boolean; updated_at?: string | null; updated_by?: string | null }

// Alle lærte regler. Tabellen findes først efter migration 075 (ingen regler), auto_confirm efter 076 (= til).
export async function loadCategoryRules(supabase: SupabaseClient): Promise<CategoryRule[]> {
  const out: CategoryRule[] = []
  let cols = 'supplier_id, supplier_category, category, subcategory, auto_confirm, updated_at, updated_by'
  for (let from = 0; ; from += 1000) {
    let res = await supabase.from('supplier_category_map').select(cols).order('supplier_category').range(from, from + 999)
    if (res.error && cols.includes('auto_confirm')) {
      cols = 'supplier_id, supplier_category, category, subcategory, updated_at, updated_by'
      res = await supabase.from('supplier_category_map').select(cols).order('supplier_category').range(from, from + 999)
    }
    if (res.error) return out
    const rows = (res.data ?? []) as unknown as CategoryRule[]
    for (const r of rows) out.push({ ...r, auto_confirm: r.auto_confirm !== false })
    if (rows.length < 1000) return out
  }
}

// Gem admins valg som regel for hver leverandørkategori i gruppen — næste import/matching bruger den.
export async function learnCategory(
  supabase: SupabaseClient, members: SuggestMember[], choice: CategoryChoice, by: string | null,
): Promise<number> {
  const rows = new Map<string, { supplier_id: string; supplier_category: string }>()
  for (const m of members) {
    // Har varen flere katalognumre (Palby), ved vi ikke hvilket valget gælder — de oversættes på Leverandørkategorier
    const keys = supplierCategoryKeys(m.raw_data)
    if (keys.length === 1) rows.set(`${m.supplier_id}|${keys[0]}`, { supplier_id: m.supplier_id, supplier_category: keys[0] })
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
