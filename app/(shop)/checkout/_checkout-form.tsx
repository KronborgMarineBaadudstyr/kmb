'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useCart, fmtPrice } from '../_cart'
import { SHIPPING_METHODS, shippingCost, type ShippingMethod } from '@/lib/shop/shipping'
import { useCartDeals, DealRows } from '../_cart-pricing'
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/shop/payment-methods'
import type { ContactDefaults } from '@/lib/shop/customers'

type Form = ContactDefaults & { note: string }
type Account = { label: string; defaults: ContactDefaults; payAtPickup: boolean } | null

const EMPTY: Form = { name: '', email: '', phone: '', address: '', postcode: '', city: '', note: '' }
const LOGIN_HREF = '/konto?next=/checkout'

// Butikker fra POST /api/shop/checkout/stores (lib/shop/routing.ts). Tom liste = ingen butikker sat op endnu.
type PickupStore = { id: string; name: string; distance_km: number | null; covers: boolean; primary: boolean; address: string | null; hours: string | null }
type StoreInfo = { ship: { store: { id: string; name: string } } | null; pickup: PickupStore[]; postcode_known: boolean; city: string | null; locked: boolean }
const km = (d: number | null) => d == null ? '' : `, ${d < 10 ? d.toLocaleString('da-DK', { maximumFractionDigits: 1 }) : Math.round(d)} km`

export function CheckoutForm({ account, onlineAvailable, rememberedPostcode = '' }: { account: Account; onlineAvailable: boolean; rememberedPostcode?: string }) {
  const { items, total, count, ready, remove, setPrice } = useCart()
  const canPickupPay = !!account?.payAtPickup
  // Uden login kan man vælge betal ved afhentning — knappen sender en så til login først
  const pickupSelectable = !account || canPickupPay
  const needsLogin = !account
  const [form,      setForm]      = useState<Form>(() => {
    const f = { ...EMPTY, ...account?.defaults }
    return f.postcode ? f : { ...f, postcode: rememberedPostcode }
  })
  const [stores,    setStores]    = useState<StoreInfo | null>(null)
  const [pickupId,  setPickupId]  = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const pickedByUser = useRef(false)   // kundens eget valg af butik bevares, ellers følger standarden postnummeret
  const [payment,   setPayment]   = useState<PaymentMethod | null>(
    onlineAvailable ? 'online' : pickupSelectable ? 'pickup' : null)
  const [method,    setMethod]    = useState<ShippingMethod>(pickupSelectable && !onlineAvailable ? 'pickup' : 'delivery')
  const [marketing, setMarketing] = useState(false)
  const [terms,     setTerms]     = useState(false)
  const [busy,      setBusy]      = useState(false)
  const [error,     setError]     = useState('')

  const { applied, net } = useCartDeals(items, total)
  const shipping   = shippingCost(net, method)
  const orderTotal = net + shipping
  const postcodeOk = /^\d{4}$/.test(form.postcode)

  // Butik til Send og Hent ud fra postnummer og kurv (serveren afgør igen ved bestilling)
  const cartKey = items.map(i => `${i.id}:${i.qty}`).join(',')
  useEffect(() => {
    if (!ready || !items.length) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      fetch('/api/shop/checkout/stores', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
        body: JSON.stringify({ postcode: postcodeOk ? form.postcode : null, items: items.map(i => ({ id: i.id, qty: i.qty })) }),
      }).then(r => r.ok ? r.json() : null).then((j: StoreInfo | null) => {
        if (!j) return
        setStores(j)
        setPickupId(cur => pickedByUser.current && j.pickup.some(p => p.id === cur) ? cur : j.pickup[0]?.id ?? null)
        if (j.city) setForm(f => f.city ? f : { ...f, city: j.city! })
      }).catch(() => {})
    }, 250)
    return () => { clearTimeout(t); ctrl.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, cartKey, postcodeOk ? form.postcode : ''])

  const pickupStore = stores?.pickup.find(p => p.id === pickupId) ?? null
  const hasStores = !!stores && stores.pickup.length > 0
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }))

  function choosePayment(p: PaymentMethod) {
    setPayment(p)
    if (p === 'pickup') setMethod('pickup')
  }

  function chooseShipping(m: ShippingMethod) {
    setMethod(m)
    // Afhentning valgt og ingen betaling endnu → betal ved afhentning, så knappen virker
    if (m === 'pickup' && !payment && pickupSelectable) setPayment('pickup')
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!payment) return
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/shop/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.map(i => ({ id: i.id, qty: i.qty, price: i.price })),
          customer: form, note: form.note, shipping_method: method, payment_method: payment,
          pickup_store_id: method === 'pickup' ? pickupId : null,
          marketing, accept_terms: terms,
        }),
      })
      const json = await res.json()
      if (res.status === 409) {
        for (const id of json.unavailable ?? []) remove(id)
        for (const c of json.changed ?? []) setPrice(c.id, c.price)
      }
      if (!res.ok) { setError(json.error ?? 'Noget gik galt'); setBusy(false); return }
      window.location.href = json.redirect
    } catch {
      setError('Netværksfejl — prøv igen'); setBusy(false)
    }
  }

  if (!ready) return <div style={{ minHeight: 400 }} />

  if (count === 0) {
    return (
      <div className="ls-empty" style={{ paddingTop: 80 }}>
        <div className="ls-empty-icon">🛒</div>
        <h3>Din kurv er tom</h3>
        <p>Find produkter i <Link href="/kategorier">kategorierne</Link> eller brug <Link href="/soeg">søgning</Link>.</p>
      </div>
    )
  }

  const needsAddress = method === 'delivery'
  const pickupHint = !account
    ? <>{PAYMENT_METHODS.pickup.description} — kræver <Link href={LOGIN_HREF}>login</Link> med e-mail eller telefon</>
    : canPickupPay
      ? PAYMENT_METHODS.pickup.description
      : 'Ikke muligt for din konto — kontakt butikken'

  return (
    <>
      <div className="ls-listing-header">
        <h1>Kasse</h1>
        <Link href="/kurv" className="ls-checkout-back">← Tilbage til kurv</Link>
      </div>

      {!account && (
        <div className="ls-checkout-login">
          <span>Log ind med e-mail eller telefon, så udfylder vi dine oplysninger, og du kan betale ved afhentning.</span>
          <Link href={LOGIN_HREF} className="ls-checkout-login-btn">Log ind</Link>
        </div>
      )}

      <form className="ls-cart-layout" onSubmit={submit}>
        <div className="ls-checkout-form">
          <fieldset className="ls-checkout-section">
            <legend>Kontaktoplysninger</legend>
            {account && <p className="ls-checkout-account">Logget ind som {account.label}</p>}
            <label className="ls-field ls-field--full">
              <span>E-mail</span>
              <input type="email" required autoComplete="email" value={form.email} onChange={set('email')} />
            </label>
            <label className="ls-field">
              <span>Fulde navn</span>
              <input required autoComplete="name" value={form.name} onChange={set('name')} />
            </label>
            <label className="ls-field">
              <span>Telefon</span>
              <input type="tel" required autoComplete="tel" value={form.phone} onChange={set('phone')} />
            </label>
          </fieldset>

          <fieldset className="ls-checkout-section">
            <legend>Betaling</legend>
            {(['online', 'pickup'] as PaymentMethod[]).map(p => {
              const enabled = p === 'online' ? onlineAvailable : pickupSelectable
              return (
                <label key={p} className={`ls-ship-option${payment === p ? ' active' : ''}${enabled ? '' : ' disabled'}`}>
                  <input type="radio" name="payment" checked={payment === p} disabled={!enabled}
                    onChange={() => choosePayment(p)} />
                  <span className="ls-ship-option-text">
                    <strong>{PAYMENT_METHODS[p].label}</strong>
                    <small>{p === 'online'
                      ? (onlineAvailable ? PAYMENT_METHODS.online.description : 'Kommer snart')
                      : pickupHint}</small>
                  </span>
                </label>
              )
            })}
          </fieldset>

          <fieldset className="ls-checkout-section">
            <legend>Levering</legend>
            <label className="ls-field ls-field--short">
              <span>Postnr.</span>
              <input required inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="postal-code"
                value={form.postcode} onChange={set('postcode')} />
            </label>
            <p className="ls-checkout-hint">
              {postcodeOk
                ? (stores && !stores.postcode_known && hasStores ? 'Vi kender ikke postnummeret — tjek det, eller vælg butik herunder.' : 'Vi finder den nærmeste butik ud fra dit postnummer.')
                : 'Skriv dit postnummer, så finder vi den nærmeste butik.'}
            </p>
            {(Object.keys(SHIPPING_METHODS) as ShippingMethod[]).map(m => {
              const locked = payment === 'pickup' && m === 'delivery'
              const label = !hasStores ? SHIPPING_METHODS[m].label
                : m === 'delivery' ? 'Send til mig'
                : pickupStore ? `Hent i ${pickupStore.name}${km(pickupStore.distance_km)}` : SHIPPING_METHODS.pickup.label
              const desc = locked ? 'Ikke muligt ved betaling ved afhentning'
                : !hasStores ? SHIPPING_METHODS[m].description
                : m === 'delivery'
                  ? [SHIPPING_METHODS.delivery.description, stores?.ship ? `sendes fra ${stores.ship.store.name}` : null].filter(Boolean).join(' · ')
                  : [pickupStore?.address, pickupStore?.hours, pickupStore && !pickupStore.covers ? 'Det, butikken mangler, skaffer vi hjem til butikken' : 'Gratis — vi giver besked når varerne er klar']
                      .filter(Boolean).join(' · ')
              return (
                <label key={m} className={`ls-ship-option${method === m ? ' active' : ''}${locked ? ' disabled' : ''}`}>
                  <input type="radio" name="shipping" checked={method === m} disabled={locked}
                    onChange={() => chooseShipping(m)} />
                  <span className="ls-ship-option-text">
                    <strong>{label}</strong>
                    <small>{desc}</small>
                  </span>
                  <span className="ls-ship-option-price">
                    {shippingCost(net, m) === 0 ? 'Gratis' : fmtPrice(shippingCost(net, m))}
                  </span>
                </label>
              )
            })}

            {hasStores && method === 'pickup' && stores!.pickup.length > 1 && (
              <div className="ls-store-switch">
                <button type="button" className="ls-link-btn" onClick={() => setSwitching(v => !v)} aria-expanded={switching}>
                  {switching ? 'Luk' : 'Skift butik'}
                </button>
                {switching && (
                  <ul>
                    {stores!.pickup.map(p => (
                      <li key={p.id}>
                        <label className={p.id === pickupId ? 'active' : ''}>
                          <input type="radio" name="pickup_store" checked={p.id === pickupId}
                            onChange={() => { pickedByUser.current = true; setPickupId(p.id); setSwitching(false) }} />
                          <span>
                            <strong>{p.name}{km(p.distance_km)}</strong>
                            {p.address && <small>{p.address}</small>}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {stores?.locked && (
              <p className="ls-checkout-hint ls-checkout-hint--full">Kurven har butikkens egne restsalgspriser, så ordren sendes fra eller hentes i butikken.</p>
            )}

            {needsAddress && (
              <div className="ls-checkout-address">
                <label className="ls-field ls-field--full">
                  <span>Adresse</span>
                  <input required autoComplete="street-address" value={form.address} onChange={set('address')} />
                </label>
                <label className="ls-field ls-field--full">
                  <span>By</span>
                  <input required autoComplete="address-level2" value={form.city} onChange={set('city')} />
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="ls-checkout-section">
            <legend>Bemærkning <small>(valgfri)</small></legend>
            <label className="ls-field ls-field--full">
              <textarea rows={3} maxLength={1000} value={form.note} onChange={set('note')}
                placeholder="F.eks. bådnavn, leveringsønsker eller spørgsmål til varerne" />
            </label>
          </fieldset>

          <label className="ls-check">
            <input type="checkbox" checked={marketing} onChange={e => setMarketing(e.target.checked)} />
            <span>Ja tak til nyheder og tilbud fra LoveSailing</span>
          </label>
          <label className="ls-check">
            <input type="checkbox" required checked={terms} onChange={e => setTerms(e.target.checked)} />
            <span>Jeg accepterer <a href="/handelsbetingelser" target="_blank" rel="noopener" style={{ textDecoration: 'underline' }}>handelsbetingelserne</a></span>
          </label>
        </div>

        <aside className="ls-cart-summary">
          <h2>Din ordre</h2>
          <ul className="ls-checkout-lines">
            {items.map(i => (
              <li key={i.id}>
                <span className="ls-checkout-line-thumb">
                  {i.image
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={i.image} alt="" />
                    : '⚓'}
                  <em>{i.qty}</em>
                </span>
                <span className="ls-checkout-line-name">{i.name}</span>
                <span className="ls-checkout-line-price">{fmtPrice(i.price * i.qty)}</span>
              </li>
            ))}
          </ul>

          <div className="ls-cart-summary-row"><span>Subtotal</span><span>{fmtPrice(total)}</span></div>
          <DealRows applied={applied} fmt={fmtPrice} />
          <div className="ls-cart-summary-row">
            <span>Fragt</span>
            <span>{shipping === 0 ? <span style={{ color: 'var(--stock)' }}>Gratis</span> : fmtPrice(shipping)}</span>
          </div>
          <div className="ls-cart-summary-row total"><span>I alt</span><span>{fmtPrice(orderTotal)}</span></div>
          <p className="ls-checkout-vat">Inkl. moms</p>

          {error && <p className="ls-checkout-error" role="alert">{error}</p>}

          {payment === 'pickup' && needsLogin ? (
            // Login først — formularens påkrævede felter skal ikke stoppe turen til login
            <Link href={LOGIN_HREF} className="ls-checkout-btn">Log ind og bestil →</Link>
          ) : (
          <button type="submit" className="ls-checkout-btn" disabled={busy || !payment}>
            {busy ? 'Opretter ordre…'
              : payment === 'pickup' ? 'Bestil ordre →'
              : payment === 'online' ? 'Gå til betaling →'
              : 'Vælg betaling'}
          </button>
          )}
          {!payment && (
            <p className="ls-checkout-paynote">
              Online betaling åbner snart.{' '}
              Kontakt butikken, hvis du vil bestille nu.
            </p>
          )}
          {payment === 'pickup' && (
            <p className="ls-checkout-paynote">
              {needsLogin && 'Vi sender dig et login-link — din kurv bliver liggende. '}
              Du betaler i butikken, når du henter varerne. Vi sender en mail, når de er klar.
            </p>
          )}
        </aside>
      </form>

      <div style={{ height: 48 }} />
    </>
  )
}
