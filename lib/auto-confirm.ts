import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeForMatching, matchingNumbers, numbersCompatible } from '@/lib/matching-normalize'
import { loadCategoryContext, suggestCategory, type CategoryChoice, type CategoryContext } from '@/lib/category-suggest'

// Automatisk bekræftelse i pipelinen ("Kør pipeline" i Saml ens varer).
// Kun forslag, hvor hverken varerne eller placeringen kræver et menneske:
//   • Samme EAN (samme vare) eller Varianter erklæret af leverandøren (parent_sku)
//   • kategorien kommer fra en LÆRT regel (eller er valgt på kortet) — ikke et gæt ud fra nøgleord/varetype
//   • reglen har automatisk bekræftelse slået til (Leverandørkategorier, supplier_category_map.auto_confirm)
//   • en vejl. pris og et navn; ved EAN må tallene i navnene ikke modsige hinanden (10mm vs 12mm)
// Enkelt-leverandør-grupper bekræftes som hidtil (de vises ikke i Saml ens varer; uden kategori bliver de kladder).
// Lignende navn og varianter fundet ud fra navnene bekræftes aldrig automatisk.

export type AutoMember = { supplier_id: string; normalized_name: string | null; raw_data: Record<string, unknown> | null }
export type AutoGroup = {
  id: string; match_method: string; create_as?: string | null
  suggested_name: string | null; category?: string | null; subcategory?: string | null
  members: AutoMember[]
}
export type AutoDecision =
  | { confirm: true; category: CategoryChoice | null }
  | { confirm: false; reason: string | null }   // reason vises på kortet ("Ikke auto-bekræftet: …")

const short = (s: string) => s.length > 40 ? s.slice(0, 38) + '…' : s
const hasPrice = (m: AutoMember) => { const p = m.raw_data?.recommended_sales_price; return typeof p === 'number' && p > 0 }

export function decideAutoConfirm(g: AutoGroup, ctx: CategoryContext): AutoDecision {
  if (g.match_method === 'single') return { confirm: true, category: null }
  if (g.match_method !== 'ean' && g.match_method !== 'parent_sku') return { confirm: false, reason: null }

  if (g.match_method === 'ean') {
    if (g.members.length < 2) return { confirm: false, reason: 'Kun ét leverandørprodukt — ingen sammenligning mulig' }
    if (g.create_as === 'variants') return { confirm: false, reason: 'Markeret som varianter — egenskaberne skal tjekkes' }
    const names = g.members.map(m => m.normalized_name ?? '').filter(Boolean)
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      if (!numbersCompatible(matchingNumbers(normalizeForMatching(names[i])), matchingNumbers(normalizeForMatching(names[j]))))
        return { confirm: false, reason: `Samme EAN, men tallene i navnene passer ikke — "${short(names[i])}" vs "${short(names[j])}"` }
    }
  }

  const name = (g.suggested_name || g.members[0]?.normalized_name || '').trim()
  if (!name) return { confirm: false, reason: 'Intet produktnavn' }
  if (!g.members.some(hasPrice)) return { confirm: false, reason: 'Ingen vejl. pris hos leverandøren' }

  const s = suggestCategory(name, g.members, ctx, g.category ? { category: g.category, subcategory: g.subcategory ?? null } : null)
  if (!s || (s.source !== 'valgt' && s.source !== 'lært'))
    return { confirm: false, reason: 'Ingen lært placering — vælg kategori på kortet (huskes til næste gang)' }
  if (s.source === 'lært' && s.rule && ctx.noAuto.has(s.rule))
    return { confirm: false, reason: `Automatisk bekræftelse er slået fra for leverandørkategorien "${s.detail}"` }
  return { confirm: true, category: { category: s.category, subcategory: s.subcategory } }
}

// Gennemgår alle ventende grupper og bekræfter dem, der opfylder reglerne. Returnerer antal pr. udfald.
export async function runAutoConfirm(supabase: SupabaseClient): Promise<{ ean: number; parent_sku: number; single: number; needs_review: number; checked: number }> {
  const ctx = await loadCategoryContext(supabase)
  const out = { ean: 0, parent_sku: 0, single: 0, needs_review: 0, checked: 0 }
  const PAGE = 200
  const confirmByCat = new Map<string, string[]>()   // JSON(kategori) → gruppe-id'er
  const notes = new Map<string, string[]>()          // begrundelse → gruppe-id'er
  let cols = 'id, match_method, create_as, suggested_name, category, subcategory'
  let lastId = ''
  for (;;) {
    let q = supabase.from('staging_match_groups')
      .select(`${cols}, supplier_product_staging(supplier_id, normalized_name, raw_data)`)
      .eq('status', 'pending_review').in('match_method', ['ean', 'parent_sku', 'single'])
      .order('id').limit(PAGE)
    if (lastId) q = q.gt('id', lastId)
    let { data, error } = await q
    if (error && cols !== 'id, match_method, suggested_name') {
      // Før migration 064/075 findes create_as/category ikke
      cols = 'id, match_method, suggested_name'
      continue
    }
    if (error) throw new Error(error.message)
    data = data ?? []
    for (const row of data as unknown as (AutoGroup & { supplier_product_staging: AutoMember[] })[]) {
      out.checked++
      const d = decideAutoConfirm({ ...row, members: row.supplier_product_staging ?? [] }, ctx)
      if (d.confirm) {
        const key = JSON.stringify(d.category)
        confirmByCat.set(key, [...(confirmByCat.get(key) ?? []), row.id])
        out[row.match_method as 'ean' | 'parent_sku' | 'single']++
      } else if (d.reason) {
        notes.set(d.reason, [...(notes.get(d.reason) ?? []), row.id])
        out.needs_review++
      }
    }
    if (data.length < PAGE) break
    lastId = (data[data.length - 1] as unknown as { id: string }).id
  }

  const withCategory = cols.includes('category')
  for (const [key, ids] of confirmByCat) {
    const cat = JSON.parse(key) as CategoryChoice | null
    for (let i = 0; i < ids.length; i += PAGE) {
      const patch: Record<string, unknown> = { status: 'confirmed', notes: null, updated_at: new Date().toISOString() }
      if (cat && withCategory) { patch.category = cat.category; patch.subcategory = cat.subcategory }
      const { error } = await supabase.from('staging_match_groups').update(patch).in('id', ids.slice(i, i + PAGE))
      if (error) throw new Error(error.message)
    }
  }
  for (const [reason, ids] of notes)
    for (let i = 0; i < ids.length; i += PAGE)
      await supabase.from('staging_match_groups').update({ notes: reason }).in('id', ids.slice(i, i + PAGE))
  return out
}
