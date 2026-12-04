import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { createServiceClient } from '@/lib/supabase/server'
import { GET as getProducts } from '@/app/api/products/route'

export const dynamic = 'force-dynamic'

// GET /api/stock-requests/search?q= — varer til "Bestil til lager" (samme søgning som Produkter: navn, varenr., EAN,
// leverandørens varenr. …) med varianter og eget lager.
export async function GET(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const q = new URL(request.url).searchParams.get('q')?.trim() ?? ''
  if (q.length < 2) return NextResponse.json({ data: [] })
  const res = await getProducts(new Request(`http://internal/api/products?${new URLSearchParams({ search: q, per_page: '12' })}`))
  if (!res.ok) return NextResponse.json({ error: 'Søgningen fejlede' }, { status: 500 })
  type P = { id: string; name: string; internal_sku: string | null; own_stock_quantity: number | null; status: string }
  const products = (((await res.json()).data ?? []) as P[]).filter(p => !['archived', 'rejected'].includes(p.status))
  const { data: vars } = products.length
    ? await createServiceClient().from('product_variants').select('id, product_id, internal_variant_sku, attributes, own_stock_quantity')
        .in('product_id', products.map(p => p.id)).eq('status', 'active')
    : { data: [] }
  const byProduct = new Map<string, { id: string; label: string; sku: string; stock: number }[]>()
  for (const v of (vars ?? []) as { id: string; product_id: string; internal_variant_sku: string; attributes: unknown; own_stock_quantity: number }[]) {
    const label = Array.isArray(v.attributes) ? (v.attributes as { name?: string; value?: unknown }[])
      .map(a => `${a?.name ?? ''}: ${a?.value ?? ''}`).join(', ') : v.internal_variant_sku
    byProduct.set(v.product_id, [...(byProduct.get(v.product_id) ?? []), { id: v.id, label: label || v.internal_variant_sku, sku: v.internal_variant_sku, stock: v.own_stock_quantity ?? 0 }])
  }
  return NextResponse.json({ data: products.map(p => ({
    id: p.id, name: p.name, sku: p.internal_sku ?? '', stock: p.own_stock_quantity ?? 0, variants: byProduct.get(p.id) ?? [],
  })) })
}
