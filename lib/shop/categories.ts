import { cache } from 'react'
import { createServiceClient } from '@/lib/supabase/server'

export type CategoryCount = { name: string; product_count: number }

// Alle brugte kategorier (ikke arkiverede/afviste produkter) med antal produkter, flest først.
// Bruger product_category_counts() (migration 063); findes den ikke endnu, tælles side for side.
// cache(): kaldes den flere gange under samme sidevisning, hentes der kun én gang.
export const getCategoryCounts = cache(async (): Promise<CategoryCount[]> => {
  const supabase = createServiceClient()
  const { data, error } = await supabase.rpc('product_category_counts')
  if (!error && data) return data as CategoryCount[]

  const counts = new Map<string, number>()
  for (let from = 0; from < 100_000; from += 1000) {
    const { data: rows } = await supabase.from('products').select('categories')
      .not('status', 'in', '(archived,rejected)').not('categories', 'is', null)
      .order('id').range(from, from + 999)
    for (const r of rows ?? []) for (const c of (r.categories as string[] | null) ?? []) {
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1)
    }
    if (!rows || rows.length < 1000) break
  }
  return [...counts.entries()]
    .map(([name, product_count]) => ({ name, product_count }))
    .sort((a, b) => b.product_count - a.product_count || a.name.localeCompare(b.name, 'da'))
})

export function slugify(s: string) {
  return s.toLowerCase()
    .replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Shoppens kategoritræ: de aktive kategorier fra Sortiment → Kategorier (categories) i deres rækkefølge,
// med underkategorier (categories.subcategories). Antal = produkter med navnet i products.categories
// (en underkategori med samme navn under to kategorier tælles samlet på fliserne — selve siden er præcis).
export type ShopSubcategory = { name: string; slug: string; count: number; spellings: string[] }
export type ShopCategory = {
  name: string; slug: string; description: string | null; image_url: string | null
  boat_types: string[]; count: number; subcategories: ShopSubcategory[]
  spellings: string[]   // navnet som det står på produkterne — også med andre store/små bogstaver ("Komfort Ombord")
}

export const getCategoryTree = cache(async (): Promise<ShopCategory[]> => {
  const [{ data }, counts] = await Promise.all([
    createServiceClient().from('categories')
      .select('name, description, image_url, boat_types, sort_order, active, subcategories').order('sort_order'),
    getCategoryCounts(),
  ])
  // Store/små bogstaver tæller ikke: gamle produkter har fx "Komfort Ombord", træet "Komfort ombord"
  const byLower = new Map<string, { names: string[]; count: number }>()
  for (const c of counts) {
    const k = c.name.toLowerCase(), e = byLower.get(k) ?? { names: [], count: 0 }
    e.names.push(c.name); e.count += c.product_count; byLower.set(k, e)
  }
  const spell = (name: string) => byLower.get(name.toLowerCase())?.names ?? [name]
  const n = { get: (name: string) => byLower.get(name.toLowerCase())?.count }
  return (data ?? []).filter(r => r.active !== false).map(r => {
    const subs = (Array.isArray(r.subcategories) ? r.subcategories : []) as { name?: unknown }[]
    return {
      name: r.name as string, slug: slugify(r.name as string),
      description: (r.description as string | null) ?? null, image_url: (r.image_url as string | null) ?? null,
      boat_types: (r.boat_types as string[] | null) ?? [], count: n.get(r.name as string) ?? 0, spellings: spell(r.name as string),
      subcategories: subs
        .map(s => typeof s?.name === 'string' ? s.name.trim() : '').filter(Boolean)
        .map(name => ({ name, slug: slugify(name), count: n.get(name) ?? 0, spellings: spell(name) })),
    }
  })
})

// Kategoriknapper med fold-ud (_category-grid.tsx): kun underkategorier med varer. query = fx "?baad=sejlbaad"
export type GridSub = { name: string; href: string; count: number }
export type GridCategory = { name: string; href: string; subs: GridSub[] }
export function gridCategories(cats: Pick<ShopCategory, 'name' | 'slug' | 'subcategories'>[], query = ''): GridCategory[] {
  return cats.map(c => ({
    name: c.name,
    href: `/kategorier/${c.slug}${query}`,
    subs: c.subcategories.filter(s => s.count > 0).map(s => ({ name: s.name, href: `/kategorier/${c.slug}/${s.slug}${query}`, count: s.count })),
  }))
}

// Kategori (og evt. underkategori) ud fra URL'ens slugs
export function findInTree(tree: ShopCategory[], slug: string, subSlug?: string) {
  const category = tree.find(c => c.slug === slug) ?? null
  const sub = category && subSlug ? category.subcategories.find(s => s.slug === subSlug) ?? null : null
  return { category, sub }
}

// Underkategori med dette slug under en hvilken som helst kategori (gamle links /kategorier/<underkategori>)
export function findSubAnywhere(tree: ShopCategory[], slug: string) {
  for (const c of tree) { const s = c.subcategories.find(x => x.slug === slug); if (s) return { category: c, sub: s } }
  return null
}
