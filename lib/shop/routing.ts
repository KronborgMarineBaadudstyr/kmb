import { createServiceClient } from '@/lib/supabase/server'
import { getStores, type Store } from '@/lib/stores'
import { parseCartId } from '@/lib/shop/cart-pricing'
import {
  routeShip, routePickup, pickupOptions,
  type CartNeed, type FreeStock, type Fulfillment, type Point, type RoutingDecision, type RoutingStore, type PickupOption,
} from '@/lib/shop/store-routing'

// Databasesiden af routingen (reglerne står i lib/shop/store-routing.ts).
// Kundens placering = postnummerets midtpunkt (postal_codes, migration 094). Butikker uden koordinater
// bruger deres eget postnummers midtpunkt.

export const LOCATION_COOKIE = 'ls_loc'
export const isPostcode = (v: unknown): v is string => typeof v === 'string' && /^\d{4}$/.test(v)

export async function postcodePoints(codes: string[]): Promise<Map<string, Point & { name: string }>> {
  const out = new Map<string, Point & { name: string }>()
  const list = [...new Set(codes.filter(isPostcode))]
  if (!list.length) return out
  const { data, error } = await createServiceClient().from('postal_codes').select('code, name, lat, lng').in('code', list)
  if (error) return out
  for (const r of (data ?? []) as { code: string; name: string; lat: number; lng: number }[]) out.set(r.code, { lat: r.lat, lng: r.lng, name: r.name })
  return out
}

export type CheckoutStores = { stores: Store[]; routing: RoutingStore[]; customer: Point | null }

/** Aktive butikker med placering + kundens placering ud fra postnummeret. */
export async function loadRoutingStores(postcode: string | null): Promise<CheckoutStores> {
  const stores = await getStores({ activeOnly: true })
  if (!stores.length) return { stores, routing: [], customer: null }
  const points = await postcodePoints([...(postcode ? [postcode] : []), ...stores.map(s => s.postal_code ?? '')])
  const routing: RoutingStore[] = stores.map(s => {
    const pc = s.postal_code ? points.get(s.postal_code) : undefined
    return {
      id: s.id, name: s.name, is_main: s.is_main, active: s.active,
      pickup_enabled: s.pickup_enabled, ships_enabled: s.ships_enabled, radius_km: Number(s.radius_km) || 0,
      point: s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : pc ? { lat: pc.lat, lng: pc.lng } : null,
    }
  })
  const c = postcode ? points.get(postcode) : undefined
  return { stores, routing, customer: c ? { lat: c.lat, lng: c.lng } : null }
}

/** Kurvens behov pr. vare ("produkt|variant"). */
export function cartNeed(items: { id: string; qty: number }[]): CartNeed {
  const m = new Map<string, number>()
  for (const i of items) {
    const p = parseCartId(i.id)
    if (!p) continue
    const key = `${p.productId}|${p.variantId ?? ''}`
    m.set(key, (m.get(key) ?? 0) + Math.max(0, Math.floor(i.qty)))
  }
  return [...m].map(([key, qty]) => ({ key, qty }))
}

/** Ledigt lager pr. butik for kurvens varer. */
export async function freeStockFor(need: CartNeed): Promise<FreeStock> {
  const out: FreeStock = new Map()
  const pids = [...new Set(need.map(n => n.key.split('|')[0]))]
  if (!pids.length) return out
  const { data, error } = await createServiceClient().from('store_stock')
    .select('store_id, product_id, variant_id, quantity, reserved').in('product_id', pids)
  if (error) return out
  for (const r of (data ?? []) as { store_id: string; product_id: string; variant_id: string | null; quantity: number; reserved: number }[]) {
    const m = out.get(r.store_id) ?? new Map<string, number>()
    m.set(`${r.product_id}|${r.variant_id ?? ''}`, Math.max(0, (r.quantity ?? 0) - (r.reserved ?? 0)))
    out.set(r.store_id, m)
  }
  return out
}

export async function primaryStoreOf(shopUserId: string | null | undefined): Promise<string | null> {
  if (!shopUserId) return null
  const { data, error } = await createServiceClient().from('shop_users').select('primary_store_id').eq('id', shopUserId).maybeSingle()
  if (error) return null
  return (data?.primary_store_id as string | null) ?? null
}

export type CheckoutRouting = {
  stores: Store[]
  postcodeKnown: boolean
  ship: RoutingDecision | null
  pickup: PickupOption[]
  decision: RoutingDecision | null       // for den valgte leveringsform
}

/** Alt kassen og ordren skal bruge: Send-butik, Hent-muligheder og afgørelsen for den valgte form. */
export async function routeCheckout(a: {
  postcode: string | null
  items: { id: string; qty: number }[]
  fulfillment: Fulfillment
  pickupStoreId?: string | null
  shopUserId?: string | null
  lockedStoreId?: string | null
}): Promise<CheckoutRouting> {
  const postcode = isPostcode(a.postcode) ? a.postcode : null
  const [{ stores, routing, customer }, primaryStoreId] = await Promise.all([
    loadRoutingStores(postcode), primaryStoreOf(a.shopUserId),
  ])
  if (!routing.length) return { stores, postcodeKnown: false, ship: null, pickup: [], decision: null }
  const need = cartNeed(a.items)
  const stock = await freeStockFor(need)
  const args = { stores: routing, customer, need, stock, primaryStoreId, lockedStoreId: a.lockedStoreId ?? null }
  const ship = routeShip({ ...args, postcode })
  const pickup = pickupOptions(args)
  const decision = a.fulfillment === 'pickup'
    ? routePickup({ ...args, postcode, chosenStoreId: a.pickupStoreId ?? null })
    : ship
  return { stores, postcodeKnown: !!customer, ship, pickup, decision }
}
