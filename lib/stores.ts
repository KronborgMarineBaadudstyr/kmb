import { createServiceClient } from '@/lib/supabase/server'

// Fysiske butikker (migration 090). Præcis én er hovedlager (is_main) — LoveSailing.dk's eget lager.
// Lager pr. butik ligger i store_stock; products/product_variants.own_stock_* er totaler over alle
// butikker (holdes af triggere). Skriv lager pr. butik med adjustStoreStock().

export type Store = {
  id: string
  name: string
  slug: string
  is_main: boolean
  active: boolean
  address: string | null
  postal_code: string | null
  city: string | null
  lat: number | null
  lng: number | null
  radius_km: number
  phone: string | null
  email: string | null
  opening_hours: Record<string, string>
  pickup_enabled: boolean
  ships_enabled: boolean
  company_name: string | null
  cvr: string | null
  commission_pct_ship: number
  commission_pct_pickup: number
  commission_fixed_per_order: number
  commission_fixed_monthly: number
  sort_order: number
  logo_url?: string | null      // migration 094
}

export type StockField = 'own_stock_quantity' | 'own_stock_reserved'

/** Alle butikker, hovedlageret først. Tom liste hvis migration 090 ikke er kørt. */
export async function getStores(opts: { activeOnly?: boolean } = {}): Promise<Store[]> {
  let q = createServiceClient().from('stores').select('*')
    .order('is_main', { ascending: false }).order('sort_order').order('name')
  if (opts.activeOnly) q = q.eq('active', true)
  const { data, error } = await q
  if (error) return []
  return (data ?? []) as Store[]
}

export async function getMainStoreId(): Promise<string | null> {
  const { data, error } = await createServiceClient().from('stores').select('id').eq('is_main', true).maybeSingle()
  if (error) return null
  return (data?.id as string | undefined) ?? null
}

/**
 * Læg delta på en butiks beholdning eller reservation (aldrig under 0) og log det.
 * storeId null → hovedlageret. Returnerer den nye værdi i butikken.
 * Uden migration 090 skrives i produktets/variantens totaler som før.
 */
export async function adjustStoreStock(a: {
  storeId: string | null
  productId: string
  variantId: string | null
  field?: StockField
  delta: number
  reason: string
  note?: string | null
  actor?: string | null
}): Promise<{ value: number } | { error: string }> {
  const supabase = createServiceClient()
  const field = a.field ?? 'own_stock_quantity'
  const storeId = a.storeId ?? await getMainStoreId()

  if (storeId) {
    const { data, error } = await supabase.rpc('store_stock_adjust', {
      p_store: storeId, p_product: a.productId, p_variant: a.variantId, p_field: field,
      p_delta: Math.trunc(a.delta), p_reason: a.reason, p_note: a.note ?? null, p_actor: a.actor ?? null,
    })
    if (!error) return { value: Number(data) || 0 }
    if (error.code !== 'PGRST202' && error.code !== '42883') return { error: error.message }
  }

  // Fallback: før migration 090
  const table = a.variantId ? 'product_variants' : 'products'
  const id = a.variantId ?? a.productId
  const { data: row } = await supabase.from(table).select(field).eq('id', id).maybeSingle()
  if (!row) return { error: 'Varen findes ikke længere' }
  const value = Math.max(0, (Number((row as Record<string, unknown>)[field]) || 0) + Math.trunc(a.delta))
  const { error } = await supabase.from(table).update({ [field]: value }).eq('id', id)
  if (error) return { error: error.message }
  await supabase.from('stock_adjustments').insert({
    product_id: a.productId, variant_id: a.variantId, field, delta: Math.trunc(a.delta),
    reason: a.reason, note: a.note ?? null, created_by: a.actor ?? null,
  })
  return { value }
}

/** Lager pr. butik for nogle produkter: { productId|variantId → { storeId → { quantity, reserved } } } */
export async function stockByStore(productIds: string[]): Promise<Map<string, Map<string, { quantity: number; reserved: number }>>> {
  const out = new Map<string, Map<string, { quantity: number; reserved: number }>>()
  if (!productIds.length) return out
  const { data, error } = await createServiceClient().from('store_stock')
    .select('store_id, product_id, variant_id, quantity, reserved').in('product_id', productIds)
  if (error) return out
  for (const r of (data ?? []) as { store_id: string; product_id: string; variant_id: string | null; quantity: number; reserved: number }[]) {
    const key = r.variant_id ?? r.product_id
    const m = out.get(key) ?? new Map()
    m.set(r.store_id, { quantity: r.quantity, reserved: r.reserved })
    out.set(key, m)
  }
  return out
}

/** "Kronborg Marine Bådudstyr by LoveSailing.dk" — overskrift på kvittering og ordremails. */
export function storeByline(store: Pick<Store, 'name'> | null | undefined): string {
  return store ? `${store.name} by LoveSailing.dk` : 'LoveSailing.dk'
}

/** Butikken, der ejer en ordre (null før migration 091 eller uden butik). */
export async function storeForOrder(orderId: string): Promise<Store | null> {
  const supabase = createServiceClient()
  const { data, error } = await supabase.from('orders').select('store_id').eq('id', orderId).maybeSingle()
  if (error || !data?.store_id) return null
  const { data: s } = await supabase.from('stores').select('*').eq('id', data.store_id).maybeSingle()
  return (s as Store | null) ?? null
}

/** "Kongevejen 1, 3000 Helsingør" */
export function storeAddress(s: Pick<Store, 'address' | 'postal_code' | 'city'>): string | null {
  return [s.address, [s.postal_code, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null
}
