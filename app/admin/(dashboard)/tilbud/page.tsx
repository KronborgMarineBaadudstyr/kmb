import Link from 'next/link'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { createServiceClient } from '@/lib/supabase/server'
import { campaignCompliance, type CampaignCompliance } from '@/lib/shop/offers'
import { CreateCampaign } from './_create-campaign'
import { FrontpageBanner, type BannerFields } from './_frontpage-banner'
import { todayDk } from '@/lib/shop/offers'
import { getStores } from '@/lib/stores'

export const dynamic = 'force-dynamic'

// Overblik: hvilke tilbud vises i shoppen, og hvorfor ikke? Reglerne står i lib/shop/offers.ts.
const kr = (n: number | null) => n == null ? '–' : n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr'
const dato = (d: string | null) => d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'
const rabat = (c: CampaignCompliance) => c.discount_type === 'percentage' ? `${c.discount_value ?? 0} %`
  : c.discount_type === 'fixed_amount' ? `${kr(c.discount_value)} rabat` : c.discount_type === 'fixed_price' ? `fast pris ${kr(c.discount_value)}` : c.discount_type
const STATE: Record<CampaignCompliance['state'], string> = {
  aktiv: 'bg-green-100 text-green-800', kommende: 'bg-blue-100 text-blue-800', kladde: 'bg-gray-100 text-gray-600', afsluttet: 'bg-gray-100 text-gray-500',
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

// Datoer og status på en kampagne (Prissætning opretter dem som kladde)
async function saveCampaign(formData: FormData) {
  'use server'
  if (!(await getCurrentAdmin())) throw new Error('Ikke logget ind')
  const id = String(formData.get('id') ?? '')
  const start = String(formData.get('start_date') ?? ''), end = String(formData.get('end_date') ?? '')
  const status = String(formData.get('status') ?? '')
  if (!['draft', 'active', 'ended'].includes(status)) throw new Error('Ugyldig status')
  if ((start && !DATE.test(start)) || (end && !DATE.test(end))) throw new Error('Ugyldig dato')
  let fejl = ''
  const kind = String(formData.get('kind') ?? 'individual')
  if (status === 'active' && kind === 'individual' && (!start || !end)) fejl = 'Et aktivt tilbud skal have både start- og slutdato'
  // Butikkens restsalg kører til udsolgt — slutdato er valgfri (et tilbud uden slutdato vises aldrig på LoveSailing.dk)
  else if (status === 'active' && kind === 'store_sale' && !start) fejl = 'Et aktivt restsalg skal have en startdato'
  else if (start && end && end < start) fejl = 'Slutdatoen ligger før startdatoen'
  if (fejl) redirect(`/admin/tilbud?fejl=${encodeURIComponent(fejl)}`)
  // Sæt fra den gamle Bundler-side styres af is_active (og starts_at/ends_at)
  const update = kind === 'bundle'
    ? { start_date: start || null, end_date: end || null, starts_at: start || null, ends_at: end ? `${end}T23:59:59` : null, is_active: status === 'active', status, updated_at: new Date().toISOString() }
    : { start_date: start || null, end_date: end || null, status, updated_at: new Date().toISOString() }
  const { error } = await createServiceClient().from('campaigns').update(update).eq('id', id)
  if (error) redirect(`/admin/tilbud?fejl=${encodeURIComponent(error.message)}`)
  revalidatePath('/admin/tilbud')
  redirect('/admin/tilbud?gemt=1')
}

type DealCampaign = { id: string; name: string; type: string | null; record_type: string | null; status: string; is_active: boolean | null
  discount_type: string | null; discount_value: number | null; discount_pct: number | null
  bundle_qty: number | null; kit_price: number | null; start_date: string | null; end_date: string | null
  starts_at: string | null; ends_at: string | null; campaign_products: { product_id: string }[] }

export default async function OffersPage({ searchParams }: { searchParams: Promise<{ fejl?: string; gemt?: string }> }) {
  const sp = await searchParams
  const [campaigns, { data: dealRows }, bannerRes, stores] = await Promise.all([
    campaignCompliance(),
    createServiceClient().from('campaigns')
      .select('id, name, type, record_type, status, is_active, discount_type, discount_value, discount_pct, bundle_qty, kit_price, start_date, end_date, starts_at, ends_at, campaign_products ( product_id )')
      .or('type.in.(bundle_qty,bundle_kit),record_type.eq.bundle').order('created_at', { ascending: false }).limit(50),
    // Forsidens banner (migration 080) — læses for sig, så siden virker uden migrationen
    createServiceClient().from('campaigns').select('id, show_on_frontpage, banner_text, banner_image_url').limit(1000),
    getStores({ activeOnly: true }),
  ])
  const storeName = new Map(stores.map(s => [s.id, s.name]))
  const bannerMissing = !!bannerRes.error
  const banners = new Map(((bannerRes.data ?? []) as ({ id: string } & BannerFields)[]).map(b => [b.id, b]))
  const bannerOf = (id: string): BannerFields => banners.get(id) ?? { show_on_frontpage: false, banner_text: null, banner_image_url: null }
  const today = todayDk()
  // Sæt fra den gamle Bundler-side vises som sæt; deres status er is_active
  const deals = ((dealRows ?? []) as DealCampaign[]).map(d => d.record_type === 'bundle' ? {
    ...d, type: 'bundle_kit', kind: 'bundle', status: d.is_active === false ? 'draft' : 'active',
    discount_value: d.discount_value ?? d.discount_pct,
    start_date: d.start_date ?? d.starts_at?.slice(0, 10) ?? null, end_date: d.end_date ?? d.ends_at?.slice(0, 10) ?? null,
  } : { ...d, kind: d.type ?? '' })

  return (
    <div className="p-8 max-w-6xl space-y-5">
      <div>
        <h2 className="text-2xl font-bold text-gray-900 mb-1">Tilbud &amp; kampagner</h2>
        <p className="text-sm text-gray-500 max-w-3xl">
          Her oprettes og styres alle kampagner: tilbud (nedsat pris i en periode), mængderabat og sæt. De vises i shoppen med
          førpris, &quot;Spar&quot; og slutdato — men kun når reglerne for prismarkedsføring er opfyldt. Ellers vises varen til normalpris, og grunden står her.
        </p>
      </div>

      <details className="text-sm bg-blue-50 border border-blue-100 rounded-lg px-4 py-2 leading-relaxed">
        <summary className="cursor-pointer font-medium text-blue-800">Reglerne (Forbrugerombudsmandens retningslinjer for prismarkedsføring, 2022)</summary>
        <ul className="text-blue-800 mt-2 space-y-1 list-disc pl-5">
          <li><strong>Førpris</strong> = laveste pris i de 30 dage før tilbuddet starter — beregnes automatisk fra prishistorikken.</li>
          <li><strong>Normalprisen</strong> skal have gjaldt i mindst 30 dage i træk lige før start. Et tidligere tilbud eller en prisændring starter tællingen forfra.</li>
          <li><strong>Varighed:</strong> højst halvdelen af den periode, normalprisen har gjaldt (30 dage → maks 15 dages tilbud, 60 dage → maks 30). Shoppen viser altid &quot;Tilbud t.o.m. dato&quot;, så tilbud over 10 dage er tilladt inden for den grænse.</li>
          <li><strong>Kampagnen skal have start- og slutdato</strong> og status Aktiv. Tilbudsprisen skal være lavere end førprisen.</li>
          <li>Varer med varianter: brug procent- eller kronerabat (en fast pris ville give alle udgaver samme pris).</li>
          <li>Efter tilbuddet kan varen først komme på tilbud igen, når normalprisen har gjaldt i 30 dage.</li>
        </ul>
      </details>

      <CreateCampaign stores={stores.map(s => ({ id: s.id, name: s.name }))} />

      {bannerMissing && (
        <div className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-4 py-2">
          Kør migration <code>080_frontpage_banners.sql</code> i Supabase for at kunne vise kampagner på forsiden (flueben &quot;Vis på forsiden&quot;).
        </div>
      )}
      {sp.fejl && <div className="text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-2">{sp.fejl}</div>}
      {sp.gemt && <div className="text-sm bg-green-50 border border-green-200 text-green-800 rounded-lg px-4 py-2">Kampagnen er gemt — se herunder, om varerne vises.</div>}

      {campaigns.length === 0 && <p className="text-sm text-gray-500">Ingen kampagner med rabat på enkelte varer de seneste 30 dage.</p>}

      {campaigns.map(c => {
        const shown = c.rows.filter(r => r.ok_count > 0).length
        return (
          <section key={c.id} className="bg-white border border-gray-200 rounded-lg">
            <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h3 className="font-semibold text-gray-900">{c.name}</h3>
              {c.store_id && <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-800">Restsalg i {storeName.get(c.store_id) ?? 'butik'}</span>}
              <span className={`text-xs px-2 py-0.5 rounded ${STATE[c.state]}`}>{c.state}</span>
              <span className="text-sm text-gray-600">{rabat(c)}</span>
              <span className="text-sm text-gray-600">{dato(c.start_date)} – {dato(c.end_date)}{c.days ? ` (${c.days} dage)` : ''}</span>
              <span className="text-sm text-gray-500 ml-auto">{shown} af {c.rows.length} varer vises med tilbud</span>
            </div>
            <form action={saveCampaign} className="px-4 py-2 border-b border-gray-100 bg-gray-50 flex flex-wrap items-end gap-3 text-sm">
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="kind" value={c.store_id ? 'store_sale' : 'individual'} />
              <label className="flex flex-col text-xs text-gray-500">Start
                <input type="date" name="start_date" defaultValue={c.start_date ?? ''} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900" />
              </label>
              <label className="flex flex-col text-xs text-gray-500">{c.store_id ? "Slut (valgfri — restsalg kører til udsolgt)" : <>Slut (vises som &quot;Tilbud t.o.m.&quot;)</>}
                <input type="date" name="end_date" defaultValue={c.end_date ?? ''} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900" />
              </label>
              <label className="flex flex-col text-xs text-gray-500">Status
                <select name="status" defaultValue={c.status} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900">
                  <option value="draft">Kladde (vises ikke)</option>
                  <option value="active">Aktiv (vises i perioden)</option>
                  <option value="ended">Afsluttet</option>
                </select>
              </label>
              <button className="px-3 py-1.5 bg-gray-900 text-white rounded-md text-sm">Gem</button>
            </form>
            {!bannerMissing && !c.store_id && <FrontpageBanner id={c.id} initial={bannerOf(c.id)} live={c.state === 'aktiv' && shown > 0} />}
            {c.rows.length > 0 && (
              <table className="w-full text-sm">
                <thead className="text-xs text-gray-500 text-left bg-gray-50">
                  <tr>
                    <th className="px-4 py-2">Vare</th>
                    <th className="px-3 py-2 text-right">Normalpris</th>
                    <th className="px-3 py-2 text-right">Førpris</th>
                    <th className="px-3 py-2 text-right">Tilbudspris</th>
                    <th className="px-3 py-2 text-right" title="Dage normalprisen har gjaldt før start / længste tilladte tilbud">Normalpris / maks</th>
                    <th className="px-4 py-2">I shoppen</th>
                  </tr>
                </thead>
                <tbody>
                  {c.rows.map(r => {
                    const all = r.ok_count > 0 && r.ok_count === Math.max(1, r.variants)
                    return (
                      <tr key={r.product_id} className="border-t border-gray-100 align-top">
                        <td className="px-4 py-2">
                          <Link href={`/admin/products/${r.product_id}`} className="text-blue-700 hover:underline">{r.name}</Link>
                          <span className="block text-xs text-gray-400">{r.sku}{r.variants ? ` · ${r.variants} udgaver` : ''}</span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{kr(r.normal)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{kr(r.before)}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-medium">{kr(r.price)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-600">{r.normal_days} / {r.max_days} dage</td>
                        <td className="px-4 py-2">
                          {all
                            ? <span className="text-green-700">✓ Vises{c.state !== 'aktiv' ? ' i perioden' : ''}</span>
                            : r.ok_count > 0
                              ? <span className="text-amber-700">Vises for {r.ok_count} af {r.variants} udgaver</span>
                              : <span className="text-red-700">Vises ikke</span>}
                          {r.reasons.length > 0 && (
                            <ul className="text-xs text-gray-600 mt-0.5 space-y-0.5">{r.reasons.map(x => <li key={x}>• {x}</li>)}</ul>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </section>
        )
      })}

      <div className="pt-4 border-t border-gray-200">
        <h3 className="text-lg font-semibold text-gray-900">Sæt og mængderabat</h3>
        <p className="text-sm text-gray-500 max-w-3xl mt-1">
          Mængderabat (køb mindst N stk.) og sæt (alle varerne samlet) vises på produktsiden og trækkes automatisk i kurven,
          når kampagnen er <strong>Aktiv</strong> og inden for datoerne (slutdato er valgfri). &quot;Spar&quot; og &quot;normalt X kr.&quot; vises kun, når varernes
          enkeltpriser har gjaldt i mindst 30 dage (retningslinjerne pkt. 8–9).
        </p>
      </div>
      {deals.length === 0 && <p className="text-sm text-gray-500">Ingen sæt- eller mængdekampagner.</p>}
      {deals.map(d => (
        <section key={d.id} className="bg-white border border-gray-200 rounded-lg">
          <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h4 className="font-semibold text-gray-900">{d.name}</h4>
            <span className="text-sm text-gray-600">
              {d.type === 'bundle_qty'
                ? `Mængderabat: ${d.bundle_qty ?? '?'}+ stk. → ${d.discount_type === 'percentage' ? `${d.discount_value} %` : d.discount_type === 'fixed_price' ? `stykpris ${kr(d.discount_value)}` : `${kr(d.discount_value)} pr. stk.`}`
                : `Sæt: ${d.kit_price ? `samlet ${kr(d.kit_price)}` : `${d.discount_value ?? 0} % af summen`}`}
            </span>
            <span className="text-sm text-gray-500">{d.campaign_products.length} varer</span>
            {d.type === 'bundle_kit' && d.campaign_products.length < 2 && <span className="text-sm text-red-700">Et sæt skal have mindst 2 varer</span>}
            {d.type === 'bundle_qty' && !(Number(d.bundle_qty) > 1) && <span className="text-sm text-red-700">Mindsteantal mangler</span>}
          </div>
          <form action={saveCampaign} className="px-4 py-2 bg-gray-50 flex flex-wrap items-end gap-3 text-sm">
            <input type="hidden" name="id" value={d.id} />
            <input type="hidden" name="kind" value={d.kind} />
            <label className="flex flex-col text-xs text-gray-500">Start
              <input type="date" name="start_date" defaultValue={d.start_date ?? ''} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900" />
            </label>
            <label className="flex flex-col text-xs text-gray-500">Slut (valgfri)
              <input type="date" name="end_date" defaultValue={d.end_date ?? ''} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900" />
            </label>
            <label className="flex flex-col text-xs text-gray-500">Status
              <select name="status" defaultValue={d.status} className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900">
                <option value="draft">Kladde (vises ikke)</option>
                <option value="active">Aktiv</option>
                <option value="ended">Afsluttet</option>
              </select>
            </label>
            <button className="px-3 py-1.5 bg-gray-900 text-white rounded-md text-sm">Gem</button>
          </form>
          {!bannerMissing && <FrontpageBanner id={d.id} initial={bannerOf(d.id)}
            live={d.status === 'active' && !!d.start_date && d.start_date <= today && (!d.end_date || d.end_date >= today) && d.campaign_products.length > 0} />}
        </section>
      ))}
    </div>
  )
}
