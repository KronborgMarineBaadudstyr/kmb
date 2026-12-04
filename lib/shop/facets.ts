import { createServiceClient } from '@/lib/supabase/server'
import { splitOutlet } from '@/lib/shop/variant-pricing'
import { canonicalValue, compareAttrValues, toAttrOrder, type AttrValue, type VariantAttributeDef } from '@/lib/variant-attributes'
import { BOATS, type BoatSlug } from '@/lib/shop/boat-types'

// Filterpanelet på kategorisiderne (venstre side).
//
// Hvilke filtre en kategori har, styres i Sortiment → Søgefiltre (category_attribute_filters):
//   • egenskaber (Farve, Størrelse, Diameter …) fra varianternes og produktets attributter — kun dem admin har valgt
//   • de faste filtre Brand / Pris / På lager — reserverede navne @brand / @price / @stock; slået til, medmindre
//     admin har slået dem fra
// Underkategorier ("Sikkerhed > Redningsveste") har egne filtre; uden egne rækker arves kategoriens.
//
// Alt beregnes i appen ud fra hele kategoriens varer: antal pr. værdi (med de andre valgte filtre), og hvilke varer
// der passer. En vare passer på egenskaberne, hvis ÉN af dens varianter har alle de valgte værdier (rød + L skal
// findes som samme variant). Værdier oversættes til den definerede stavemåde (navy → Marineblå).

import { BUILTIN, isBuiltin, type FilterDef } from '@/lib/shop/filter-defs'
export { BUILTIN, BUILTIN_LABEL, isBuiltin, resolveFilterDefs, type FilterConfigRow, type FilterDef } from '@/lib/shop/filter-defs'
import type { FilterConfigRow } from '@/lib/shop/filter-defs'

export type FacetProduct = {
  id: string; name: string; brand: string | null; price: number | null; inStock: boolean
  variants: Record<string, string>[]   // egenskaber pr. variant (inkl. produktets egne); ingen varianter → én med produktets
}
export type Selection = { brands: string[]; min: number | null; max: number | null; inStock: boolean; attrs: Record<string, string[]> }
export type Facet =
  | { kind: 'attr'; key: string; label: string; values: { value: string; count: number; selected: boolean }[] }
  | { kind: 'brand'; key: string; label: string; values: { value: string; count: number; selected: boolean }[] }
  | { kind: 'price'; key: string; label: string; min: number; max: number }
  | { kind: 'stock'; key: string; label: string; count: number }

const norm = (s: string) => s.trim().toLowerCase()

function variantMatches(v: Record<string, string>, attrs: Record<string, string[]>, except?: string) {
  for (const [name, values] of Object.entries(attrs)) {
    if (name === except || values.length === 0) continue
    const got = v[name]
    if (got === undefined || !values.includes(got)) return false
  }
  return true
}

function matches(p: FacetProduct, s: Selection, except?: string): boolean {
  if (except !== BUILTIN.brand && s.brands.length && !(p.brand && s.brands.includes(p.brand))) return false
  if (except !== BUILTIN.price && (s.min != null || s.max != null)) {
    if (p.price == null) return false
    if (s.min != null && p.price < s.min) return false
    if (s.max != null && p.price > s.max) return false
  }
  if (except !== BUILTIN.stock && s.inStock && !p.inStock) return false
  return p.variants.some(v => variantMatches(v, s.attrs, except))
}

export function computeFacets(products: FacetProduct[], defs: FilterDef[], s: Selection, order: ReturnType<typeof toAttrOrder> = []) {
  const facets: Facet[] = []
  for (const d of defs) {
    if (d.key === BUILTIN.brand) {
      const counts = new Map<string, number>()
      for (const p of products) if (p.brand && matches(p, s, d.key)) counts.set(p.brand, (counts.get(p.brand) ?? 0) + 1)
      for (const b of s.brands) if (!counts.has(b)) counts.set(b, 0)
      if (counts.size < 2 && s.brands.length === 0) continue   // ét brand er intet valg
      facets.push({ kind: 'brand', key: d.key, label: d.label, values: [...counts.entries()]
        .sort((a, b) => a[0].localeCompare(b[0], 'da')).map(([value, count]) => ({ value, count, selected: s.brands.includes(value) })) })
    } else if (d.key === BUILTIN.price) {
      const prices = products.filter(p => p.price != null && matches(p, s, d.key)).map(p => p.price!)
      if (prices.length === 0) continue
      facets.push({ kind: 'price', key: d.key, label: d.label, min: Math.floor(Math.min(...prices)), max: Math.ceil(Math.max(...prices)) })
    } else if (d.key === BUILTIN.stock) {
      const count = products.filter(p => p.inStock && matches(p, s, d.key)).length
      if (count === 0 && !s.inStock) continue
      facets.push({ kind: 'stock', key: d.key, label: d.label, count })
    } else {
      const counts = new Map<string, number>()
      for (const p of products) {
        if (!matches(p, s, d.key)) continue
        const seen = new Set<string>()
        for (const v of p.variants) {
          const val = v[d.key]
          if (val !== undefined && !seen.has(val) && variantMatches(v, s.attrs, d.key)) { seen.add(val); counts.set(val, (counts.get(val) ?? 0) + 1) }
        }
      }
      const selected = s.attrs[d.key] ?? []
      for (const v of selected) if (!counts.has(v)) counts.set(v, 0)
      if (counts.size === 0) continue
      facets.push({ kind: 'attr', key: d.key, label: d.label, values: [...counts.entries()]
        .sort((a, b) => compareAttrValues(d.key, a[0], b[0], order)).map(([value, count]) => ({ value, count, selected: selected.includes(value) })) })
    }
  }
  return { facets, matching: products.filter(p => matches(p, s)) }
}

export function sortProducts(list: FacetProduct[], sort: string): FacetProduct[] {
  const byName = (a: FacetProduct, b: FacetProduct) => a.name.localeCompare(b.name, 'da', { numeric: true })
  const byPrice = (a: FacetProduct, b: FacetProduct) =>
    a.price == null ? (b.price == null ? 0 : 1) : b.price == null ? -1 : a.price - b.price
  const out = [...list]
  if (sort === 'name_desc') out.sort((a, b) => byName(b, a))
  else if (sort === 'price_asc') out.sort((a, b) => byPrice(a, b) || byName(a, b))
  else if (sort === 'price_desc') out.sort((a, b) => (a.price == null ? 1 : b.price == null ? -1 : b.price - a.price) || byName(a, b))
  else out.sort(byName)
  return out
}

// Valgte filtre ud fra URL'en: brand (flere), min_price, max_price, in_stock=1, f_<egenskab> (flere)
export type SearchParams = Record<string, string | string[] | undefined>
const all = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []).filter(Boolean)
export function parseSelection(sp: SearchParams, defs: FilterDef[]): Selection {
  const num = (v: unknown) => { const n = typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : null }
  const attrs: Record<string, string[]> = {}
  for (const d of defs) if (!isBuiltin(d.key)) { const v = all(sp[`f_${d.key}`]); if (v.length) attrs[d.key] = v }
  const has = (k: string) => defs.some(d => d.key === k)   // faste filtre admin har slået fra, ignoreres
  const price = has(BUILTIN.price)
  return {
    brands: has(BUILTIN.brand) ? all(sp.brand) : [], min: price ? num(sp.min_price) : null, max: price ? num(sp.max_price) : null,
    inStock: has(BUILTIN.stock) && sp.in_stock === '1', attrs,
  }
}

// ── Data ──────────────────────────────────────────────────────────────────────

type Pair = { name?: unknown; value?: unknown }
function attrMap(list: unknown, wanted: Map<string, string>, defs: VariantAttributeDef[]): Record<string, string> {
  const out: Record<string, string> = {}
  if (!Array.isArray(list)) return out
  for (const a of list as Pair[]) {
    if (typeof a?.name !== 'string' || a.value == null || String(a.value).trim() === '') continue
    const name = wanted.get(norm(a.name))
    if (name) out[name] = canonicalValue(name, String(a.value).trim(), defs)
  }
  return out
}

export async function loadFilterConfig(): Promise<FilterConfigRow[]> {
  const { data, error } = await createServiceClient().from('category_attribute_filters')
    .select('category, attribute_name, filter_label, use_for_search, position')
  return error ? [] : (data ?? []) as FilterConfigRow[]
}

// Hele kategoriens varer (samme regler som shoppens produktliste) med pris, lager og egenskaber
// filter: grupper af stavemåder — varen skal have mindst én fra hver gruppe (kategori og evt. underkategori)
export async function loadFacetProducts(filter: string[][], boat: BoatSlug | null, defs: FilterDef[]): Promise<{ products: FacetProduct[]; order: ReturnType<typeof toAttrOrder> }> {
  const supabase = createServiceClient()
  const attrNames = defs.filter(d => !isBuiltin(d.key)).map(d => d.key)
  const wanted = new Map(attrNames.map(n => [norm(n), n]))

  const rows: { id: string; name: string; brand: string | null; sales_price: number | null; own_stock_quantity: number | null; attributes: unknown }[] = []
  for (let from = 0; from < 50_000; from += 1000) {
    let q = supabase.from('products')
      .select(attrNames.length ? 'id, name, brand, sales_price, own_stock_quantity, attributes' : 'id, name, brand, sales_price, own_stock_quantity')
      .not('status', 'in', '(archived,rejected)').is('variant_of_product_id', null)
      .order('id').range(from, from + 999)
    for (const g of filter) q = q.overlaps('categories', g)
    if (boat) q = q.or(`boat_type.is.null,boat_type.neq.{${BOATS[boat].other}}`)
    const { data, error } = await q
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as unknown as typeof rows))
    if (!data || data.length < 1000) break
  }

  const [{ data: defRows }, variantLists] = await Promise.all([
    attrNames.length ? supabase.from('variant_attributes').select('name, unit, values') : Promise.resolve({ data: [] }),
    Promise.all(Array.from({ length: Math.ceil(rows.length / 150) }, (_, i) =>
      supabase.from('product_variants').select('id, product_id, sales_price' + (attrNames.length ? ', attributes' : ''))
        .eq('status', 'active').in('product_id', rows.slice(i * 150, i * 150 + 150).map(r => r.id))
        .then(r => (r.data ?? []) as unknown as { id: string; product_id: string; sales_price: number | null; attributes?: unknown }[]))),
  ])
  const attrDefs = ((defRows ?? []) as { name: string; unit: string | null; values: AttrValue[] }[])
    .map(d => ({ ...d, values: Array.isArray(d.values) ? d.values : [] })) as unknown as VariantAttributeDef[]

  const byProduct = new Map<string, { id: string; sales_price: number | null; attributes?: unknown }[]>()
  for (const v of variantLists.flat()) { const l = byProduct.get(v.product_id) ?? []; l.push(v); byProduct.set(v.product_id, l) }

  const products = rows.map(r => {
    const vs = byProduct.get(r.id) ?? []
    const own = attrNames.length ? attrMap(r.attributes, wanted, attrDefs) : {}
    const split = vs.length ? splitOutlet(vs, r.sales_price) : null
    return {
      id: r.id, name: r.name ?? '', brand: r.brand?.trim() || null,
      price: split ? split.reference : r.sales_price,
      inStock: (r.own_stock_quantity ?? 0) > 0,   // samme regel som "Kun på lager" i /api/products
      variants: vs.length ? vs.map(v => ({ ...own, ...attrMap(v.attributes, wanted, attrDefs) })) : [own],
    }
  })
  return { products, order: toAttrOrder(attrDefs) }
}
