'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

type Hit = { id: string; name: string; sku: string; stock: number; variants: { id: string; label: string; sku: string; stock: number }[] }

// "Bestil til lager": find en vare, vælg evt. variant og antal → kommer på indkøbslisten under leverandøren
export function StockRequestForm({ initialQuery = '', enabled }: { initialQuery?: string; enabled: boolean }) {
  const router = useRouter()
  const [q, setQ] = useState(initialQuery)
  const [hits, setHits] = useState<Hit[]>([])
  const [searching, setSearching] = useState(false)
  const [pick, setPick] = useState<Hit | null>(null)
  const [variant, setVariant] = useState('')
  const [qty, setQty] = useState('1')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (pick || q.trim().length < 2) { setHits([]); return }
    const t = setTimeout(async () => {
      setSearching(true)
      const r = await fetch(`/api/stock-requests/search?q=${encodeURIComponent(q.trim())}`)
      const j = await r.json().catch(() => ({}))
      setSearching(false)
      setHits(Array.isArray(j.data) ? j.data : [])
    }, 300)
    return () => clearTimeout(t)
  }, [q, pick])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!pick) return
    if (pick.variants.length && !variant) { setMsg({ ok: false, text: 'Vælg variant' }); return }
    setBusy(true); setMsg(null)
    const r = await fetch('/api/stock-requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: pick.id, variant_id: variant || null, qty: Number(qty), note }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg({ ok: false, text: j.error ?? 'Kunne ikke tilføje' }); return }
    setMsg({ ok: true, text: `${qty} stk ${pick.name} er sat på indkøbslisten` })
    setPick(null); setQ(''); setVariant(''); setQty('1'); setNote('')
    router.refresh()
  }

  if (!enabled) {
    return <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2">
      Kør migration <code>081_stock_requests.sql</code> i Supabase for at kunne bestille varer hjem til eget lager.</p>
  }

  return (
    <form onSubmit={submit} className="bg-white border border-gray-200 rounded-lg p-4 text-sm space-y-3">
      <div>
        <h3 className="font-semibold text-gray-900">Bestil til eget lager</h3>
        <p className="text-xs text-gray-500">Varer, butikken selv vil have hjem (ikke til en kundeordre). De kommer på listen herunder hos
          leverandøren — foretrukken eller billigst, ligesom kundeordrernes varer — og lægges på eget lager, når du trykker &quot;Modtaget&quot;.</p>
      </div>
      {!pick ? (
        <div className="relative max-w-xl">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Søg vare: navn, varenr., EAN, leverandørens varenr. …"
            className="w-full border border-gray-300 rounded-md px-3 py-2" />
          {searching && <span className="absolute right-3 top-2.5 text-xs text-gray-400">Søger…</span>}
          {hits.length > 0 && (
            <ul className="absolute z-10 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-80 overflow-auto">
              {hits.map(h => (
                <li key={h.id}>
                  <button type="button" onClick={() => { setPick(h); setVariant(h.variants.length === 1 ? h.variants[0].id : '') }}
                    className="w-full text-left px-3 py-2 hover:bg-gray-50">
                    <span className="text-gray-900">{h.name}</span>
                    <span className="block text-xs text-gray-400 font-mono">{h.sku} · eget lager {h.stock}{h.variants.length ? ` · ${h.variants.length} varianter` : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!searching && q.trim().length >= 2 && hits.length === 0 && <p className="text-xs text-gray-400 mt-1">Ingen varer fundet</p>}
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <div className="text-xs text-gray-500">Vare</div>
            <div className="text-gray-900 font-medium">{pick.name} <button type="button" onClick={() => setPick(null)} className="ml-1 text-xs text-blue-600 hover:underline">skift</button></div>
            <div className="text-xs text-gray-400 font-mono">{pick.sku}{!pick.variants.length && ` · eget lager ${pick.stock}`}</div>
          </div>
          {pick.variants.length > 0 && (
            <label className="flex flex-col text-xs text-gray-500">Variant
              <select value={variant} onChange={e => setVariant(e.target.value)} className="mt-0.5 border border-gray-300 rounded-md px-2 py-1.5 text-sm text-gray-900 max-w-xs">
                <option value="">Vælg …</option>
                {pick.variants.map(v => <option key={v.id} value={v.id}>{v.label} (lager {v.stock})</option>)}
              </select>
            </label>
          )}
          <label className="flex flex-col text-xs text-gray-500">Antal
            <input type="number" min={1} max={10000} value={qty} onChange={e => setQty(e.target.value)} className="mt-0.5 w-20 border border-gray-300 rounded-md px-2 py-1.5 text-sm text-gray-900" />
          </label>
          <label className="flex flex-col text-xs text-gray-500 flex-1 min-w-[180px]">Note (valgfri)
            <input value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="fx til sæsonstart" className="mt-0.5 border border-gray-300 rounded-md px-2 py-1.5 text-sm text-gray-900" />
          </label>
          <button disabled={busy} className="px-3 py-1.5 bg-gray-900 text-white rounded-md font-medium disabled:opacity-50">{busy ? 'Tilføjer…' : 'Sæt på indkøbslisten'}</button>
        </div>
      )}
      {msg && <p className={`text-xs ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.ok ? '✓ ' : ''}{msg.text}</p>}
    </form>
  )
}
