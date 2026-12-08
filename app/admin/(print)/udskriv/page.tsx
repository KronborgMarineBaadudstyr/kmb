import { loadPrintData, buildPickList, slipLines, isTracked, type PrintOrder, type PickItem } from '@/lib/packing'
import { getStore, type StoreInfo } from '@/lib/shop/store'
import { siteUrl } from '@/lib/shop/email'
import { SHIPPING_METHODS, isShippingMethod } from '@/lib/shop/shipping'
import { PrintButton } from './_print-button'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Plukliste og pakkesedler' }

// /admin/udskriv?ordrer=<id,id>&vis=begge|plukliste|pakkesedler&priser=1
// Uden ordrer = alle åbne ordrer, der skal pakkes (Ny / Under behandling). Udskrives på A4 fra browseren (lib/packing.ts)
type View = 'begge' | 'plukliste' | 'pakkesedler'

const kr = (n: number | null) => n == null ? '' : n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.'
const day = (iso: string) => new Date(iso).toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Copenhagen' })
const shortDay = (iso: string) => new Date(iso).toLocaleDateString('da-DK', { day: 'numeric', month: 'short', timeZone: 'Europe/Copenhagen' })

export default async function PrintPage({ searchParams }: { searchParams: Promise<{ ordrer?: string; vis?: string; priser?: string }> }) {
  const sp = await searchParams
  const ids = sp.ordrer ? sp.ordrer.split(',').map(s => s.trim()).filter(Boolean) : null
  const view: View = sp.vis === 'plukliste' || sp.vis === 'pakkesedler' ? sp.vis : 'begge'
  const prices = sp.priser === '1'
  const [{ orders, products, variants, error }, store, site] = await Promise.all([loadPrintData(ids), getStore(), siteUrl()])
  const pick = buildPickList(orders, products, variants)

  const link = (patch: Partial<{ vis: View; priser: boolean }>) => {
    const u = new URLSearchParams()
    if (sp.ordrer) u.set('ordrer', sp.ordrer)
    const v = patch.vis ?? view, p = patch.priser ?? prices
    if (v !== 'begge') u.set('vis', v)
    if (p) u.set('priser', '1')
    return `/admin/udskriv?${u}`
  }
  const tab = (active: boolean) => `px-3 py-1.5 rounded-md border text-sm ${active ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-700 bg-white hover:border-gray-400'}`

  return (
    <>
      {/* A4 med marginer; farver (grå felter) med på print */}
      <style>{`@page { size: A4; margin: 12mm; } @media print { html, body { background: #fff !important; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }`}</style>

      <div className="print:hidden sticky top-0 z-10 bg-white border-b border-gray-200 px-6 py-3 flex items-center gap-3 flex-wrap">
        <a href="/admin/orders" className="text-sm text-gray-500 hover:text-gray-900">← Ordrer</a>
        <span className="text-sm text-gray-700">
          <strong>{orders.length}</strong> {orders.length === 1 ? 'ordre' : 'ordrer'}
          {!ids && ' (alle åbne: Ny og Under behandling)'}
        </span>
        <nav className="flex gap-1">
          <a href={link({ vis: 'begge' })} className={tab(view === 'begge')}>Begge</a>
          <a href={link({ vis: 'plukliste' })} className={tab(view === 'plukliste')}>Plukliste</a>
          <a href={link({ vis: 'pakkesedler' })} className={tab(view === 'pakkesedler')}>Pakkesedler</a>
        </nav>
        {view !== 'plukliste' && (
          <a href={link({ priser: !prices })} className={tab(prices)} title="Uden priser kan pakkesedlen også bruges, når varen er en gave">
            {prices ? '✓ ' : ''}Priser på pakkesedlen
          </a>
        )}
        <span className="ml-auto"><PrintButton /></span>
        {view !== 'plukliste' && (
          <p className="basis-full text-xs text-gray-500">
            Varer, der hverken er på eget lager eller bestilt, er markeret “Eftersendes”. Ret det med fluebenet ved linjen før du udskriver
            (fx hvis varen er kommet fra leverandøren). Fluebenene kommer ikke med på papiret.
          </p>
        )}
      </div>

      <div className="mx-auto max-w-[210mm] bg-white print:max-w-none my-6 print:my-0 shadow print:shadow-none text-gray-900">
        {error && <p className="p-8 text-red-700">Kunne ikke hente ordrerne: {error}</p>}
        {!error && orders.length === 0 && <p className="p-8 text-gray-500">Ingen ordrer at pakke.</p>}

        {view !== 'pakkesedler' && orders.length > 0 && <PickList items={pick} orders={orders} />}

        {view !== 'plukliste' && orders.map((o, i) => (
          <Slip key={o.id} o={o} store={store} site={site} prices={prices}
            breakBefore={i > 0 || view === 'begge'} />
        ))}
      </div>
    </>
  )
}

// ── Plukliste ────────────────────────────────────────────────────────────────

function PickList({ items, orders }: { items: PickItem[]; orders: PrintOrder[] }) {
  const pcs = items.reduce((s, x) => s + x.qty, 0)
  let lastCat: string | null | undefined
  return (
    <section className="p-[12mm] print:p-0">
      <header className="flex items-end justify-between border-b-2 border-gray-900 pb-2 mb-3">
        <h1 className="text-2xl font-bold">Plukliste</h1>
        <p className="text-sm text-gray-600">
          {day(new Date().toISOString())} · {orders.length} {orders.length === 1 ? 'ordre' : 'ordrer'} · {items.length} varer · {pcs} stk.
        </p>
      </header>
      <p className="text-xs text-gray-500 mb-2">
        Ordrer: {orders.map(o => o.order_number ?? o.id.slice(0, 8)).join(', ')}
      </p>
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b border-gray-300">
            <th className="w-7 py-1"></th>
            <th className="w-12 py-1"></th>
            <th className="py-1 pr-2">Vare</th>
            <th className="py-1 px-2 text-right">Antal</th>
            <th className="py-1 px-2">Lager</th>
            <th className="py-1 pl-2">Til ordre</th>
          </tr>
        </thead>
        <tbody>
          {items.map(it => {
            const head = it.category !== lastCat
            lastCat = it.category
            return [
              head && (
                <tr key={`c-${it.key}`} className="break-inside-avoid">
                  <td colSpan={6} className="pt-3 pb-1 text-xs font-bold uppercase tracking-wide text-gray-700 border-b border-gray-200">
                    {it.category ?? 'Uden kategori'}
                  </td>
                </tr>
              ),
              <tr key={it.key} className="border-b border-gray-100 align-top break-inside-avoid">
                <td className="py-1.5"><span className="inline-block w-4 h-4 border-2 border-gray-700 mt-0.5" /></td>
                <td className="py-1.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {it.image ? <img src={it.image} alt="" className="w-10 h-10 object-contain" /> : null}
                </td>
                <td className="py-1.5 pr-2">
                  <div className="font-medium leading-snug">{it.name}</div>
                  <div className="text-xs text-gray-500 font-mono">{it.sku}{it.ean ? ` · EAN ${it.ean}` : ''}</div>
                </td>
                <td className="py-1.5 px-2 text-right text-lg font-bold tabular-nums">{it.qty}</td>
                <td className="py-1.5 px-2 text-xs leading-snug"><Coverage it={it} /></td>
                <td className="py-1.5 pl-2 text-xs leading-snug">
                  {it.orders.map(x => (
                    <div key={x.order_number} className="whitespace-nowrap">
                      <span className="font-mono">{x.order_number}</span>
                      {it.orders.length > 1 || x.qty !== it.qty ? ` × ${x.qty}` : ''}
                      {x.pickup && <span className="text-gray-500"> (afhentes)</span>}
                    </div>
                  ))}
                </td>
              </tr>,
            ]
          })}
        </tbody>
      </table>
    </section>
  )
}

function Coverage({ it }: { it: PickItem }) {
  if (it.reserved == null) return <span className="text-gray-400">—</span>
  if (it.reserved >= it.qty) return <span>På eget lager</span>
  return (
    <>
      {it.reserved > 0 && <div>{it.reserved} på eget lager</div>}
      {it.ordered.map((e, i) => <div key={i}>{e.qty} bestilt hos {e.supplier} {shortDay(e.at)}</div>)}
      {it.missing > 0 && <div className="font-bold">{it.missing} mangler — ikke bestilt</div>}
    </>
  )
}

// ── Pakkeseddel ──────────────────────────────────────────────────────────────

function Slip({ o, store, site, prices, breakBefore }: { o: PrintOrder; store: StoreInfo; site: string; prices: boolean; breakBefore: boolean }) {
  const c = o.customer_info ?? {}
  const pickup = o.shipping_method === 'pickup'
  const lines = slipLines(o)
  const payAtPickup = o.payment_method === 'pickup' && o.payment_status !== 'paid'
  const method = isShippingMethod(o.shipping_method) ? SHIPPING_METHODS[o.shipping_method].label : o.shipping_method
  const contact = [store.email, store.phone].filter(Boolean).join(' · ')
  return (
    <section className="p-[12mm] print:p-0 border-t-8 border-gray-100 print:border-0"
      style={breakBefore ? { breakBefore: 'page' } : undefined}>
      <header className="flex justify-between gap-6 pb-3 border-b-2 border-gray-900">
        <div className="text-sm leading-snug">
          <div className="text-xl font-bold">{store.name}</div>
          {store.legalName && store.legalName !== store.name && <div>{store.legalName}</div>}
          {store.address && <div>{store.address}</div>}
          {contact && <div>{contact}</div>}
          {store.cvr && <div>CVR {store.cvr}</div>}
        </div>
        <div className="text-right text-sm leading-snug">
          <div className="text-xs uppercase tracking-widest text-gray-500">Pakkeseddel</div>
          <div className="text-2xl font-bold font-mono">{o.order_number ?? o.id.slice(0, 8)}</div>
          <div>Bestilt {day(o.ordered_at)}</div>
          <div>{method}</div>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-6 py-4 text-sm">
        <div>
          <div className="text-xs uppercase tracking-wide text-gray-500 mb-1">{pickup ? 'Afhentes af' : 'Leveres til'}</div>
          <div className="leading-snug">
            <div className="font-semibold">{c.name}</div>
            {!pickup && c.address && <><div>{c.address}</div><div>{c.postcode} {c.city}</div></>}
            {c.phone && <div>{c.phone}</div>}
            {(o.email ?? c.email) && <div>{o.email ?? c.email}</div>}
          </div>
        </div>
        <div>
          {pickup && <p className="font-semibold">Afhentes i butikken</p>}
          {payAtPickup && <p className="mt-1">Betales ved afhentning: <strong>{kr(Number(o.order_total))}</strong></p>}
          {o.customer_note && (
            <div className="mt-2">
              <div className="text-xs uppercase tracking-wide text-gray-500 mb-0.5">Bemærkning</div>
              <p className="whitespace-pre-wrap">{o.customer_note}</p>
            </div>
          )}
        </div>
      </div>

      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b border-gray-300">
            <th className="py-1 pr-2 w-14 text-right">Antal</th>
            <th className="py-1 px-2">Vare</th>
            <th className="py-1 px-2">Varenr.</th>
            {prices && <th className="py-1 px-2 text-right">Stk.</th>}
            {prices && <th className="py-1 pl-2 text-right">I alt</th>}
            <th className="py-1 pl-2 w-28"></th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className="group border-b border-gray-100 align-top break-inside-avoid">
              <td className="py-1.5 pr-2 text-right font-bold tabular-nums">{l.qty}</td>
              <td className="py-1.5 px-2">{l.name}</td>
              <td className="py-1.5 px-2 font-mono text-xs text-gray-600">{l.sku}</td>
              {prices && <td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{kr(l.price)}</td>}
              {prices && <td className="py-1.5 pl-2 text-right tabular-nums whitespace-nowrap">{kr(l.line_total)}</td>}
              <td className="py-1.5 pl-2 text-xs">
                <label className="print:hidden inline-flex items-center gap-1 text-gray-400 cursor-pointer">
                  <input type="checkbox" defaultChecked={l.backorder} className="accent-gray-900" />
                </label>
                <span className="hidden group-has-[:checked]:inline font-semibold ml-1 print:ml-0">Eftersendes</span>
              </td>
            </tr>
          ))}
        </tbody>
        {prices && (
          <tfoot className="text-sm">
            {Number(o.shipping_total) > 0 && (
              <tr><td colSpan={4} className="pt-2 pr-2 text-right">Fragt</td><td className="pt-2 pl-2 text-right tabular-nums">{kr(Number(o.shipping_total))}</td><td /></tr>
            )}
            <tr className="font-bold">
              <td colSpan={4} className="pt-1 pr-2 text-right">Total inkl. moms</td>
              <td className="pt-1 pl-2 text-right tabular-nums whitespace-nowrap">{kr(Number(o.order_total))}</td><td />
            </tr>
          </tfoot>
        )}
      </table>
      {!isTracked(o) && <p className="print:hidden mt-2 text-xs text-gray-400">Ordren følger ikke eget lager, så “Eftersendes” sættes ikke automatisk.</p>}

      <footer className="mt-8 pt-3 border-t border-gray-300 text-xs text-gray-600 leading-relaxed break-inside-avoid">
        <p className="text-sm font-semibold text-gray-900 mb-1">Tak for din ordre!</p>
        <p>
          <strong>Fortrydelsesret:</strong> Du kan fortryde købet inden for 14 dage efter, du har modtaget varen.
          Kontakt os {contact ? `på ${contact} ` : ''}med ordrenummeret, før du sender varen retur.
          {' '}Returfragten betales af {store.returnShipping === 'shop' ? 'os' : 'dig'}.
          {' '}Varer skåret i en længde efter dit ønske (fx tovværk og kæde) kan ikke fortrydes.
        </p>
        <p className="mt-1">Fejl eller mangler? Kontakt os, så finder vi en løsning. Læs mere i handelsbetingelserne: {site.replace(/^https?:\/\//, '')}/handelsbetingelser</p>
      </footer>
    </section>
  )
}
