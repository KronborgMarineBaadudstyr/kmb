import type { SupabaseClient } from '@supabase/supabase-js'
import { assignFromDB, loadCategories, type DBCategory } from '@/lib/db-categories'
import { loadCategoryRules, type CategoryChoice, type CategoryRule } from '@/lib/category-suggest'

// Oprydning af oprettede produkter (/admin/oprydning, migration 078).
// 1. Fremmede kategorinavne: navne på produkter, der ikke er i vores kategoritræ — typisk leverandørernes egne
//    kategorier, som importen tidligere lagde på produkterne. Flyttes til vores kategori eller fjernes.
// 2. Mangler: produkter uden kategori fra vores træ, billede, beskrivelse, brand eller pris.

export type ForeignCategory = {
  name: string; product_count: number; examples: string[]
  suggestion: (CategoryChoice & { source: 'stavemåde' | 'regel' | 'nøgleord' }) | null
}
export const ISSUES = ['no_category', 'no_image', 'no_description', 'no_brand', 'no_price'] as const
export type Issue = typeof ISSUES[number]

// Ren funktion: forslag til et fremmed kategorinavn — en lært regel for en leverandørkategori med samme navn
// (hele stien eller sidste led), ellers vores kategoriers nøgleord.
// Først: samme navn som vores kategori/underkategori med andre store/små bogstaver ("Komfort Ombord" → "Komfort ombord").
export function suggestForForeign(name: string, tree: DBCategory[], rules: CategoryRule[]): ForeignCategory['suggestion'] {
  const low = name.toLowerCase()
  const same = tree.find(c => c.name.toLowerCase() === low)
  if (same) return { category: same.name, subcategory: null, source: 'stavemåde' }
  for (const c of tree) {
    const sub = (c.subcategories ?? []).find(x => x.name.toLowerCase() === low)
    if (sub) return { category: c.name, subcategory: sub.name, source: 'stavemåde' }
  }
  const hits = rules.filter(r => {
    const p = r.supplier_category.toLowerCase()
    return p === low || p.endsWith(' > ' + low)
  })
  if (hits.length) {
    const tally = new Map<string, { c: CategoryChoice; n: number }>()
    for (const h of hits) {
      const k = `${h.category}|${h.subcategory ?? ''}`
      const t = tally.get(k) ?? { c: { category: h.category, subcategory: h.subcategory }, n: 0 }
      t.n++; tally.set(k, t)
    }
    const best = [...tally.values()].sort((a, b) => b.n - a.n)[0].c
    if (tree.some(c => c.name === best.category)) return { ...best, source: 'regel' }
  }
  const kw = assignFromDB(name, tree)
  return kw.category ? { category: kw.category, subcategory: kw.subcategory, source: 'nøgleord' } : null
}

export async function loadCleanupOverview(supabase: SupabaseClient) {
  const [tree, rules] = await Promise.all([loadCategories(supabase), loadCategoryRules(supabase)])
  const foreign: ForeignCategory[] = []
  let missing = false
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await supabase.rpc('foreign_category_overview').range(from, from + 999)
    if (error) { missing = true; break }
    for (const r of (data ?? []) as { name: string; product_count: number; examples: string[] | null }[])
      foreign.push({ name: r.name, product_count: r.product_count, examples: r.examples ?? [], suggestion: suggestForForeign(r.name, tree, rules) })
    if ((data ?? []).length < 1000) break
  }
  const counts: Partial<Record<Issue, number>> = {}
  if (!missing) await Promise.all(ISSUES.map(async i => {
    const { count } = await supabase.rpc('product_issues', {}, { count: 'exact', head: true }).eq(i, true)
    counts[i] = count ?? 0
  }))
  return {
    migration_missing: missing,
    tree: tree.map(c => ({ name: c.name, subcategories: (c.subcategories ?? []).map(s => s.name) })),
    foreign, counts,
  }
}
