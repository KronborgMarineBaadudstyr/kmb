// Hvilken butik får ordren? Rene funktioner (ingen database) — bruges af kassen (forslag til kunden)
// og af POST /api/shop/orders (afgørelsen, regnet ud igen på serveren).
//
// Regler (besluttet med butikken 2026-12-11):
//   Send til mig: nærmeste aktive butik, der sender, har kunden inden for sin radius og har HELE kurven på
//                 ledigt lager. Kundens primære butik vinder blandt dem. Ingen butik → hovedlageret.
//                 En ordre deles aldrig i flere forsendelser.
//   Hent i butik: kunden vælger butikken (forvalgt: primær butik, ellers nærmeste). Ordren går altid dertil,
//                 også selvom butikken mangler noget — det bestilles hjem til butikken.
//   Butikspris:   indeholder kurven en butiks egen restsalgspris, går ordren altid til den butik.

export type Point = { lat: number; lng: number }

export type RoutingStore = {
  id: string
  name: string
  is_main: boolean
  active: boolean
  pickup_enabled: boolean
  ships_enabled: boolean
  radius_km: number
  point: Point | null            // butikkens koordinater, ellers postnummerets midtpunkt
}

export type Fulfillment = 'ship' | 'pickup'

/** Ledigt lager (beholdning − reserveret) pr. butik og vare ("produkt|variant"). */
export type FreeStock = Map<string, Map<string, number>>
export type CartNeed = { key: string; qty: number }[]

export type Candidate = { store_id: string; name: string; distance_km: number | null; covers: boolean; in_radius: boolean }

export type RoutingDecision = {
  store_id: string
  fulfillment: Fulfillment
  reason: string
  postcode: string | null
  candidates: Candidate[]
}

export type PickupOption = { store_id: string; name: string; distance_km: number | null; covers: boolean; primary: boolean }

const R = 6371
const rad = (d: number) => d * Math.PI / 180

/** Afstand i fugleflugt (haversine), km med én decimal. */
const fmtKm = (km: number | null) => km == null ? "?" : String(km).replace(".", ",")

export function distanceKm(a: Point, b: Point): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))) * 10) / 10
}

/** Har butikken hele kurven på ledigt lager? */
export function coversCart(stock: FreeStock, storeId: string, need: CartNeed): boolean {
  if (!need.length) return false
  const s = stock.get(storeId)
  return need.every(n => (s?.get(n.key) ?? 0) >= n.qty)
}

function describe(stores: RoutingStore[], customer: Point | null, stock: FreeStock, need: CartNeed): Candidate[] {
  return stores.filter(s => s.active).map(s => {
    const d = customer && s.point ? distanceKm(customer, s.point) : null
    return {
      store_id: s.id, name: s.name, distance_km: d,
      covers: coversCart(stock, s.id, need),
      in_radius: d != null && d <= s.radius_km,
    }
  }).sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity))
}

const mainOf = (stores: RoutingStore[]) => stores.find(s => s.is_main) ?? null

/** Send til mig. Returnerer null, hvis der ingen butikker er (før migration 090). */
export function routeShip(a: {
  stores: RoutingStore[]
  customer: Point | null
  postcode: string | null
  need: CartNeed
  stock: FreeStock
  primaryStoreId?: string | null
  lockedStoreId?: string | null
}): RoutingDecision | null {
  const main = mainOf(a.stores)
  if (!main) return null
  const candidates = describe(a.stores, a.customer, a.stock, a.need)
  const base = { fulfillment: 'ship' as const, postcode: a.postcode, candidates }

  const locked = a.lockedStoreId ? a.stores.find(s => s.id === a.lockedStoreId && s.active) : null
  if (locked) return { ...base, store_id: locked.id, reason: `Kurven har ${locked.name}s egne restsalgspriser` }

  const eligible = candidates.filter(c => {
    const s = a.stores.find(x => x.id === c.store_id)!
    return !s.is_main && s.ships_enabled && c.in_radius && c.covers
  })
  if (!a.customer) return { ...base, store_id: main.id, reason: 'Postnummeret kendes ikke — hovedlageret' }
  const primary = eligible.find(c => c.store_id === a.primaryStoreId)
  if (primary) return { ...base, store_id: primary.store_id, reason: `Kundens primære butik har hele kurven (${fmtKm(primary.distance_km)} km)` }
  if (eligible.length) {
    const c = eligible[0]
    return { ...base, store_id: c.store_id, reason: `Nærmeste butik med hele kurven på lager (${fmtKm(c.distance_km)} km)` }
  }
  const near = candidates.filter(c => c.in_radius && c.store_id !== main.id).length
  return {
    ...base, store_id: main.id,
    reason: near ? 'Ingen butik i området har hele kurven på lager — hovedlageret' : 'Ingen butik dækker kundens område — hovedlageret',
  }
}

/** Butikker kunden kan hente i, i den rækkefølge de vises. Første = forvalgt. */
export function pickupOptions(a: {
  stores: RoutingStore[]
  customer: Point | null
  need: CartNeed
  stock: FreeStock
  primaryStoreId?: string | null
  lockedStoreId?: string | null
}): PickupOption[] {
  const list = describe(a.stores.filter(s => s.pickup_enabled && (!a.lockedStoreId || s.id === a.lockedStoreId)),
    a.customer, a.stock, a.need)
  const isMain = (id: string) => a.stores.find(s => s.id === id)?.is_main ?? false
  // Uden placering: hovedlageret først. Med placering: primær butik, så nærmeste.
  const score = (c: Candidate) =>
    c.store_id === a.primaryStoreId ? -2
    : !a.customer && isMain(c.store_id) ? -1
    : c.distance_km ?? Number.MAX_SAFE_INTEGER
  return list.sort((x, y) => score(x) - score(y)).map(c => ({
    store_id: c.store_id, name: c.name, distance_km: c.distance_km, covers: c.covers,
    primary: c.store_id === a.primaryStoreId,
  }))
}

/** Hent i butik: kundens valgte butik, hvis den kan vælges; ellers den forvalgte. */
export function routePickup(a: Parameters<typeof pickupOptions>[0] & { postcode: string | null; chosenStoreId?: string | null }): RoutingDecision | null {
  const options = pickupOptions(a)
  if (!options.length) return null
  const chosen = options.find(o => o.store_id === a.chosenStoreId)
  const pick = chosen ?? options[0]
  return {
    store_id: pick.store_id, fulfillment: 'pickup', postcode: a.postcode,
    candidates: describe(a.stores, a.customer, a.stock, a.need),
    reason: a.lockedStoreId ? `Kurven har ${pick.name}s egne restsalgspriser`
      : chosen ? 'Kunden valgte butikken'
      : pick.primary ? 'Kundens primære butik' : 'Nærmeste butik med afhentning',
  }
}

/** LoveSailings andel af ordren, fastfryst ved oprettelse. Procent af varer ekskl. moms (fragt tæller ikke). */
export function commissionFor(store: {
  commission_pct_ship: number; commission_pct_pickup: number; commission_fixed_per_order: number
}, fulfillment: Fulfillment, subtotalInclVat: number): { pct: number; fixed: number; amount: number } {
  const pct = Number(fulfillment === 'pickup' ? store.commission_pct_pickup : store.commission_pct_ship) || 0
  const fixed = Number(store.commission_fixed_per_order) || 0
  const amount = Math.round(((subtotalInclVat / 1.25) * pct / 100 + fixed) * 100) / 100
  return { pct, fixed, amount }
}
