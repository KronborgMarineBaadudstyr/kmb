import { NextResponse } from 'next/server'
import { getShopUser } from '@/lib/shop/auth'
import { priceCart } from '@/lib/shop/cart-pricing'
import { LOCATION_COOKIE, isPostcode, postcodePoints, routeCheckout } from '@/lib/shop/routing'
import { currentStore, hoursLine } from '@/lib/shop/store-context'

export const dynamic = 'force-dynamic'

// Offentlig (under /api/shop): kassens leveringsvalg ud fra postnummer og kurv.
// Body: { postcode, items: [{ id, qty }] }
// Svar: { ship: { store, reason } | null, pickup: [{ id, name, distance_km, address, hours, covers }], postcode_known }
// Selve afgørelsen regnes ud igen, når ordren oprettes (POST /api/shop/orders) — klientens valg er kun et ønske.
export async function POST(request: Request) {
  let body: { postcode?: unknown; items?: unknown }
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Ugyldig JSON' }, { status: 400 }) }
  const postcode = isPostcode(body.postcode) ? body.postcode : null
  const raw = Array.isArray(body.items) ? body.items as { id?: unknown; qty?: unknown }[] : []
  const items = raw
    .map(i => ({ id: typeof i?.id === 'string' ? i.id.slice(0, 80) : '', qty: Math.floor(Number(i?.qty)) }))
    .filter(i => i.id && Number.isFinite(i.qty) && i.qty >= 1 && i.qty <= 99)
    .slice(0, 100)

  const [user, pricing] = await Promise.all([getShopUser(), items.length ? priceCart(items) : Promise.resolve(null)])
  const r = await routeCheckout({
    postcode, items, fulfillment: 'ship', shopUserId: user?.id,
    lockedStoreId: pricing?.ok ? pricing.lockedStoreId : null,
  })
  const city = postcode ? (await postcodePoints([postcode])).get(postcode)?.name ?? null : null
  const byId = new Map(r.stores.map(s => [s.id, s]))
  // I en butiks udgave af shoppen (fx roskilde.lovesailing.dk) står den butik først som standard ved Hent
  const here = await currentStore()
  const pickupOrder = here && !r.pickup.some(o => o.primary) && r.pickup.some(o => o.store_id === here.id)
    ? [...r.pickup.filter(o => o.store_id === here.id), ...r.pickup.filter(o => o.store_id !== here.id)]
    : r.pickup
  const shipStore = r.ship ? byId.get(r.ship.store_id) : null
  const res = NextResponse.json({
    postcode_known: r.postcodeKnown,
    city,
    locked: pricing?.ok ? !!pricing.lockedStoreId : false,
    ship: shipStore ? { store: { id: shipStore.id, name: shipStore.name }, reason: r.ship!.reason } : null,
    pickup: pickupOrder.map(o => {
      const s = byId.get(o.store_id)!
      return {
        id: s.id, name: s.name, distance_km: o.distance_km, covers: o.covers, primary: o.primary,
        address: [s.address, [s.postal_code, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null,
        hours: hoursLine(s.opening_hours) || null,
      }
    }),
  })
  // Postnummeret huskes til næste besøg i kassen
  if (postcode) res.cookies.set(LOCATION_COOKIE, postcode, { sameSite: 'lax', path: '/', maxAge: 180 * 86400, secure: true })
  return res
}
