import { createServiceClient } from '@/lib/supabase/server'
import { siteUrl } from '@/lib/shop/email'
import { siteGateActive } from '@/lib/site-gate-server'
import { resolveSwedbankConfig, createPaymentOrder, getPaymentOrder, capturePayment, cancelPayment, abortPaymentOrder, reversePayment, toOrderItems, toMinor, SwedbankError, type ItemSource } from '@/lib/shop/swedbankpay'
import { fromMaskedPan, rememberCard } from '@/lib/payment-refs'
import { paymentReturnPath, type PaymentOrder } from '@/lib/shop/payment-methods'

// Delene, som også bruges i browseren (checkout-formularen), ligger i payment-methods.ts
export { PAYMENT_METHODS, isPaymentMethod, confirmationPath, paymentReturnPath, type PaymentMethod, type PaymentOrder } from '@/lib/shop/payment-methods'

// Betalingsleddet i checkout — Swedbank Pay (kort, MobilePay m.fl. i samme betalingsvindue).
//
// orders.payment_status:  unpaid → authorized (beløbet reserveret) → paid (trukket ved levering/afhentning)
//                         failed / cancelled (reservation frigivet) — pickup-ordrer: unpaid → paid i butikken
// orders.payment_provider = 'swedbankpay', orders.payment_reference = Swedbank paymentOrder-id
//
// Testmiljø (Indstillinger → Betaling = test): online betaling vises KUN for indloggede admins,
// så rigtige kunder aldrig kan "betale" med testkort.

// Er online betaling åben? Produktion: for alle. Test: kun for admins (forAdmin) — eller for alle besøgende, når
// "Åbn testbetaling for Swedbanks accepttest" er slået til. Det virker kun på et domæne med kodeord (fx Vercel-adressen,
// eller lovesailing.dk før lancering), så rigtige kunder aldrig kan "betale" med testkort.
export async function onlinePaymentAvailable(forAdmin = false): Promise<boolean> {
  const { config } = await resolveSwedbankConfig()
  if (!config) return false
  return config.env === 'prod' || forAdmin || (!!config.openTest && await siteGateActive())
}

async function logPayment(orderId: string, type: string, data: Record<string, unknown> = {}) {
  // payment_events (migration 070) — mangler tabellen, logges kun i serverloggen
  const { error } = await createServiceClient().from('payment_events').insert({ order_id: orderId, type, data })
  if (error) console.log(`[betaling ${orderId}] ${type}`, JSON.stringify(data))
}

export class AlreadyPaidError extends Error {}

type OrderLine = { product_id?: string | null; variant_id?: string | null; sku?: string; name?: string; qty?: number; price?: number; line_total?: number; refunded_qty?: number }

// Ordrens varer + fragt som kilde til Swedbanks varelinjer
function itemSources(lines: OrderLine[], shippingKr: number): ItemSource[] {
  const src: ItemSource[] = lines.map(l => ({
    reference: l.sku ?? '', name: l.name ?? '', qty: Number(l.qty) || 0,
    unitPriceKr: Number(l.price) || 0, amountKr: Number(l.line_total) || 0,
  }))
  if (shippingKr > 0) src.push({ reference: 'FRAGT', name: 'Fragt', qty: 1, unitPriceKr: shippingKr, amountKr: shippingKr, type: 'SHIPPING_FEE' })
  return src
}
const asLines = (v: unknown) => (Array.isArray(v) ? v : []) as OrderLine[]

// Opret betaling hos Swedbank Pay og returnér betalingssiden.
// Har ordren allerede en betaling (kunden prøver igen), lukkes den gamle først (Abort) — er den betalt i mellemtiden,
// registreres det, og der oprettes ingen ny (AlreadyPaidError).
export async function startPayment(order: PaymentOrder, ctx: { userAgent: string; ip?: string | null }): Promise<{ redirectUrl: string }> {
  const { config } = await resolveSwedbankConfig()
  if (!config) throw new Error('Online betaling er ikke sat op')

  const { data: prev } = await createServiceClient().from('orders')
    .select('payment_provider, payment_reference, line_items, shipping_total').eq('id', order.id).maybeSingle()
  if (prev?.payment_provider === 'swedbankpay' && prev.payment_reference) {
    const status = await abortPaymentOrder(config, prev.payment_reference)
    await logPayment(order.id, 'previous_payment_closed', { payment_order: prev.payment_reference, status })
    if (status === 'Paid') {
      await syncPayment(order.id)
      throw new AlreadyPaidError('Ordren er allerede betalt')
    }
  }

  const site = await siteUrl()
  const po = await createPaymentOrder(config, {
    orderNumber: order.order_number, total: Number(order.order_total), userAgent: ctx.userAgent, site,
    payerIp: ctx.ip ?? undefined,
    orderItems: toOrderItems(itemSources(asLines(prev?.line_items), Number(prev?.shipping_total) || 0), toMinor(Number(order.order_total))),
    completeUrl: `${site}${paymentReturnPath(order)}`,
    cancelUrl:   `${site}${paymentReturnPath(order, true)}`,
    callbackUrl: `${site}/api/shop/payments/swedbank`,
    termsUrl:    `${site}/handelsbetingelser`,
  })
  await createServiceClient().from('orders').update({
    payment_provider: 'swedbankpay', payment_reference: po.id, updated_at: new Date().toISOString(),
  }).eq('id', order.id)
  await logPayment(order.id, 'created', { payment_order: po.id, payee_reference: po.payeeReference, env: config.env })
  return { redirectUrl: po.redirectUrl }
}

export type SyncResult = { status: 'unpaid' | 'authorized' | 'paid' | 'failed' | 'cancelled'; changed: boolean }

// Hent betalingens status hos Swedbank Pay og opdatér ordren. Kaldes fra retursiden og fra callback.
// Idempotent: ændrer kun noget, når status faktisk er ny.
export async function syncPayment(orderId: string): Promise<SyncResult | null> {
  const supabase = createServiceClient()
  const { data: o } = await supabase.from('orders')
    .select('id, order_number, shop_user_id, payment_status, payment_provider, payment_reference')
    .eq('id', orderId).maybeSingle()
  if (!o || o.payment_provider !== 'swedbankpay' || !o.payment_reference) return null
  const { config } = await resolveSwedbankConfig()
  if (!config) return null

  const po = (await getPaymentOrder(config, o.payment_reference)).paymentOrder
  let next: SyncResult['status'] = o.payment_status as SyncResult['status']
  if (po.status === 'Paid') {
    const captured = po.paid?.transactionType === 'Sale' || (po.remainingCaptureAmount === 0 && po.remainingCancellationAmount === 0)
    if (o.payment_status !== 'paid') next = captured ? 'paid' : 'authorized'
  } else if (po.status === 'Failed') {
    if (o.payment_status === 'unpaid') next = 'failed'
  } else if (po.status === 'Cancelled' || po.status === 'Aborted') {
    if (o.payment_status === 'unpaid' || o.payment_status === 'authorized') next = po.status === 'Aborted' ? 'failed' : 'cancelled'
  }
  if (next === o.payment_status) return { status: next, changed: false }

  // Kun opdatér, hvis status ikke er ændret imens (callback og retursiden kan komme samtidig)
  const { data: updated } = await supabase.from('orders')
    .update({ payment_status: next, ...(next === 'paid' ? { paid_at: new Date().toISOString() } : {}), updated_at: new Date().toISOString() })
    .eq('id', o.id).eq('payment_status', o.payment_status).select('id')
  if (!updated?.length) return { status: next, changed: false }

  await logPayment(o.id, `status:${next}`, { swedbank_status: po.status, transaction_type: po.paid?.transactionType ?? null, instrument: po.paid?.instrument ?? null })
  if (next === 'authorized' || next === 'paid') {
    const d = po.paid?.details
    const card = d?.maskedPan ? fromMaskedPan(d.maskedPan, { brand: d.cardBrand ?? null, expiry: d.expiryDate ? d.expiryDate.replace(/^(\d{2})\/\d{2}(\d{2})$/, '$1/$2') : null }) : null
    if (card) await rememberCard({ shopUserId: o.shop_user_id, orderId: o.id, card, source: 'online' })
    if (o.payment_status === 'unpaid' || o.payment_status === 'failed') {
      const { sendOrderConfirmation } = await import('@/lib/shop/order-email')
      await sendOrderConfirmation(o.id)
    }
  }
  return { status: next, changed: true }
}

// Træk betalingen, når varerne sendes/udleveres. Returnerer en fejltekst eller null.
export async function captureOrderPayment(orderId: string, actor: string): Promise<string | null> {
  const supabase = createServiceClient()
  const { data: o } = await supabase.from('orders').select('id, order_number, payment_status, payment_provider, payment_reference, line_items, shipping_total, order_total').eq('id', orderId).maybeSingle()
  if (!o || o.payment_provider !== 'swedbankpay' || o.payment_status !== 'authorized' || !o.payment_reference) return null
  const { config } = await resolveSwedbankConfig()
  if (!config) return 'Swedbank Pay er ikke sat op — betalingen kunne ikke trækkes'
  try {
    // Hele beløbet trækkes; varelinjerne sendes med, når de summer til det (capturePayment tjekker)
    const items = toOrderItems(itemSources(asLines(o.line_items), Number(o.shipping_total) || 0), toMinor(Number(o.order_total)))
    await capturePayment(config, o.payment_reference, o.order_number, undefined, items)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logPayment(o.id, 'capture_failed', { error: msg, by: actor })
    return msg
  }
  await supabase.from('orders').update({ payment_status: 'paid', paid_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', o.id)
  await logPayment(o.id, 'captured', { by: actor })
  return null
}

// Frigiv reservationen, når ordren annulleres før levering. Returnerer en fejltekst eller null.
export async function cancelOrderPayment(orderId: string, actor: string): Promise<string | null> {
  const supabase = createServiceClient()
  const { data: o } = await supabase.from('orders').select('id, order_number, payment_status, payment_provider, payment_reference').eq('id', orderId).maybeSingle()
  if (!o || o.payment_provider !== 'swedbankpay' || o.payment_status !== 'authorized' || !o.payment_reference) return null
  const { config } = await resolveSwedbankConfig()
  if (!config) return 'Swedbank Pay er ikke sat op — reservationen kunne ikke frigives'
  try {
    await cancelPayment(config, o.payment_reference, o.order_number)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logPayment(o.id, 'cancel_failed', { error: msg, by: actor })
    return msg
  }
  await supabase.from('orders').update({ payment_status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id)
  await logPayment(o.id, 'cancelled', { by: actor })
  return null
}

// ── Refusion ─────────────────────────────────────────────────────────────────────
// Refundér valgte varer (antal pr. linjeindeks) og evt. fragt på en trukket Swedbank-betaling.
// Beløbet beregnes her ud fra ordrens egne priser — aldrig fra browseren — og Swedbank afviser mere end det trukne.
// Refunderet antal gemmes på linjerne (refunded_qty), refusionen logges i payment_events ('refunded').
// restock: læg de refunderede varer tilbage på eget lager (stock_adjustments, årsag 'returned').
export type RefundRequest = { lines: Record<number, number>; shipping: boolean; restock: boolean; reason: string }

export async function refundedShipping(orderId: string): Promise<boolean> {
  const { data } = await createServiceClient().from('payment_events').select('data').eq('order_id', orderId).eq('type', 'refunded')
  return (data ?? []).some(e => (e.data as { shipping?: boolean } | null)?.shipping === true)
}

export async function refundOrderPayment(orderId: string, actor: string, req: RefundRequest):
  Promise<{ error: string } | { amount: number; full: boolean }> {
  const supabase = createServiceClient()
  const { data: o } = await supabase.from('orders')
    .select('id, order_number, status, payment_status, payment_provider, payment_reference, line_items, shipping_total')
    .eq('id', orderId).maybeSingle()
  if (!o || o.payment_provider !== 'swedbankpay' || !o.payment_reference) return { error: 'Ordren er ikke betalt online med Swedbank Pay' }
  if (o.payment_status === 'refunded') return { error: 'Hele betalingen er allerede refunderet' }
  if (o.payment_status !== 'paid') return { error: 'Der kan kun refunderes, når beløbet er trukket (ordren er sendt/afhentet)' }
  const { config } = await resolveSwedbankConfig()
  if (!config) return { error: 'Swedbank Pay er ikke sat op' }

  const lines = asLines(o.line_items)
  const picked: { index: number; qty: number }[] = []
  const src: ItemSource[] = []
  for (const [k, raw] of Object.entries(req.lines)) {
    const index = Number(k), l = lines[index]
    if (!l) continue
    const left = Math.max(0, (Number(l.qty) || 0) - (Number(l.refunded_qty) || 0))
    const qty  = Math.min(left, Math.max(0, Math.floor(Number(raw) || 0)))
    if (!qty) continue
    const unit = Number(l.price) || (Number(l.line_total) || 0) / (Number(l.qty) || 1)
    picked.push({ index, qty })
    src.push({ reference: l.sku ?? '', name: l.name ?? '', qty, unitPriceKr: unit, amountKr: Math.round(unit * qty * 100) / 100 })
  }
  const shippingKr = Number(o.shipping_total) || 0
  const withShipping = req.shipping && shippingKr > 0 && !(await refundedShipping(o.id))
  if (withShipping) src.push({ reference: 'FRAGT', name: 'Fragt', qty: 1, unitPriceKr: shippingKr, amountKr: shippingKr, type: 'SHIPPING_FEE' })
  const amountMinor = src.reduce((n, s) => n + toMinor(s.amountKr), 0)
  if (amountMinor <= 0) return { error: 'Vælg mindst én vare eller fragten' }

  const reason = req.reason.trim().slice(0, 200)
  let after
  try {
    after = await reversePayment(config, o.payment_reference, o.order_number, amountMinor, reason ? `Refusion: ${reason}` : '', toOrderItems(src, amountMinor))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logPayment(o.id, 'refund_failed', { error: msg, amount: amountMinor / 100, by: actor })
    return { error: msg }
  }

  // Pengene er refunderet hos Swedbank — registrér det hos os
  for (const p of picked) lines[p.index] = { ...lines[p.index], refunded_qty: (Number(lines[p.index].refunded_qty) || 0) + p.qty }
  const full = after.paymentOrder.status === 'Reversed' || after.paymentOrder.remainingReversalAmount === 0
  await supabase.from('orders').update({
    line_items: lines, ...(full ? { payment_status: 'refunded' } : {}), updated_at: new Date().toISOString(),
  }).eq('id', o.id)
  await logPayment(o.id, 'refunded', {
    amount: amountMinor / 100, shipping: withShipping, reason: reason || null, by: actor, full,
    lines: picked.map(p => ({ name: lines[p.index].name, sku: lines[p.index].sku, qty: p.qty })), restocked: req.restock,
  })

  if (req.restock) {
    for (const p of picked) {
      const l = lines[p.index]
      if (!l.product_id) continue
      const table = l.variant_id ? 'product_variants' : 'products'
      const id    = l.variant_id ?? l.product_id
      const { data: row } = await supabase.from(table).select('own_stock_quantity').eq('id', id).maybeSingle()
      if (!row) continue
      await supabase.from(table).update({ own_stock_quantity: (Number(row.own_stock_quantity) || 0) + p.qty }).eq('id', id)
      await supabase.from('stock_adjustments').insert({
        product_id: l.product_id, variant_id: l.variant_id ?? null, field: 'own_stock_quantity', delta: p.qty,
        reason: 'returned', note: `Refusion ordre ${o.order_number}`, created_by: actor,
      })
    }
  }
  return { amount: amountMinor / 100, full }
}

export { SwedbankError }
