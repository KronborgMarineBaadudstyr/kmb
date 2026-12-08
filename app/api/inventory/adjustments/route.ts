import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { adjustStoreStock } from '@/lib/stores'

export const dynamic = 'force-dynamic'

// GET /api/inventory/adjustments?product_id=&limit=50
export async function GET(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const url       = new URL(request.url)
  const productId = url.searchParams.get('product_id') || ''
  const limit     = Math.min(200, parseInt(url.searchParams.get('limit') || '50', 10))

  const supabase = createServiceClient()

  // Med butiksnavn (migration 083); uden migrationen findes relationen ikke
  const run = (sel: string) => {
    let q = supabase.from('stock_adjustments').select(sel).order('created_at', { ascending: false }).limit(limit)
    if (productId) q = q.eq('product_id', productId)
    return q
  }
  let { data, error } = await run('*, products(name, internal_sku), stores(name)')
  if (error) ({ data, error } = await run('*, products(name, internal_sku)'))
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ data: data ?? [] })
}

// POST /api/inventory/adjustments
// Body: { product_id, variant_id?, store_id?, field, delta, reason, note }
// store_id udeladt → hovedlageret. Lageret ligger pr. butik (store_stock, migration 083).
export async function POST(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const admin = await getCurrentAdmin()
  const body = await request.json() as {
    product_id: string
    variant_id?: string | null
    store_id?: string | null
    field?: string
    delta: number
    reason: string
    note?: string | null
  }

  const { product_id, variant_id, store_id, field = 'own_stock_quantity', delta, reason, note } = body

  if (!product_id || typeof delta !== 'number' || delta === 0 || !reason) {
    return NextResponse.json({ error: 'product_id, delta (≠0) og reason er påkrævet' }, { status: 400 })
  }
  if (field !== 'own_stock_quantity' && field !== 'own_stock_reserved') {
    return NextResponse.json({ error: 'Ugyldigt felt' }, { status: 400 })
  }

  const res = await adjustStoreStock({
    storeId: store_id || null, productId: product_id, variantId: variant_id ?? null,
    field, delta, reason, note: note ?? null, actor: admin?.email ?? 'admin',
  })
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: 500 })

  // Totalen (alle butikker) — det inventory-siden viser
  const supabase = createServiceClient()
  const table = variant_id ? 'product_variants' : 'products'
  const { data: row } = await supabase.from(table).select(field).eq('id', variant_id ?? product_id).maybeSingle()
  const total = Number((row as Record<string, unknown> | null)?.[field]) || 0
  return NextResponse.json({ store_value: res.value, new_value: total })
}
