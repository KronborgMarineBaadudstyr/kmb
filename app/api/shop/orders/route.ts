import { randomBytes } from 'crypto'
import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { isShippingMethod, shippingCost } from '@/lib/shop/shipping'
import { startPayment, confirmationPath, isPaymentMethod, onlinePaymentAvailable, type PaymentMethod } from '@/lib/shop/payment'
import { getShopUser } from '@/lib/shop/auth'
import { payAtPickupEligible } from '@/lib/shop/customers'
import { sendOrderConfirmation } from '@/lib/shop/order-email'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { priceCart } from '@/lib/shop/cart-pricing'
import { routeCheckout } from '@/lib/shop/routing'
import { commissionFor } from '@/lib/shop/store-routing'

export const dynamic = 'force-dynamic'

type InItem = { id: string; qty: number; price: number }
type Customer = { name: string; email: string; phone: string; address: string; postcode: string; city: string }

type Line = {
  cart_id: string; product_id: string; variant_id: string | null
  sku: string; name: string; image: string | null
  qty: number; price: number; line_total: number
  offer?: { before: number; campaign: string; normal: number }   // solgt til tilbudspris (lib/shop/offers.ts)
  deal?: { id: string; name: string; kind: 'qty' | 'kit'; unit_before: number }   // sæt-/mængderabat (lib/shop/deals.ts)
}

const str  = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// POST /api/shop/orders
// Body: { items: [{id, qty, price}], customer: {...}, shipping_method, note?, marketing?, accept_terms }
// 409 hvis priser er ændret eller varer ikke længere kan købes — klienten opdaterer kurven.
export async function POST(request: Request) {
  let body: Record<string, unknown>
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Ugyldig forespørgsel' }, { status: 400 })
  }

  const c = (body.customer ?? {}) as Record<string, unknown>
  const customer: Customer = {
    name: str(c.name), email: str(c.email).toLowerCase(), phone: str(c.phone, 30),
    address: str(c.address), postcode: str(c.postcode, 10), city: str(c.city, 80),
  }
  const method = body.shipping_method
  const note   = str(body.note, 1000) || null

  if (!isShippingMethod(method))
    return NextResponse.json({ error: 'Vælg en leveringsmetode' }, { status: 400 })
  const payment = body.payment_method
  if (!isPaymentMethod(payment))
    return NextResponse.json({ error: 'Vælg en betalingsmetode' }, { status: 400 })
  if (payment === 'online' && !(await onlinePaymentAvailable(!!(await getCurrentAdmin()))))
    return NextResponse.json({ error: 'Online betaling er ikke åbnet endnu' }, { status: 400 })

  const sessionUser = await getShopUser()
  if (payment === 'pickup') {
    if (!sessionUser)
      return NextResponse.json({ error: 'Log ind for at betale ved afhentning' }, { status: 401 })
    if (method !== 'pickup')
      return NextResponse.json({ error: 'Betal ved afhentning kræver, at du henter varerne i butikken' }, { status: 400 })
    if (!(await payAtPickupEligible(sessionUser.id)))
      return NextResponse.json({ error: 'Betal ved afhentning er ikke muligt for din konto — kontakt butikken' }, { status: 403 })
  }
  if (!body.accept_terms)
    return NextResponse.json({ error: 'Du skal acceptere handelsbetingelserne' }, { status: 400 })
  if (!customer.name || !customer.phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email))
    return NextResponse.json({ error: 'Udfyld navn, gyldig e-mail og telefon' }, { status: 400 })
  // Postnummeret er påkrævet — det vælger butikken (lib/shop/routing.ts)
  if (!/^\d{4}$/.test(customer.postcode))
    return NextResponse.json({ error: 'Udfyld dit postnummer (4 cifre)' }, { status: 400 })
  if (method === 'delivery' && (!customer.address || !customer.city))
    return NextResponse.json({ error: 'Udfyld leveringsadresse og by' }, { status: 400 })

  const rawItems = Array.isArray(body.items) ? body.items as InItem[] : []
  const items = rawItems
    .map(i => ({ id: str(i?.id, 80), qty: Math.floor(Number(i?.qty)), price: Number(i?.price) }))
    .filter(i => i.id && Number.isFinite(i.qty) && i.qty >= 1 && i.qty <= 99)
  if (items.length === 0 || items.length > 100)
    return NextResponse.json({ error: 'Kurven er tom' }, { status: 400 })

  // Priser beregnes på serveren: normalpris → tilbud → sæt/mængderabat (lib/shop/cart-pricing.ts)
  const supabase = createServiceClient()
  const pricing = await priceCart(items)
  if (!pricing.ok) {
    return pricing.error === 'db'
      ? NextResponse.json({ error: 'Butikken kan ikke tage imod ordrer lige nu. Prøv igen om lidt.' }, { status: 503 })
      : NextResponse.json({ error: pricing.error }, { status: 400 })
  }
  const unavailable = pricing.unavailable
  // Kurven gemmer stykprisen før sæt-/mængderabat — den sammenlignes; rabatten lægges på her
  const changed = items.filter(i => pricing.base[i.id] != null && Math.abs(pricing.base[i.id] - i.price) > 0.005)
    .map(i => ({ id: i.id, price: pricing.base[i.id] }))
  const lines: Line[] = pricing.lines.map(l => { const { item_id, ...rest } = l; void item_id; return rest })

  if (unavailable.length || changed.length) {
    return NextResponse.json({
      error: unavailable.length
        ? 'Nogle varer kan ikke længere købes og er fjernet fra kurven.'
        : 'Nogle priser er ændret siden du lagde varerne i kurven. Tjek beløbet og prøv igen.',
      unavailable, changed,
    }, { status: 409 })
  }

  const subtotal = Math.round(lines.reduce((s, l) => s + l.line_total, 0) * 100) / 100
  const shipping = shippingCost(subtotal, method)
  const total    = Math.round((subtotal + shipping) * 100) / 100

  // Hvilken butik får ordren? Regnes ud her — kassens forslag er kun et ønske (pickup_store_id)
  const fulfillment = method === 'pickup' ? 'pickup' as const : 'ship' as const
  const routed = await routeCheckout({
    postcode: customer.postcode, items, fulfillment, shopUserId: sessionUser?.id,
    pickupStoreId: typeof body.pickup_store_id === 'string' ? body.pickup_store_id : null,
    lockedStoreId: pricing.lockedStoreId,
  })
  const decision = routed.decision
  const store = decision ? routed.stores.find(s => s.id === decision.store_id) ?? null : null
  if (pricing.lockedStoreId && store?.id !== pricing.lockedStoreId)
    return NextResponse.json({ error: 'Butikkens restsalgspriser gælder kun ved køb fra butikken. Gå tilbage til butikkens side og prøv igen.' }, { status: 409 })
  const commission = store ? commissionFor(store, fulfillment, subtotal) : null
  const storeFields = store && decision ? {
    store_id:          store.id,
    fulfillment,
    commission_pct:    commission!.pct,
    commission_fixed:  commission!.fixed,
    commission_amount: commission!.amount,
    routing: {
      reason: decision.reason, postcode: decision.postcode, located: routed.postcodeKnown,
      requested_store_id: typeof body.pickup_store_id === 'string' ? body.pickup_store_id : null,
      candidates: decision.candidates, at: new Date().toISOString(),
    },
  } : {}

  // Indlogget kunde ejer ordren; ellers opret/find kunden på e-mail.
  // Marketing-samtykke kan kun gives her, aldrig trækkes tilbage.
  const user = sessionUser
    ? { id: sessionUser.id }
    : (await supabase
        .from('shop_users')
        .upsert({ email: customer.email, updated_at: new Date().toISOString() }, { onConflict: 'email' })
        .select('id')
        .single()).data
  if (user && body.marketing) {
    await supabase.from('shop_users')
      .update({ marketing_opt_in: true, marketing_opt_in_at: new Date().toISOString() })
      .eq('id', user.id).eq('marketing_opt_in', false)
  }

  const accessToken = randomBytes(24).toString('hex')
  const insertOrder = (extra: Record<string, unknown>) => supabase
    .from('orders')
    .insert({
      ...extra,
      source:          'webshop',
      status:          'pending',
      payment_status:  'unpaid',
      payment_method:  payment,
      payment_provider: payment === 'pickup' ? 'pay_at_pickup' : null,
      shop_user_id:    user?.id ?? null,
      email:           customer.email,
      customer_info:   customer,
      line_items:      lines,
      shipping_method: method,
      shipping_total:  shipping,
      subtotal,
      order_total:     total,
      customer_note:   note,
      access_token:    accessToken,
    })
    .select('id, order_number, access_token')
    .single()
  let { data: order, error } = await insertOrder(storeFields)
  // Før migration 091 findes butikskolonnerne ikke — ordren oprettes som før (hovedlageret)
  if (error && Object.keys(storeFields).length && (error.code === '42703' || error.code === 'PGRST204'))
    ({ data: order, error } = await insertOrder({}))

  if (error || !order) {
    return NextResponse.json({ error: 'Ordren kunne ikke oprettes. Prøv igen.' }, { status: 500 })
  }

  // Kundens første lokale butik (afhentning, eller en butik der sender) bliver kundens primære butik.
  // Kunden er stadig kendt i alle butikker.
  if (store && user?.id && (fulfillment === 'pickup' || !store.is_main)) {
    await supabase.from('shop_users').update({ primary_store_id: store.id }).eq('id', user.id).is('primary_store_id', null)
  }

  // Reservér fra eget lager. Fejler det, er ordren stadig gyldig — admin kan reservere via status.
  const { error: stockErr } = await supabase.rpc('order_stock_apply', { p_order: order.id, p_action: 'reserve', p_actor: 'webshop' })
  if (stockErr) console.error(`[ordre ${order.order_number}] lagerreservation fejlede: ${stockErr.message}`)

  // Betal ved afhentning: bekræftelse nu. Online: først når betalingen er reserveret (syncPayment)
  if (payment === 'pickup') {
    await sendOrderConfirmation(order.id)
    return NextResponse.json({ ok: true, order_number: order.order_number, redirect: confirmationPath(order) })
  }
  try {
    const { redirectUrl } = await startPayment(
      { ...order, order_total: total, email: customer.email },
      { userAgent: request.headers.get('user-agent') ?? '', ip: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null },
    )
    return NextResponse.json({ ok: true, order_number: order.order_number, redirect: redirectUrl })
  } catch (e) {
    console.error(`[ordre ${order.order_number}] betaling kunne ikke startes:`, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'Betalingen kunne ikke startes. Prøv igen om lidt — din ordre er gemt.', order_number: order.order_number }, { status: 502 })
  }
}
