import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { getStores, type Store } from '@/lib/stores'
import { HelpBox } from '../_help'

export const dynamic = 'force-dynamic'

// Fysiske butikker (migration 082). Kun ejere opretter og ændrer.
// Hovedlageret er LoveSailing.dk's eget lager — ordrer går dertil, når ingen lokal butik dækker kunden.

async function requireOwner() {
  const me = await getCurrentAdmin()
  if (!me || me.role !== 'owner') redirect('/admin')
  return me
}

const str  = (f: FormData, k: string) => String(f.get(k) ?? '').trim() || null
const num  = (f: FormData, k: string, min = 0) => {
  const v = parseFloat(String(f.get(k) ?? '').replace(',', '.'))
  return Number.isFinite(v) ? Math.max(min, v) : 0
}
const coord = (f: FormData, k: string) => {
  const v = parseFloat(String(f.get(k) ?? '').replace(',', '.'))
  return Number.isFinite(v) ? v : null
}
const slugify = (s: string) => s.toLowerCase()
  .replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

// Åbningstider skrives som linjer "Mandag–fredag: 10–17:30" → { "Mandag–fredag": "10–17:30" }
function parseHours(text: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (text ?? '').split('\n')) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}
const hoursText = (h: Record<string, string> | null) => Object.entries(h ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n')

function fields(f: FormData) {
  const lat = coord(f, 'lat'), lng = coord(f, 'lng')
  return {
    name:                       str(f, 'name') ?? '',
    address:                    str(f, 'address'),
    postal_code:                str(f, 'postal_code'),
    city:                       str(f, 'city'),
    lat:                        lat != null && lat >= -90 && lat <= 90 ? lat : null,
    lng:                        lng != null && lng >= -180 && lng <= 180 ? lng : null,
    radius_km:                  num(f, 'radius_km'),
    phone:                      str(f, 'phone'),
    email:                      str(f, 'email'),
    opening_hours:              parseHours(str(f, 'opening_hours')),
    pickup_enabled:             f.get('pickup_enabled') === 'on',
    ships_enabled:              f.get('ships_enabled') === 'on',
    company_name:               str(f, 'company_name'),
    cvr:                        str(f, 'cvr'),
    commission_pct_ship:        Math.min(100, num(f, 'commission_pct_ship')),
    commission_pct_pickup:      Math.min(100, num(f, 'commission_pct_pickup')),
    commission_fixed_per_order: num(f, 'commission_fixed_per_order'),
    commission_fixed_monthly:   num(f, 'commission_fixed_monthly'),
    sort_order:                 Math.round(num(f, 'sort_order')),
    updated_at:                 new Date().toISOString(),
  }
}

async function createStore(formData: FormData) {
  'use server'
  await requireOwner()
  const data = fields(formData)
  if (!data.name) redirect('/admin/butikker?err=navn')
  const { error } = await createServiceClient().from('stores')
    .insert({ ...data, slug: slugify(str(formData, 'slug') ?? data.name) || 'butik', active: true })
  if (error) redirect(`/admin/butikker?err=${error.code === '23505' ? 'slug' : 'db'}`)
  revalidatePath('/admin/butikker')
  redirect('/admin/butikker?ok=oprettet')
}

async function updateStore(formData: FormData) {
  'use server'
  await requireOwner()
  const id = String(formData.get('id') ?? '')
  const data = fields(formData)
  if (!id || !data.name) redirect('/admin/butikker?err=navn')
  const { error } = await createServiceClient().from('stores').update(data).eq('id', id)
  if (error) redirect('/admin/butikker?err=db')
  revalidatePath('/admin/butikker')
  redirect('/admin/butikker?ok=gemt')
}

async function storeAction(formData: FormData) {
  'use server'
  await requireOwner()
  const id = String(formData.get('id') ?? '')
  const action = String(formData.get('action') ?? '')
  const supabase = createServiceClient()
  const { data: s } = await supabase.from('stores').select('is_main').eq('id', id).maybeSingle()
  if (!s) redirect('/admin/butikker?err=db')

  if (action === 'deactivate') {
    if (s.is_main) redirect('/admin/butikker?err=hoved')
    await supabase.from('stores').update({ active: false, updated_at: new Date().toISOString() }).eq('id', id)
  } else if (action === 'activate') {
    await supabase.from('stores').update({ active: true, updated_at: new Date().toISOString() }).eq('id', id)
  } else if (action === 'main') {
    // Ét hovedlager (unikt index) — fjern først det gamle
    await supabase.from('stores').update({ is_main: false }).eq('is_main', true)
    const { error } = await supabase.from('stores').update({ is_main: true, active: true }).eq('id', id)
    if (error) redirect('/admin/butikker?err=db')
  }
  revalidatePath('/admin/butikker')
  redirect('/admin/butikker')
}

const MESSAGES: Record<string, { text: string; ok: boolean }> = {
  'ok:oprettet': { text: '✓ Butik oprettet', ok: true },
  'ok:gemt':     { text: '✓ Gemt', ok: true },
  'err:navn':    { text: 'Butikken skal have et navn', ok: false },
  'err:slug':    { text: 'Der findes allerede en butik med den kortnavn (slug)', ok: false },
  'err:hoved':   { text: 'Hovedlageret kan ikke deaktiveres — gør en anden butik til hovedlager først', ok: false },
  'err:db':      { text: 'Kunne ikke gemme — prøv igen', ok: false },
}

const input = 'w-full px-2.5 py-1.5 text-sm text-gray-900 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500'

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-gray-500 font-medium">
      {label}
      {children}
      {hint && <span className="font-normal text-gray-400">{hint}</span>}
    </label>
  )
}

function StoreForm({ store, action, submit }: { store?: Store; action: (f: FormData) => Promise<void>; submit: string }) {
  return (
    <form action={action} className="space-y-4">
      {store && <input type="hidden" name="id" value={store.id} />}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Field label="Navn"><input name="name" required defaultValue={store?.name} className={input} /></Field>
        {!store && <Field label="Kortnavn (slug)" hint="Bruges i links. Tomt = ud fra navnet"><input name="slug" className={input} /></Field>}
        <Field label="Telefon"><input name="phone" defaultValue={store?.phone ?? ''} className={input} /></Field>
        <Field label="E-mail"><input name="email" type="email" defaultValue={store?.email ?? ''} className={input} /></Field>
        <Field label="Adresse"><input name="address" defaultValue={store?.address ?? ''} className={input} /></Field>
        <Field label="Postnr."><input name="postal_code" defaultValue={store?.postal_code ?? ''} className={input} /></Field>
        <Field label="By"><input name="city" defaultValue={store?.city ?? ''} className={input} /></Field>
        <Field label="Breddegrad (lat)" hint="Fx 56.0361 — højreklik på butikken i Google Maps">
          <input name="lat" inputMode="decimal" defaultValue={store?.lat ?? ''} className={input} />
        </Field>
        <Field label="Længdegrad (lng)" hint="Fx 12.6136">
          <input name="lng" inputMode="decimal" defaultValue={store?.lng ?? ''} className={input} />
        </Field>
        <Field label="Område (km)" hint="Kunder inden for afstanden kan få butikken">
          <input name="radius_km" inputMode="decimal" defaultValue={store?.radius_km ?? 75} className={input} />
        </Field>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Field label="Åbningstider" hint="Én linje pr. dag/periode: Mandag–fredag: 10–17:30">
          <textarea name="opening_hours" rows={4} defaultValue={hoursText(store?.opening_hours ?? null)} className={input} />
        </Field>
        <div className="flex flex-col gap-2 text-sm text-gray-700 pt-5">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="pickup_enabled" defaultChecked={store?.pickup_enabled ?? true} /> Afhentning i butikken
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="ships_enabled" defaultChecked={store?.ships_enabled ?? true} /> Pakker og sender ordrer
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Selskab" hint="Kun hvis butikken er selvstændig"><input name="company_name" defaultValue={store?.company_name ?? ''} className={input} /></Field>
          <Field label="CVR"><input name="cvr" defaultValue={store?.cvr ?? ''} className={input} /></Field>
          <Field label="Rækkefølge"><input name="sort_order" inputMode="numeric" defaultValue={store?.sort_order ?? 0} className={input} /></Field>
        </div>
      </div>

      <fieldset className="border border-gray-200 rounded-md p-3">
        <legend className="px-1 text-xs font-semibold text-gray-600">LoveSailings andel (ekskl. moms — alt kan stå på 0)</legend>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Field label="% af ordre — Send"><input name="commission_pct_ship" inputMode="decimal" defaultValue={store?.commission_pct_ship ?? 0} className={input} /></Field>
          <Field label="% af ordre — Hent"><input name="commission_pct_pickup" inputMode="decimal" defaultValue={store?.commission_pct_pickup ?? 0} className={input} /></Field>
          <Field label="Fast pr. ordre (kr.)"><input name="commission_fixed_per_order" inputMode="decimal" defaultValue={store?.commission_fixed_per_order ?? 0} className={input} /></Field>
          <Field label="Fast pr. måned (kr.)"><input name="commission_fixed_monthly" inputMode="decimal" defaultValue={store?.commission_fixed_monthly ?? 0} className={input} /></Field>
        </div>
        <p className="mt-2 text-xs text-gray-400">Satserne fastfryses på hver ordre, når den oprettes — ændringer gælder kun nye ordrer.</p>
      </fieldset>

      <button className="px-4 py-1.5 text-sm bg-gray-900 text-white rounded-md hover:bg-gray-700 font-medium">{submit}</button>
    </form>
  )
}

export default async function StoresPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  await requireOwner()
  const sp = await searchParams
  const msg = sp.ok ? MESSAGES[`ok:${sp.ok}`] : sp.err ? MESSAGES[`err:${sp.err}`] : null
  const stores = await getStores()

  // Antal varer på lager pr. butik
  // Antal varer på lager pr. butik (count — Supabase giver kun 1000 rækker pr. kald)
  const supabase = createServiceClient()
  const counts = new Map(await Promise.all(stores.map(async s => {
    const { count } = await supabase.from('store_stock').select('store_id', { count: 'exact', head: true })
      .eq('store_id', s.id).gt('quantity', 0)
    return [s.id, count ?? 0] as const
  })))

  return (
    <div className="p-8 max-w-6xl">
      <h2 className="text-2xl font-bold text-gray-900 mb-1">Butikker</h2>
      <HelpBox title="Hvad gør du her?">
        <p>Her opretter du de fysiske butikker. Hver butik har sit eget lager (justeres under Lagerbeholdning) og sine egne ordrer.</p>
        <p className="mt-1"><b>Hovedlageret</b> er LoveSailing.dk&apos;s eget lager: ordrer går dertil, når ingen lokal butik dækker kunden.
          En butik dækker kunder inden for sit <b>område (km)</b> — derfor skal den have koordinater.</p>
        <p className="mt-1"><b>LoveSailings andel</b> sættes pr. butik og fastfryses på ordren. Den bruges i den månedlige afregning.</p>
      </HelpBox>

      {msg && (
        <p className={`my-4 text-sm rounded-lg px-4 py-2 border ${msg.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
          {msg.text}
        </p>
      )}

      {!stores.length && (
        <p className="my-4 text-sm rounded-lg px-4 py-2 border bg-amber-50 border-amber-200 text-amber-800">
          Kør migration 082 og 083 i Supabase for at bruge butikker.
        </p>
      )}

      <div className="space-y-4 mt-6">
        {stores.map(s => (
          <details key={s.id} className={`bg-white rounded-lg border border-gray-200 ${s.active ? '' : 'opacity-60'}`}>
            <summary className="cursor-pointer px-4 py-3 flex items-center gap-3 flex-wrap">
              <span className="font-semibold text-gray-900">{s.name}</span>
              {s.is_main && <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium">Hovedlager</span>}
              {!s.active && <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">Inaktiv</span>}
              {s.lat == null || s.lng == null
                ? <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">Mangler koordinater</span>
                : <span className="text-xs text-gray-400">{s.radius_km} km</span>}
              <span className="text-xs text-gray-500">{[s.address, [s.postal_code, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span>
              <span className="ml-auto text-xs text-gray-500">{counts.get(s.id) ?? 0} varer på lager</span>
            </summary>
            <div className="px-4 pb-4 border-t border-gray-100 pt-4">
              <StoreForm store={s} action={updateStore} submit="Gem" />
              <form action={storeAction} className="mt-3 flex gap-2">
                <input type="hidden" name="id" value={s.id} />
                {!s.is_main && s.active && (
                  <button name="action" value="main" className="px-3 py-1 text-xs border border-gray-300 rounded-md hover:bg-gray-50">Gør til hovedlager</button>
                )}
                {!s.is_main && (s.active
                  ? <button name="action" value="deactivate" className="px-3 py-1 text-xs border border-red-200 text-red-700 rounded-md hover:bg-red-50">Deaktivér</button>
                  : <button name="action" value="activate" className="px-3 py-1 text-xs border border-gray-300 rounded-md hover:bg-gray-50">Aktivér</button>)}
              </form>
            </div>
          </details>
        ))}
      </div>

      {stores.length > 0 && (
        <details className="mt-6 bg-white rounded-lg border border-gray-200">
          <summary className="cursor-pointer px-4 py-3 font-semibold text-gray-900">+ Opret butik</summary>
          <div className="px-4 pb-4 border-t border-gray-100 pt-4">
            <StoreForm action={createStore} submit="Opret butik" />
          </div>
        </details>
      )}
    </div>
  )
}
