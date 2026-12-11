'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

// Opret tilbud, mængderabat eller sæt — det ene sted kampagner laves (afløser Prissætning og Bundler & Kampagner).
// Reglerne for hvornår det vises i shoppen står i lib/shop/offers.ts og lib/shop/deals.ts og vises på siden bagefter.
type Kind = 'individual' | 'bundle_qty' | 'bundle_kit'
type DiscountType = 'percentage' | 'fixed_amount' | 'fixed_price'
type P = { id: string; name: string; internal_sku: string | null; sales_price: number | null; variant_count?: number }

const KINDS: [Kind, string, string][] = [
  ['individual', 'Tilbud', 'Nedsat pris på de valgte varer i en periode (førpris vises)'],
  ['bundle_qty', 'Mængderabat', 'Rabat når kunden køber mindst et antal af samme vare'],
  ['bundle_kit', 'Sæt', 'Samlet pris når kunden køber alle de valgte varer'],
]
const kr = (n: number | null) => n == null ? '–' : n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr'

// stores: fysiske butikker (migration 090). En butik kan kun køre restsalg (tilbud) på sit eget lager —
// vist og solgt kun i butikkens udgave af shoppen (lib/shop/store-context.ts), uden slutdato.
export function CreateCampaign({ stores = [] }: { stores?: { id: string; name: string }[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>('individual')
  const [name, setName] = useState('')
  const [dType, setDType] = useState<DiscountType>('percentage')
  const [value, setValue] = useState('')
  const [minQty, setMinQty] = useState('3')
  const [kitPrice, setKitPrice] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [active, setActive] = useState(true)
  const [storeId, setStoreId] = useState('')
  const storeSale = kind === 'individual' && !!storeId
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<P[]>([])
  const [picked, setPicked] = useState<P[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return }
    const t = setTimeout(() => {
      fetch(`/api/products?search=${encodeURIComponent(q.trim())}&per_page=15`).then(r => r.json())
        .then(j => setHits((j.data ?? []) as P[])).catch(() => setHits([]))
    }, 300)
    return () => clearTimeout(t)
  }, [q])

  const sum = picked.reduce((s, p) => s + (p.sales_price ?? 0), 0)

  async function create() {
    setMsg(null)
    if (!name.trim()) return setMsg('Giv kampagnen et navn')
    if (!picked.length) return setMsg('Vælg mindst én vare')
    if (kind === 'bundle_kit' && picked.length < 2) return setMsg('Et sæt skal have mindst 2 varer')
    if (storeSale && !start) return setMsg('Restsalget skal have en startdato')
    if (kind === 'individual' && !storeSale && (!start || !end)) return setMsg('Et tilbud skal have start- og slutdato (slutdatoen vises i shoppen)')
    if (kind !== 'bundle_kit' && !(Number(value) > 0)) return setMsg('Angiv rabatten')
    if (kind === 'bundle_kit' && !(Number(kitPrice) > 0) && !(Number(value) > 0)) return setMsg('Angiv sætpris eller procent')
    setBusy(true)
    const body = {
      name: name.trim(), type: kind, status: active ? 'active' : 'draft',
      discount_type: kind === 'bundle_kit' ? (Number(kitPrice) > 0 ? null : 'percentage') : dType,
      discount_value: kind === 'bundle_kit' ? (Number(kitPrice) > 0 ? null : Number(value)) : Number(value),
      bundle_qty: kind === 'bundle_qty' ? Number(minQty) : undefined,
      kit_price: kind === 'bundle_kit' && Number(kitPrice) > 0 ? Number(kitPrice) : undefined,
      start_date: start || undefined, end_date: end || undefined,
      products: picked.map(p => ({ product_id: p.id, sales_price: p.sales_price ?? 0 })),
      ...(storeSale ? { store_id: storeId } : {}),
    }
    const r = await fetch('/api/campaigns', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok || j.error) return setMsg(`Fejl: ${j.error ?? r.status}`)
    setOpen(false); setName(''); setPicked([]); setValue(''); setKitPrice(''); setQ('')
    router.refresh()
  }

  if (!open) return (
    <button onClick={() => setOpen(true)} className="px-4 py-2 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700">+ Opret tilbud, mængderabat eller sæt</button>
  )

  const input = 'mt-0.5 px-2 py-1.5 border border-gray-300 rounded text-sm text-gray-900'
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap gap-2">
        {KINDS.map(([k, label, help]) => (
          <button key={k} onClick={() => setKind(k)} title={help}
            className={`px-3 py-2 rounded-md border text-sm text-left ${kind === k ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 hover:bg-gray-50'}`}>
            <span className="font-medium">{label}</span><span className={`block text-xs ${kind === k ? 'text-gray-300' : 'text-gray-500'}`}>{help}</span>
          </button>
        ))}
      </div>

      {kind === 'individual' && stores.length > 0 && (
        <div className="flex flex-wrap gap-3 items-end text-sm">
          <label className="flex flex-col text-xs text-gray-500">Gælder
            <select value={storeId} onChange={e => setStoreId(e.target.value)} className={input}>
              <option value="">LoveSailing.dk (alle)</option>
              {stores.map(s => <option key={s.id} value={s.id}>Restsalg i {s.name}</option>)}
            </select>
          </label>
          {storeSale && (
            <p className="text-xs text-gray-500 pb-2 max-w-xl">
              Butikkens eget restsalg: vises kun på butikkens side og i butikkens udgave af shoppen, kun så længe butikken har varen
              på ledigt lager, og uden slutdato. Førprisen og 30-dagesreglen gælder stadig. Ordrer med restsalgsprisen går altid til butikken.
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-3 items-end text-sm">
        <label className="flex flex-col text-xs text-gray-500 min-w-[220px] flex-1">Navn (vises i shoppen)
          <input value={name} onChange={e => setName(e.target.value)} className={input} placeholder={kind === 'bundle_kit' ? 'Fx Fortøjningssæt' : 'Fx Julekampagne'} />
        </label>
        {kind === 'bundle_qty' && (
          <label className="flex flex-col text-xs text-gray-500">Mindst antal
            <input type="number" min={2} value={minQty} onChange={e => setMinQty(e.target.value)} className={`${input} w-24`} />
          </label>
        )}
        {kind !== 'bundle_kit' ? (
          <>
            <label className="flex flex-col text-xs text-gray-500">Rabat
              <select value={dType} onChange={e => setDType(e.target.value as DiscountType)} className={input}>
                <option value="percentage">% af prisen</option>
                <option value="fixed_amount">kr. rabat {kind === 'bundle_qty' ? 'pr. stk.' : ''}</option>
                <option value="fixed_price">fast {kind === 'bundle_qty' ? 'stykpris' : 'pris'} (kun varer uden varianter)</option>
              </select>
            </label>
            <label className="flex flex-col text-xs text-gray-500">{dType === 'percentage' ? 'Procent' : 'Kroner'}
              <input type="number" min={0} step="0.01" value={value} onChange={e => setValue(e.target.value)} className={`${input} w-28`} />
            </label>
          </>
        ) : (
          <>
            <label className="flex flex-col text-xs text-gray-500">Samlet sætpris (kr.)
              <input type="number" min={0} step="0.01" value={kitPrice} onChange={e => setKitPrice(e.target.value)} className={`${input} w-32`} placeholder={sum ? `normalt ${kr(sum)}` : ''} />
            </label>
            <label className="flex flex-col text-xs text-gray-500">… eller % af summen
              <input type="number" min={0} max={99} value={value} onChange={e => setValue(e.target.value)} className={`${input} w-24`} />
            </label>
          </>
        )}
        <label className="flex flex-col text-xs text-gray-500">Start
          <input type="date" value={start} onChange={e => setStart(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col text-xs text-gray-500">Slut{kind === 'individual' && !storeSale ? '' : ' (valgfri)'}
          <input type="date" value={end} onChange={e => setEnd(e.target.value)} className={input} />
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700 pb-1.5">
          <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Aktiv (vises i perioden)
        </label>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <label className="flex flex-col text-xs text-gray-500">Find varer (navn, varenr., EAN)
            <input type="search" value={q} onChange={e => setQ(e.target.value)} className={input} />
          </label>
          <ul className="mt-1 max-h-56 overflow-y-auto divide-y divide-gray-100 text-sm">
            {hits.filter(h => !picked.some(p => p.id === h.id)).map(h => (
              <li key={h.id}>
                <button onClick={() => setPicked(ps => [...ps, h])} className="w-full text-left px-2 py-1.5 hover:bg-gray-50 flex justify-between gap-3">
                  <span>{h.name}<span className="block text-xs text-gray-400">{h.internal_sku}{h.variant_count ? ` · ${h.variant_count} udgaver` : ''}</span></span>
                  <span className="text-gray-600 whitespace-nowrap">{kr(h.sales_price)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="text-xs text-gray-500">Valgte varer ({picked.length}){kind === 'bundle_kit' && picked.length > 0 ? ` · samlet normalpris ${kr(sum)}` : ''}</div>
          <ul className="mt-1 divide-y divide-gray-100 text-sm">
            {picked.map(p => (
              <li key={p.id} className="flex justify-between gap-3 px-2 py-1.5">
                <span>{p.name}</span>
                <span className="flex items-center gap-3 whitespace-nowrap text-gray-600">{kr(p.sales_price)}
                  <button onClick={() => setPicked(ps => ps.filter(x => x.id !== p.id))} className="text-red-600 hover:underline text-xs">Fjern</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {msg && <p className="text-sm text-red-700">{msg}</p>}
      <div className="flex gap-2">
        <button onClick={create} disabled={busy} className="px-4 py-2 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700 disabled:opacity-40">{busy ? 'Opretter…' : 'Opret'}</button>
        <button onClick={() => setOpen(false)} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Annullér</button>
      </div>
      <p className="text-xs text-gray-500">Efter oprettelse ser du herunder, om hver vare vises i shoppen — og hvorfor ikke, hvis reglerne for prismarkedsføring ikke er opfyldt.</p>
    </section>
  )
}
