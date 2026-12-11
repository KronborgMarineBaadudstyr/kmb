import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { SHIPPING_METHODS, isShippingMethod } from '@/lib/shop/shipping'
import { confirmationPath, captureOrderPayment, cancelOrderPayment, refundOrderPayment } from '@/lib/shop/payment'
import { RefundForm } from './_refund-form'
import { sendEmail, escapeHtml, siteUrl, fmtKr } from '@/lib/shop/email'
import { getStore, pickupPlaceHtml, type StoreInfo } from '@/lib/shop/store'
import { orderedQty, type OrderedEntry } from '@/lib/purchasing'
import { parseCardInput, rememberCard, maskCard } from '@/lib/payment-refs'
import { orderSourceLabel } from '@/lib/order-source'
import { storeForOrder, storeAddress } from '@/lib/stores'
import { hoursLine } from '@/lib/shop/store-context'

// Afhentningsstedet = butikken der ejer ordren (migration 091); ellers Butiksoplysninger
async function pickupStoreInfo(orderId: string): Promise<StoreInfo> {
  const [settings, shop] = await Promise.all([getStore(), storeForOrder(orderId)])
  return shop
    ? { ...settings, name: shop.name, address: storeAddress(shop) ?? settings.address, openingHours: hoursLine(shop.opening_hours) || settings.openingHours }
    : settings
}

export const dynamic = 'force-dynamic'

const STATUSES: Record<string, { label: string; cls: string }> = {
  pending:    { label: 'Ny',                  cls: 'bg-blue-100 text-blue-700' },
  processing: { label: 'Under behandling',    cls: 'bg-yellow-100 text-yellow-800' },
  ready:      { label: 'Klar til afhentning', cls: 'bg-purple-100 text-purple-700' },
  completed:  { label: 'Afsluttet',           cls: 'bg-green-100 text-green-700' },
  cancelled:  { label: 'Annulleret',          cls: 'bg-gray-100 text-gray-500' },
}
const PAYMENT: Record<string, { label: string; cls: string }> = {
  unpaid:   { label: 'Ikke betalt', cls: 'bg-orange-50 text-orange-700 border-orange-200' },
  authorized: { label: 'Reserveret — trækkes ved levering', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  paid:     { label: 'Betalt',      cls: 'bg-green-50 text-green-700 border-green-200' },
  cancelled: { label: 'Reservation frigivet', cls: 'bg-gray-50 text-gray-600 border-gray-200' },
  failed:   { label: 'Fejlet',      cls: 'bg-red-50 text-red-700 border-red-200' },
  refunded: { label: 'Refunderet',  cls: 'bg-gray-50 text-gray-600 border-gray-200' },
}
const PICKUP_UNPAID = { label: 'Betales ved afhentning', cls: 'bg-purple-50 text-purple-700 border-purple-200' }

type Line     = { cart_id: string; sku: string; name: string; qty: number; price: number; line_total: number; reserved_qty?: number; refunded_qty?: number; ordered?: OrderedEntry[] }

// Lager følger status: annulleret frigiver, afsluttet trækker fra, åben (gen)reserverer
async function applyStock(orderId: string, status: string, actor: string) {
  const action = status === 'cancelled' ? 'release' : status === 'completed' ? 'deduct' : 'reserve'
  const { error } = await createServiceClient().rpc('order_stock_apply', { p_order: orderId, p_action: action, p_actor: actor })
  if (error) console.error(`[ordre ${orderId}] lager (${action}) fejlede: ${error.message}`)
}
type Customer = { name?: string; email?: string; phone?: string; address?: string; postcode?: string; city?: string }

async function updateStatus(formData: FormData) {
  'use server'
  const me = await getCurrentAdmin()
  if (!me) return
  const id     = String(formData.get('id') ?? '')
  const status = String(formData.get('status') ?? '')
  if (!id || !(status in STATUSES)) return
  // Online betaling (Swedbank Pay): afsluttet = varen er leveret → træk beløbet; annulleret → frigiv reservationen.
  // Fejler det, ændres status ikke, så betaling og ordre ikke kommer ud af trit.
  const payErr = status === 'completed' ? await captureOrderPayment(id, me.email)
               : status === 'cancelled' ? await cancelOrderPayment(id, me.email) : null
  if (payErr) redirect(`/admin/orders?err=${encodeURIComponent(payErr)}`)
  await createServiceClient().from('orders')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', id)
  await applyStock(id, status, me.email)
  revalidatePath('/admin/orders')
}

// Sendt til kunden (levering): træk betalingen (hvis reserveret online) og afslut ordren
async function markShipped(formData: FormData) {
  'use server'
  const me = await getCurrentAdmin()
  if (!me) return
  const id = String(formData.get('id') ?? '')
  const payErr = await captureOrderPayment(id, me.email)
  if (payErr) redirect(`/admin/orders?err=${encodeURIComponent(payErr)}`)
  await createServiceClient().from('orders').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', id)
  await applyStock(id, 'completed', me.email)
  revalidatePath('/admin/orders')
}

// Klar til afhentning: sæt status og send mail til kunden (kun første gang)
async function markReady(formData: FormData) {
  'use server'
  if (!(await getCurrentAdmin())) return
  const id = String(formData.get('id') ?? '')
  const supabase = createServiceClient()
  const { data: o } = await supabase.from('orders')
    .update({ status: 'ready', ready_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', id).is('ready_at', null)
    .select('id, order_number, email, customer_info, line_items, order_total, payment_method, payment_status, access_token')
    .maybeSingle()
  if (!o) {
    // Allerede markeret klar før — opdatér kun status, send ikke mail igen
    await supabase.from('orders').update({ status: 'ready', updated_at: new Date().toISOString() }).eq('id', id)
  } else {
    const to = o.email ?? (o.customer_info as Customer)?.email
    if (to) await sendEmail(to, `Din ordre ${o.order_number} er klar til afhentning`, readyEmailHtml(o, await siteUrl(), await pickupStoreInfo(o.id))).catch(() => false)
  }
  revalidatePath('/admin/orders')
}

async function markPickedUpPaid(formData: FormData) {
  'use server'
  const me = await getCurrentAdmin()
  if (!me) return
  const id  = String(formData.get('id') ?? '')
  const now = new Date().toISOString()
  const supabase = createServiceClient()
  const { data: cur } = await supabase.from('orders').select('payment_provider').eq('id', id).maybeSingle()
  // Betalt online og reserveret: træk beløbet nu, hvor varen udleveres
  if (cur?.payment_provider === 'swedbankpay') {
    const payErr = await captureOrderPayment(id, me.email)
    if (payErr) redirect(`/admin/orders?err=${encodeURIComponent(payErr)}`)
    await supabase.from('orders').update({ status: 'completed', updated_at: now }).eq('id', id)
    await applyStock(id, 'completed', me.email)
    revalidatePath('/admin/orders')
    return
  }
  const { data: o } = await supabase.from('orders')
    .update({ status: 'completed', payment_status: 'paid', paid_at: now, updated_at: now })
    .eq('id', id).select('shop_user_id').maybeSingle()
  await applyStock(id, 'completed', me.email)
  // Betalt med kort i butikken: sidste 4 cifre (fra kvitteringen) gemmes som reference til kunden — aldrig hele nummeret
  const card = parseCardInput(String(formData.get('card') ?? ''))
  if (card) await rememberCard({ shopUserId: o?.shop_user_id ?? null, orderId: id, card, source: 'manual' })
  revalidatePath('/admin/orders')
}

// Refundér valgte varer/fragt via Swedbank Pay (lib/shop/payment.ts → refundOrderPayment)
async function refundOrder(formData: FormData) {
  'use server'
  const me = await getCurrentAdmin()
  if (!me) redirect('/login')
  const id = String(formData.get('id') ?? '')
  const orderNo = String(formData.get('order_number') ?? '')
  const lines: Record<number, number> = {}
  for (const [k, v] of formData.entries()) {
    const m = /^qty_(\d+)$/.exec(k)
    if (m && Number(v) > 0) lines[Number(m[1])] = Number(v)
  }
  const r = await refundOrderPayment(id, me.email, {
    lines, shipping: formData.get('shipping') === 'on', restock: formData.get('restock') === 'on', reason: String(formData.get('reason') ?? ''),
  })
  revalidatePath('/admin/orders')
  const back = `/admin/orders?q=${encodeURIComponent(orderNo)}`
  if ('error' in r) redirect(`${back}&err=${encodeURIComponent(r.error)}`)
  redirect(`${back}&ok=${encodeURIComponent(`Refunderet ${kr(r.amount)}${r.full ? ' — hele betalingen er nu refunderet' : ''}.`)}`)
}

function readyEmailHtml(o: {
  id: string; order_number: string; customer_info: unknown; line_items: unknown; order_total: number
  payment_method: string | null; payment_status: string; access_token: string | null
}, site: string, store: StoreInfo) {
  const c     = (o.customer_info ?? {}) as Customer
  const lines = (Array.isArray(o.line_items) ? o.line_items : []) as Line[]
  const pay   = o.payment_method === 'pickup' && o.payment_status !== 'paid'
  const link  = o.access_token ? `${site}${confirmationPath({ id: o.id, access_token: o.access_token })}` : null
  return `
    <div style="font-family:sans-serif;max-width:520px;margin:auto;color:#1a2543">
      <h2>${c.name ? `Hej ${escapeHtml(c.name.split(' ')[0])}` : 'Hej'} — dine varer er klar</h2>
      <p>Ordre <strong>${escapeHtml(o.order_number)}</strong> ligger klar til afhentning hos:</p>
      <p style="background:#f0f2f8;border-radius:8px;padding:12px 14px">${pickupPlaceHtml(store)}</p>
      <ul style="padding-left:18px;font-size:14px">
        ${lines.map(l => `<li>${l.qty} × ${escapeHtml(l.name)}</li>`).join('')}
      </ul>
      ${pay ? `<p>Du betaler <strong>${fmtKr(Number(o.order_total))}</strong> i butikken, når du henter varerne.</p>` : ''}
      ${link ? `<p><a href="${link}" style="color:#FF8500">Se din ordre</a></p>` : ''}
      <p style="font-size:11px;color:#888">${escapeHtml(store.name)} · LoveSailing.dk</p>
    </div>`
}

const kr = (n: number | string | null) =>
  n == null ? '—' : Number(n).toLocaleString('da-DK', { maximumFractionDigits: 2 }) + ' kr'

const btn = 'px-3 py-1.5 text-sm rounded-md font-medium'

type OrderListRow = {
  id: string; order_number: string | null; source: string; status: string; payment_status: string; payment_method: string | null
  email: string | null; customer_info: unknown; line_items: unknown; shipping_method: string; order_total: number
  customer_note: string | null; ordered_at: string; ready_at: string | null; stock_state: string | null; payment_card?: unknown
  payment_provider: string | null; shipping_total: number | null
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; err?: string; ok?: string; kilde?: string }> }) {
  const { status, q, err, ok, kilde } = await searchParams
  const pos = kilde === 'pos'           // kassesalg (importeret fra kassesystemet) — vises kun når de vælges
  const orderNo = q?.trim() || null     // fra Indkøb: vis én ordre, foldet ud
  const COLS = 'id, order_number, source, status, payment_status, payment_method, email, customer_info, line_items, shipping_method, order_total, customer_note, ordered_at, ready_at, stock_state, payment_provider, shipping_total'
  const load = (cols: string) => {
    let query = createServiceClient().from('orders').select(cols)
      .order('ordered_at', { ascending: false })
      .limit(200)
    if (status && status in STATUSES) query = query.eq('status', status)
    if (orderNo) query = query.eq('order_number', orderNo)
    else query = pos ? query.eq('source', 'pos') : query.neq('source', 'pos')
    return query
  }
  // payment_card kommer med migration 068 — uden den vises ordrerne stadig
  let res = await load(`${COLS}, payment_card`)
  if (res.error && /payment_card/.test(res.error.message)) res = await load(COLS)
  const { error } = res
  const orders = res.data as unknown as OrderListRow[] | null

  // Åbne ordrer der skal pakkes (Ny / Under behandling) — til knappen "Plukliste og pakkesedler"
  const { count: toPack } = await createServiceClient().from('orders').select('id', { count: 'exact', head: true })
    .in('status', ['pending', 'processing']).neq('source', 'pos')

  // Refusioner (payment_events 'refunded') for online-betalte ordrer på siden: historik + om fragten er refunderet
  type RefundEvent = { order_id: string; created_at: string; data: { amount?: number; shipping?: boolean; reason?: string | null; by?: string; lines?: { name: string; qty: number }[] } | null }
  const onlineIds = (orders ?? []).filter(o => o.payment_provider === 'swedbankpay').map(o => o.id)
  const refunds = new Map<string, RefundEvent[]>()
  if (onlineIds.length) {
    const { data: ev } = await createServiceClient().from('payment_events')
      .select('order_id, created_at, data').eq('type', 'refunded').in('order_id', onlineIds).order('created_at')
    for (const e of (ev ?? []) as RefundEvent[]) refunds.set(e.order_id, [...(refunds.get(e.order_id) ?? []), e])
  }

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-end justify-between mb-6 gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 mb-1">Ordrer</h2>
          <p className="text-sm text-gray-500">
            {orderNo
              ? <>Viser ordre <span className="font-mono">{orderNo}</span> · <a href="/admin/orders" className="text-blue-600 hover:underline">Vis alle ordrer</a></>
              : pos
                ? <>Seneste 200 kassesalg (importeret fra kassesystemet) · <a href="/admin/orders" className="text-blue-600 hover:underline">Vis webshop-ordrer</a></>
                : <>Seneste 200 ordrer. Klik en ordre for detaljer og handlinger. · <a href="/admin/orders?kilde=pos" className="text-blue-600 hover:underline">Vis kassesalg</a></>}
          </p>
        </div>
        <nav className="flex gap-1.5 text-sm flex-wrap">
          {!pos && (toPack ?? 0) > 0 && (
            <a href="/admin/udskriv" target="_blank" rel="noopener"
              title="Plukliste over alle varer på åbne ordrer (Ny og Under behandling) + én pakkeseddel pr. ordre — udskrives på A4"
              className="px-3 py-1.5 rounded-md border border-gray-900 text-gray-900 hover:bg-gray-900 hover:text-white mr-2">
              🖨 Plukliste og pakkesedler ({toPack})
            </a>
          )}
          <a href={pos ? '/admin/orders?kilde=pos' : '/admin/orders'} className={`px-3 py-1.5 rounded-md border ${!status ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-600 hover:border-gray-400'}`}>Alle</a>
          {Object.entries(STATUSES).map(([k, s]) => (
            <a key={k} href={`/admin/orders?status=${k}${pos ? '&kilde=pos' : ''}`}
              className={`px-3 py-1.5 rounded-md border ${status === k ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-600 hover:border-gray-400'}`}>
              {s.label}
            </a>
          ))}
        </nav>
      </div>

      {err && <p className="mb-4 text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-2">Betalingen: {err}. Ordrens status er ikke ændret.</p>}
      {ok && <p className="mb-4 text-sm bg-green-50 border border-green-200 text-green-800 rounded-lg px-4 py-2">✓ {ok}</p>}
      {error && <p className="text-sm text-red-600 mb-4">Kunne ikke hente ordrer: {error.message}</p>}
      {!error && (orders ?? []).length === 0 && (
        <div className="bg-white rounded-lg border border-dashed border-gray-300 p-10 text-center text-sm text-gray-400">
          Ingen ordrer
        </div>
      )}

      <div className="space-y-2">
        {(orders ?? []).map(o => {
          const c        = (o.customer_info ?? {}) as Customer
          const lines    = (Array.isArray(o.line_items) ? o.line_items : []) as Line[]
          const st       = STATUSES[o.status] ?? { label: o.status, cls: 'bg-gray-100 text-gray-500' }
          const isPickup = o.shipping_method === 'pickup'
          const payAtPickup = o.payment_method === 'pickup' && o.payment_status !== 'paid'
          const pay      = payAtPickup ? PICKUP_UNPAID : (PAYMENT[o.payment_status] ?? PAYMENT.unpaid)
          const method   = isShippingMethod(o.shipping_method) ? SHIPPING_METHODS[o.shipping_method].label : o.shipping_method
          const open     = !['completed', 'cancelled'].includes(o.status)
          const tracked  = o.stock_state === 'reserved' || o.stock_state === 'deducted'
          const toOrder  = tracked ? lines.reduce((s, l) => s + Math.max(0, (Number(l.qty) || 0) - (l.reserved_qty ?? 0) - orderedQty(l)), 0) : 0
          return (
            <details key={o.id} open={!!orderNo} className="bg-white rounded-lg border border-gray-200 group">
              <summary className="list-none cursor-pointer px-4 py-3 grid grid-cols-[110px_120px_1fr_150px_100px_auto] gap-4 items-center text-sm hover:bg-gray-50">
                <span className="font-mono font-semibold text-gray-900">
                  {o.order_number ?? '—'}
                  {o.source !== 'webshop' && <span className="ml-1.5 text-[10px] uppercase text-gray-400">{orderSourceLabel(o.source)}</span>}
                </span>
                <span className="text-gray-500 text-xs">{new Date(o.ordered_at).toLocaleString('da-DK', { dateStyle: 'short', timeStyle: 'short' })}</span>
                <span className="min-w-0">
                  <span className="block font-medium text-gray-900 truncate">{c.name ?? '—'}</span>
                  <span className="block text-xs text-gray-400 truncate">{o.email ?? c.email}</span>
                </span>
                <span className="text-xs text-gray-500">{method} · {lines.reduce((s, l) => s + (Number(l.qty) || 1), 0)} stk.</span>
                <span className="font-semibold text-gray-900 text-right tabular-nums">{kr(o.order_total)}</span>
                <span className="flex gap-1.5 justify-end">
                  {open && toOrder > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full border whitespace-nowrap bg-amber-50 text-amber-800 border-amber-200"
                      title="Ikke nok på eget lager — skal bestilles hos leverandør">{toOrder} skal bestilles</span>
                  )}
                  <span className={`text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${pay.cls}`}>{pay.label}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${st.cls}`}>{st.label}</span>
                </span>
              </summary>

              <div className="border-t border-gray-100 px-4 py-4 grid grid-cols-[1fr_280px] gap-6">
                <table className="w-full text-sm self-start">
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={l.cart_id ?? i} className="border-b border-gray-50 last:border-0">
                        <td className="py-1.5 pr-3 text-gray-500 tabular-nums w-10">{l.qty}×</td>
                        <td className="py-1.5 pr-3 text-gray-900">
                          {l.name}<span className="ml-2 font-mono text-xs text-gray-400">{l.sku}</span>
                          {(l.refunded_qty ?? 0) > 0 && <div className="text-xs text-red-700">{l.refunded_qty} refunderet</div>}
                          {tracked && <StockNote qty={Number(l.qty) || 0} reserved={l.reserved_qty ?? 0} ordered={Array.isArray(l.ordered) ? l.ordered : []} deducted={o.stock_state === 'deducted'} />}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-gray-700 whitespace-nowrap">{kr(l.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="text-sm space-y-3">
                  <div className="text-gray-700 leading-relaxed">
                    {c.name}<br />
                    {c.address && !isPickup && <>{c.address}<br />{c.postcode} {c.city}<br /></>}
                    {c.phone && <a href={`tel:${c.phone}`} className="text-blue-600">{c.phone}</a>}<br />
                    {c.email && <a href={`mailto:${c.email}`} className="text-blue-600">{c.email}</a>}
                  </div>
                  {!!o.payment_card && (
                    <p className="text-xs text-gray-500">Betalt med kort {maskCard(o.payment_card as { last4: string; bin?: string | null })}</p>
                  )}
                  {o.customer_note && (
                    <p className="text-xs bg-yellow-50 border border-yellow-200 rounded p-2 text-yellow-900 whitespace-pre-wrap">{o.customer_note}</p>
                  )}

                  {o.source !== 'pos' && (
                    <a href={`/admin/udskriv?ordrer=${o.id}&vis=pakkesedler`} target="_blank" rel="noopener"
                      className={`${btn} block text-center border border-gray-300 text-gray-700 hover:bg-gray-50`}>
                      🖨 Udskriv pakkeseddel
                    </a>
                  )}

                  {isPickup && open && (
                    <div className="flex flex-col gap-2">
                      {o.status !== 'ready' && (
                        <form action={markReady}>
                          <input type="hidden" name="id" value={o.id} />
                          <button className={`${btn} w-full bg-purple-600 text-white hover:bg-purple-700`}>
                            Klar til afhentning{o.ready_at ? '' : ' — send mail'}
                          </button>
                        </form>
                      )}
                      <form action={markPickedUpPaid} className="flex flex-col gap-1.5">
                        <input type="hidden" name="id" value={o.id} />
                        {payAtPickup && (
                          <label className="text-xs text-gray-500">
                            Betalt med kort? Sidste 4 cifre fra kvitteringen <span className="text-gray-400">(valgfrit — genkender kunden næste gang)</span>
                            <input name="card" inputMode="numeric" maxLength={24} placeholder="fx 1234"
                              className="mt-1 w-full px-2 py-1 text-sm border border-gray-300 rounded-md font-mono" />
                          </label>
                        )}
                        <button className={`${btn} w-full bg-green-600 text-white hover:bg-green-700`}>
                          {payAtPickup ? `Afhentet og betalt (${kr(o.order_total)})` : 'Afhentet'}
                        </button>
                      </form>
                    </div>
                  )}

                  {!isPickup && open && (
                    <form action={markShipped}>
                      <input type="hidden" name="id" value={o.id} />
                      <button className={`${btn} w-full bg-green-600 text-white hover:bg-green-700`}>
                        {o.payment_status === 'authorized' ? `Sendt til kunden — træk ${kr(o.order_total)}` : 'Sendt til kunden'}
                      </button>
                    </form>
                  )}

                  {o.payment_provider === 'swedbankpay' && (o.payment_status === 'paid' || o.payment_status === 'refunded') && (() => {
                    const done = refunds.get(o.id) ?? []
                    const refundedTotal = done.reduce((s, e) => s + (Number(e.data?.amount) || 0), 0)
                    return (
                      <div className="border-t border-gray-100 pt-3 space-y-2">
                        {done.length > 0 && (
                          <div className="text-xs text-gray-600 space-y-1">
                            <p className="font-semibold text-gray-700">Refunderet i alt {kr(refundedTotal)}</p>
                            {done.map((e, i) => (
                              <p key={i}>
                                {new Date(e.created_at).toLocaleDateString('da-DK')} · {kr(Number(e.data?.amount) || 0)}
                                {e.data?.lines?.length ? ` · ${e.data.lines.map(x => `${x.qty} × ${x.name}`).join(', ')}` : ''}
                                {e.data?.shipping ? ' · fragt' : ''}
                                {e.data?.reason ? ` · ${e.data.reason}` : ''}
                                {e.data?.by ? <span className="text-gray-400"> · {e.data.by}</span> : null}
                              </p>
                            ))}
                          </div>
                        )}
                        {o.payment_status === 'paid' && (
                          <details className="group/refund">
                            <summary className="cursor-pointer text-xs font-medium text-red-700 hover:underline list-none">Refundér…</summary>
                            <div className="mt-2">
                              <RefundForm orderId={o.id} orderNumber={o.order_number ?? ''} action={refundOrder}
                                shipping={Number(o.shipping_total) || 0}
                                shippingRefunded={done.some(e => e.data?.shipping === true)}
                                lines={lines.map((l, i) => ({
                                  index: i, name: l.name, sku: l.sku, price: Number(l.price) || 0,
                                  refunded: l.refunded_qty ?? 0, remaining: Math.max(0, (Number(l.qty) || 0) - (l.refunded_qty ?? 0)),
                                }))} />
                            </div>
                          </details>
                        )}
                      </div>
                    )
                  })()}

                  <form action={updateStatus} className="flex gap-2">
                    <input type="hidden" name="id" value={o.id} />
                    <select name="status" defaultValue={o.status}
                      className="flex-1 px-2 py-1.5 text-sm border border-gray-300 rounded-md">
                      {Object.entries(STATUSES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
                    </select>
                    <button className={`${btn} border border-gray-300 text-gray-700 hover:bg-gray-50`}>Gem</button>
                  </form>
                </div>
              </div>
            </details>
          )
        })}
      </div>
    </div>
  )
}

function StockNote({ qty, reserved, ordered, deducted }: { qty: number; reserved: number; ordered: OrderedEntry[]; deducted: boolean }) {
  const orderedTotal = ordered.reduce((n, e) => n + (Number(e.qty) || 0), 0)
  const missing = qty - reserved - orderedTotal
  if (reserved >= qty) {
    return <div className="text-xs text-green-700">{deducted ? 'Trukket fra eget lager' : 'Reserveret på eget lager'}</div>
  }
  const parts: React.ReactNode[] = []
  if (reserved > 0) parts.push(<span key="r" className="text-green-700">{reserved} fra eget lager</span>)
  for (const e of ordered) {
    parts.push(
      <span key={e.ref} className="text-blue-700" title={e.ref}>
        {e.qty} bestilt hos {e.supplier_name} {new Date(e.at).toLocaleDateString('da-DK', { day: 'numeric', month: 'short' })}
      </span>)
  }
  if (missing > 0) parts.push(<span key="m" className="text-amber-700">{missing} skal bestilles</span>)
  return <div className="text-xs">{parts.flatMap((p, i) => i ? [<span key={`s${i}`} className="text-gray-300"> · </span>, p] : [p])}</div>
}
