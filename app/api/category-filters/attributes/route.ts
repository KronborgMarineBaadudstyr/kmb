import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'

export const dynamic = 'force-dynamic'

// GET ?c=Sikkerhed&c=Redningsveste — hvilke egenskaber kategoriens varer har (varianternes + produktets egne),
// med antal varer og eksempler på værdier. Bruges i Sortiment → Søgefiltre til at vælge filtre.
export async function GET(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const cats = new URL(request.url).searchParams.getAll('c').filter(Boolean)
  if (cats.length === 0) return NextResponse.json({ attributes: [], products: 0 })
  const supabase = createServiceClient()

  const products: { id: string; attributes: unknown }[] = []
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await supabase.from('products').select('id, attributes')
      .not('status', 'in', '(archived,rejected)').is('variant_of_product_id', null)
      .contains('categories', cats).order('id').range(from, from + 999)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    products.push(...((data ?? []) as typeof products))
    if (!data || data.length < 1000) break
  }
  const variants = (await Promise.all(Array.from({ length: Math.ceil(products.length / 150) }, (_, i) =>
    supabase.from('product_variants').select('product_id, attributes').eq('status', 'active')
      .in('product_id', products.slice(i * 150, i * 150 + 150).map(p => p.id))
      .then(r => (r.data ?? []) as { product_id: string; attributes: unknown }[])))).flat()

  const stats = new Map<string, { products: Set<string>; values: Map<string, number> }>()
  const add = (pid: string, list: unknown) => {
    if (!Array.isArray(list)) return
    for (const a of list as { name?: unknown; value?: unknown }[]) {
      if (typeof a?.name !== 'string' || !a.name.trim() || a.value == null || String(a.value).trim() === '') continue
      const key = [...stats.keys()].find(k => k.toLowerCase() === a.name!.toString().trim().toLowerCase()) ?? a.name.trim()
      const s = stats.get(key) ?? { products: new Set(), values: new Map() }
      s.products.add(pid)
      const v = String(a.value).trim()
      s.values.set(v, (s.values.get(v) ?? 0) + 1)
      stats.set(key, s)
    }
  }
  for (const p of products) add(p.id, p.attributes)
  for (const v of variants) add(v.product_id, v.attributes)

  const attributes = [...stats.entries()]
    .map(([name, s]) => ({
      name, products: s.products.size, distinct: s.values.size,
      values: [...s.values.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v]) => v),
    }))
    .sort((a, b) => b.products - a.products || a.name.localeCompare(b.name, 'da'))
  return NextResponse.json({ attributes, products: products.length })
}
