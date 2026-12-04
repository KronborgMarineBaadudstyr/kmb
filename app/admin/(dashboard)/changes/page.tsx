'use client'

import { useEffect, useState, useCallback } from 'react'
import { ImportFlow } from '../_import-flow'
import { HelpBox } from '../_help'
import Link from 'next/link'

type ChangeType = 'price_changed' | 'new_product' | 'discontinued'

type ChangeRow = {
  id:                   string
  change_type:          ChangeType
  supplier_sku:         string
  product_name:         string | null
  seen_at:              string
  old_purchase_price:   number | null
  new_purchase_price:   number | null
  old_recommended_price: number | null
  new_recommended_price: number | null
  notes:                string | null
  product_id:           string | null
  staging_id:           string | null
  suppliers:            { id: string; name: string } | null
  products?:            { sales_price: number | null } | null   // vores nuværende salgspris
  // Migration 066 — hvad ændringen gjorde ved vores salgspris
  variant_id?:          string | null
  our_price_old?:       number | null
  our_price_new?:       number | null
  price_action?:        PriceAction | null
}

type PriceAction = 'followed' | 'own_price' | 'not_primary' | 'no_price' | 'inherits' | 'applied'

const kr = (n: number) => `${n.toLocaleString('da-DK')} kr`

type Supplier = { id: string; name: string }

const CHANGE_LABELS: Record<ChangeType, { label: string; color: string; icon: string }> = {
  price_changed: { label: 'Prisændring',    color: 'bg-yellow-50 text-yellow-800 border-yellow-200',  icon: '💰' },
  new_product:   { label: 'Nyt produkt',    color: 'bg-green-50 text-green-800 border-green-200',     icon: '✨' },
  discontinued:  { label: 'Udgået',         color: 'bg-red-50 text-red-800 border-red-200',           icon: '🚫' },
}

function PriceDiff({ oldVal, newVal }: { oldVal: number | null; newVal: number | null }) {
  if (oldVal == null && newVal == null) return <span className="text-gray-300">—</span>
  if (oldVal == null) return <span className="text-green-600 font-medium">{kr(newVal!)}</span>
  if (newVal == null) return <span className="text-gray-500">{kr(oldVal)}</span>
  if (oldVal === newVal) return <span className="text-gray-400" title="Uændret">{kr(newVal)}</span>

  const pct = ((newVal - oldVal) / oldVal) * 100
  const up  = newVal > oldVal
  return (
    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
      <span className="text-gray-400 line-through text-xs">{oldVal.toLocaleString('da-DK')}</span>
      <span className="text-gray-300">→</span>
      <span className={`font-medium ${up ? 'text-red-600' : 'text-green-600'}`}>{kr(newVal)}</span>
      <span className={`text-xs px-1 py-0.5 rounded w-14 text-right ${up ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-600'}`}>
        {up ? '+' : ''}{pct.toFixed(1)}%
      </span>
    </div>
  )
}

// Hvad leverandørens prisændring gjorde ved vores salgspris (trigger fra migration 066)
function OurPrice({ row, onApply, applying }: { row: ChangeRow; onApply: (row: ChangeRow) => void; applying: boolean }) {
  if (!row.product_id) return <span className="text-xs text-gray-400">Ikke oprettet hos os</span>
  const current = row.our_price_new ?? row.products?.sales_price ?? null
  const newVejl = row.new_recommended_price
  const canApply = newVejl != null && newVejl > 0 && current !== newVejl
  const applyBtn = canApply && (
    <button onClick={() => onApply(row)} disabled={applying}
      className="mt-1 text-xs text-blue-600 hover:underline disabled:opacity-40">
      {applying ? 'Gemmer…' : `Brug ${kr(newVejl!)}`}
    </button>
  )
  switch (row.price_action) {
    case 'followed':
      return <div><PriceDiff oldVal={row.our_price_old ?? null} newVal={row.our_price_new ?? null} /><div className="text-xs text-gray-400 mt-0.5">Fulgte vejl. pris</div></div>
    case 'applied':
      return <div><PriceDiff oldVal={row.our_price_old ?? null} newVal={row.our_price_new ?? null} /><div className="text-xs text-gray-400 mt-0.5">Ny pris brugt</div></div>
    case 'own_price':
      return <div><span className="text-gray-700">{current != null ? kr(current) : '—'}</span><div className="text-xs text-gray-400 mt-0.5">Egen pris — ikke ændret</div>{applyBtn}</div>
    case 'not_primary':
      return <div><span className="text-gray-700">{current != null ? kr(current) : '—'}</span><div className="text-xs text-gray-400 mt-0.5">Anden leverandør er foretrukken</div>{applyBtn}</div>
    case 'no_price':
      return <Link href="/admin/pricing" className="text-xs text-orange-600 hover:underline">Ingen salgspris — sæt pris →</Link>
    case 'inherits':
      return <span className="text-xs text-gray-400">Varianten bruger produktets pris</span>
    default:
      // Kun indkøbsprisen er ændret (eller ændringen er fra før migration 066)
      return <div><span className="text-gray-700">{current != null ? kr(current) : '—'}</span>{row.price_action === undefined && applyBtn}</div>
  }
}

export default function ChangesPage() {
  const [rows,        setRows]        = useState<ChangeRow[]>([])
  const [total,       setTotal]       = useState(0)
  const [totalPages,  setTotalPages]  = useState(1)
  const [loading,     setLoading]     = useState(true)
  const [suppliers,   setSuppliers]   = useState<Supplier[]>([])
  const [supplierId,  setSupplierId]  = useState('')
  const [changeType,  setChangeType]  = useState<ChangeType | ''>('')
  const [days,        setDays]        = useState(7)
  const [page,        setPage]        = useState(1)
  const [detecting,   setDetecting]   = useState(false)
  const [detectMsg,   setDetectMsg]   = useState<string | null>(null)
  const [applying,    setApplying]    = useState<string | null>(null)

  async function applyPrice(row: ChangeRow) {
    if (!row.new_recommended_price) return
    if (!confirm(`Sæt salgsprisen på "${row.product_name ?? row.supplier_sku}" til ${kr(row.new_recommended_price)}?`)) return
    setApplying(row.id)
    const res = await fetch(`/api/import-changes/${row.id}/apply`, { method: 'POST' })
    const j = await res.json().catch(() => ({}))
    setApplying(null)
    if (!res.ok) { alert(j.error ?? 'Kunne ikke gemme prisen'); return }
    load()
  }

  // Summary counts
  const [summary, setSummary] = useState<{ price_changed: number; new_product: number; discontinued: number } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const params = new URLSearchParams({ days: String(days), page: String(page), per_page: '50' })
    if (supplierId) params.set('supplier_id', supplierId)
    if (changeType) params.set('change_type', changeType)
    const res  = await fetch(`/api/import-changes?${params}`)
    const json = await res.json()
    setRows(json.data ?? [])
    setTotal(json.total ?? 0)
    setTotalPages(json.total_pages ?? 1)
    setLoading(false)
  }, [supplierId, changeType, days, page])

  // Load summary counts (all types)
  async function loadSummary() {
    const base = new URLSearchParams({ days: String(days), per_page: '1' })
    if (supplierId) base.set('supplier_id', supplierId)
    const [p, n, d] = await Promise.all([
      fetch(`/api/import-changes?${base}&change_type=price_changed`).then(r => r.json()),
      fetch(`/api/import-changes?${base}&change_type=new_product`).then(r => r.json()),
      fetch(`/api/import-changes?${base}&change_type=discontinued`).then(r => r.json()),
    ])
    setSummary({ price_changed: p.total ?? 0, new_product: n.total ?? 0, discontinued: d.total ?? 0 })
  }

  useEffect(() => {
    fetch('/api/suppliers').then(r => r.json())
      .then(j => setSuppliers((j.data ?? []).map((s: Supplier) => ({ id: s.id, name: s.name }))))
  }, [])

  useEffect(() => { load(); loadSummary() }, [load])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadSummary() }, [supplierId, days])

  async function detectDiscontinued(sid: string) {
    setDetecting(true); setDetectMsg(null)
    const res = await fetch('/api/import-changes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplier_id: sid }),
    })
    const json = await res.json()
    setDetectMsg(json.message ?? json.error)
    setDetecting(false)
    if (!json.error) { load(); loadSummary() }
  }

  const TABS: [ChangeType | '', string][] = [
    ['',              'Alle'],
    ['price_changed', 'Prisændringer'],
    ['new_product',   'Nye produkter'],
    ['discontinued',  'Udgåede'],
  ]

  return (
    <div className="flex flex-col h-full bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-6 py-4 shrink-0">
        <ImportFlow className="mb-4" />
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Import-ændringer</h2>
            <p className="text-sm text-gray-500 mt-0.5">
              Trin 2: Hvad leverandørernes seneste import ændrede — nye priser, nye varer og varer der er udgået
            </p>
            <HelpBox className="mt-2 max-w-3xl">
              <p>Her ser du, hvad nattens import har ændret. Det meste klarer systemet selv — du skal kun reagere på det, der ser forkert ud.</p>
              <ul className="list-none space-y-0.5">
                <li>💰 <strong>Prisændring</strong> — leverandøren har ændret sin pris. Kolonnen <em>Vores pris</em> viser, hvad der skete hos os: fulgte vores salgspris leverandørens gamle vejl. pris, er den <strong>fulgt med</strong>. Havde vi vores egen pris, er den <strong>beholdt</strong> — tryk <em>Brug X kr</em>, hvis du vil bruge leverandørens nye pris.</li>
                <li>✨ <strong>Nyt produkt</strong> — leverandøren har fået en ny vare. Den venter i <a href="/admin/matching" className="underline font-medium">Saml ens varer</a> eller <a href="/admin/staging" className="underline font-medium">Nye varer</a>, til den er oprettet.</li>
                <li>🚫 <strong>Udgået</strong> — varen er ikke længere i leverandørens fil. Har vi den ikke hos en anden leverandør eller på eget lager, kan den ikke længere skaffes.</li>
              </ul>
              <p>Brug filtrene til at se én leverandør eller én type ændring ad gangen.</p>
            </HelpBox>
          </div>

          {/* Summary badges */}
          {summary && (
            <div className="flex gap-2">
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-yellow-50 border border-yellow-200 rounded-lg">
                <span>💰</span>
                <span className="text-xs font-semibold text-yellow-800">{summary.price_changed}</span>
                <span className="text-xs text-yellow-600">prisændringer</span>
              </div>
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-green-50 border border-green-200 rounded-lg">
                <span>✨</span>
                <span className="text-xs font-semibold text-green-800">{summary.new_product}</span>
                <span className="text-xs text-green-600">nye</span>
              </div>
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg">
                <span>🚫</span>
                <span className="text-xs font-semibold text-red-800">{summary.discontinued}</span>
                <span className="text-xs text-red-600">udgåede</span>
              </div>
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-gray-200 -mb-px">
          {TABS.map(([v, label]) => (
            <button key={v} onClick={() => { setChangeType(v); setPage(1) }}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${changeType === v ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
              {label}
              {v !== '' && summary && (
                <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${
                  v === 'price_changed' ? 'bg-yellow-100 text-yellow-700' :
                  v === 'new_product'   ? 'bg-green-100 text-green-700'   :
                  'bg-red-100 text-red-700'
                }`}>{summary[v as ChangeType]}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-white border-b border-gray-200 px-6 py-2.5 flex items-center gap-3 shrink-0 flex-wrap">
        <select value={supplierId} onChange={e => { setSupplierId(e.target.value); setPage(1) }}
          className="px-3 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">Alle leverandører</option>
          {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>

        <select value={days} onChange={e => { setDays(Number(e.target.value)); setPage(1) }}
          className="px-3 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value={1}>Sidste 24 timer</option>
          <option value={7}>Sidste 7 dage</option>
          <option value={14}>Sidste 14 dage</option>
          <option value={30}>Sidste 30 dage</option>
          <option value={90}>Sidste 90 dage</option>
        </select>

        <span className="text-xs text-gray-400">{total.toLocaleString('da-DK')} ændringer</span>

        <div className="flex-1" />

        {/* Detect discontinued */}
        <div className="flex items-center gap-2">
          <select
            className="px-3 py-1.5 text-sm border border-gray-300 rounded-md focus:outline-none"
            id="detect-supplier-select"
            defaultValue="">
            <option value="">Vælg leverandør…</option>
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button
            onClick={() => {
              const sel = (document.getElementById('detect-supplier-select') as HTMLSelectElement)?.value
              if (sel) detectDiscontinued(sel)
            }}
            disabled={detecting}
            title="Find produkter der ikke længere er i leverandørens seneste feed"
            className="px-3 py-1.5 text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-40 transition-colors">
            {detecting ? '⏳ Registrerer…' : '🚫 Registrer udgåede'}
          </button>
        </div>

        {detectMsg && (
          <span className={`text-xs px-3 py-1 rounded-full ${detectMsg.startsWith('Fejl') || detectMsg.includes('ikke fundet') ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
            {detectMsg}
          </span>
        )}
      </div>

      {/* Tabel */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center h-40 text-gray-400 text-sm">Henter ændringer…</div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-gray-400 text-sm gap-2">
            <span className="text-3xl">📋</span>
            <span>Ingen ændringer i den valgte periode</span>
            <span className="text-xs">Ændringer registreres automatisk ved næste import</span>
          </div>
        ) : (
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide w-28">Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">Produkt</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">Leverandør</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wide w-56">Indkøbspris</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wide w-56">Vejl. pris</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wide w-56" title="Vores salgspris i shoppen — og om den fulgte leverandørens ændring">Vores pris</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide w-32">Tidspunkt</th>
                <th className="px-4 py-3 w-16" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map(row => {
                const meta = CHANGE_LABELS[row.change_type]
                return (
                  <tr key={row.id} className="hover:bg-gray-50 transition-colors">
                    {/* Type badge */}
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full border font-medium ${meta.color}`}>
                        <span>{meta.icon}</span>
                        {meta.label}
                      </span>
                    </td>

                    {/* Produkt */}
                    <td className="px-4 py-3 max-w-xs">
                      <div className="font-medium text-gray-900 line-clamp-1">{row.product_name ?? '—'}</div>
                      <div className="font-mono text-xs text-gray-400 mt-0.5">{row.supplier_sku}</div>
                      {row.notes && <div className="text-xs text-gray-400 mt-0.5 italic">{row.notes}</div>}
                    </td>

                    {/* Leverandør */}
                    <td className="px-4 py-3">
                      <span className="text-sm text-gray-700">{row.suppliers?.name ?? '—'}</span>
                    </td>

                    {/* Indkøbspris */}
                    <td className="px-4 py-3 text-right">
                      {row.change_type === 'price_changed' ? (
                        <PriceDiff oldVal={row.old_purchase_price} newVal={row.new_purchase_price} />
                      ) : row.new_purchase_price != null ? (
                        <span className="text-sm text-gray-700">{row.new_purchase_price.toLocaleString('da-DK')} kr</span>
                      ) : <span className="text-gray-300">—</span>}
                    </td>

                    {/* Vejl. pris */}
                    <td className="px-4 py-3 text-right">
                      {row.change_type === 'price_changed' ? (
                        <PriceDiff oldVal={row.old_recommended_price} newVal={row.new_recommended_price} />
                      ) : row.new_recommended_price != null ? (
                        <span className="text-sm text-gray-700">{row.new_recommended_price.toLocaleString('da-DK')} kr</span>
                      ) : <span className="text-gray-300">—</span>}
                    </td>

                    {/* Vores pris */}
                    <td className="px-4 py-3 text-right">
                      {row.change_type === 'price_changed'
                        ? <OurPrice row={row} onApply={applyPrice} applying={applying === row.id} />
                        : row.products?.sales_price != null
                          ? <span className="text-gray-700">{kr(row.products.sales_price)}</span>
                          : <span className="text-gray-300">—</span>}
                    </td>

                    {/* Tidspunkt */}
                    <td className="px-4 py-3">
                      <div className="text-xs text-gray-600">{new Date(row.seen_at).toLocaleDateString('da-DK')}</div>
                      <div className="text-xs text-gray-400">{new Date(row.seen_at).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}</div>
                    </td>

                    {/* Links */}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        {row.product_id && (
                          <Link href={`/admin/products/${row.product_id}`}
                            className="text-xs text-blue-500 hover:underline whitespace-nowrap" title="Se produkt">
                            Produkt ↗
                          </Link>
                        )}
                        {!row.product_id && row.staging_id && (
                          <Link href="/admin/staging"
                            className="text-xs text-gray-400 hover:text-blue-500 hover:underline" title="Se i staging">
                            Staging →
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="bg-white border-t border-gray-200 px-6 py-2.5 flex items-center justify-between shrink-0">
          <p className="text-sm text-gray-500">
            Viser {((page-1)*50)+1}–{Math.min(page*50, total)} af {total.toLocaleString('da-DK')}
          </p>
          <div className="flex items-center gap-1">
            <button onClick={() => setPage(1)}      disabled={page===1}            className="px-2 py-1 text-sm rounded hover:bg-gray-100 disabled:opacity-30">«</button>
            <button onClick={() => setPage(p=>p-1)} disabled={page===1}            className="px-3 py-1 text-sm rounded hover:bg-gray-100 disabled:opacity-30">Forrige</button>
            <span className="px-3 py-1 text-sm text-gray-600">Side {page} / {totalPages}</span>
            <button onClick={() => setPage(p=>p+1)} disabled={page===totalPages}   className="px-3 py-1 text-sm rounded hover:bg-gray-100 disabled:opacity-30">Næste</button>
            <button onClick={() => setPage(totalPages)} disabled={page===totalPages} className="px-2 py-1 text-sm rounded hover:bg-gray-100 disabled:opacity-30">»</button>
          </div>
        </div>
      )}
    </div>
  )
}
