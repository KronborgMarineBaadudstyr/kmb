'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'

// Oprydning af oprettede produkter (lib/product-cleanup.ts, migration 078)
type Node = { name: string; subcategories: string[] }
type Suggestion = { category: string; subcategory: string | null; source: 'stavemåde' | 'regel' | 'nøgleord' } | null
type Foreign = { name: string; product_count: number; examples: string[]; suggestion: Suggestion }
type Issue = 'no_category' | 'no_image' | 'no_description' | 'no_brand' | 'no_price'
type Row = { id: string; name: string; internal_sku: string; status: string; categories: string[] | null; brand: string | null; sales_price: number | null }

const ISSUE_LABEL: Record<Issue, string> = {
  no_category: 'Uden kategori', no_image: 'Uden billede', no_description: 'Uden beskrivelse', no_brand: 'Uden brand', no_price: 'Uden pris',
}
const STATUS: Record<string, string> = { published: 'Publiceret', draft: 'Kladde' }
const kr = (n: number | null) => n == null ? '—' : n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr'

function CategorySelect({ tree, value, onChange, disabled }: { tree: Node[]; value: { c: string; s: string }; onChange: (v: { c: string; s: string }) => void; disabled?: boolean }) {
  const node = tree.find(n => n.name === value.c)
  return (
    <span className="inline-flex flex-wrap gap-1">
      <select value={value.c} disabled={disabled} onChange={e => onChange({ c: e.target.value, s: '' })} aria-label="Kategori"
        className="px-2 py-1 border border-gray-300 rounded text-xs bg-white max-w-[180px]">
        <option value="">— Vælg kategori —</option>
        {tree.map(n => <option key={n.name} value={n.name}>{n.name}</option>)}
      </select>
      {node && node.subcategories.length > 0 && (
        <select value={value.s} disabled={disabled} onChange={e => onChange({ c: value.c, s: e.target.value })} aria-label="Underkategori"
          className="px-2 py-1 border border-gray-300 rounded text-xs bg-white max-w-[180px]">
          <option value="">(ingen underkategori)</option>
          {node.subcategories.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      )}
    </span>
  )
}

function ForeignRow({ f, tree, onDone }: { f: Foreign; tree: Node[]; onDone: (msg: string) => void }) {
  const [v, setV] = useState({ c: f.suggestion?.category ?? '', s: f.suggestion?.subcategory ?? '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function run(remove: boolean) {
    if (remove && !confirm(`Fjern "${f.name}" fra ${f.product_count} produkter? Produkterne beholder deres øvrige kategorier.`)) return
    setBusy(true); setErr(null)
    const r = await fetch('/api/cleanup/category', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(remove ? { name: f.name, remove: true } : { name: f.name, category: v.c, subcategory: v.s || null }) }).catch(() => null)
    const j = r ? await r.json().catch(() => ({})) : { error: 'Ingen forbindelse' }
    setBusy(false)
    if (!r?.ok || j.error) return setErr(j.error ?? 'Fejl')
    onDone(remove ? `"${f.name}" fjernet fra ${j.updated} produkter` : `"${f.name}" → ${v.c}${v.s ? ' › ' + v.s : ''} på ${j.updated} produkter`)
  }
  return (
    <tr>
      <td className="px-3 py-2 align-top">
        <div className="font-medium text-gray-900">{f.name}</div>
        {f.examples.length > 0 && <div className="text-xs text-gray-400">fx {f.examples.join(' · ')}</div>}
      </td>
      <td className="px-3 py-2 align-top text-right tabular-nums">{f.product_count.toLocaleString('da-DK')}</td>
      <td className="px-3 py-2 align-top">
        <CategorySelect tree={tree} value={v} onChange={setV} disabled={busy} />
        {f.suggestion && v.c === f.suggestion.category && (v.s || null) === f.suggestion.subcategory && (
          <span className={`ml-1.5 text-[11px] px-1 py-0.5 rounded border ${f.suggestion.source !== 'nøgleord' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-gray-50 text-gray-600 border-gray-200'}`}>
            {f.suggestion.source === 'stavemåde' ? 'Samme navn, andre store/små bogstaver' : f.suggestion.source === 'regel' ? 'Fra Leverandørkategorier' : 'Forslag ud fra nøgleord'}
          </span>
        )}
        {err && <div className="text-xs text-red-700 mt-1">{err}</div>}
      </td>
      <td className="px-3 py-2 align-top whitespace-nowrap text-right">
        <button onClick={() => run(false)} disabled={busy || !v.c} className="px-2.5 py-1 text-xs rounded bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-40">
          {busy ? '…' : 'Skift til vores kategori'}
        </button>
        <button onClick={() => run(true)} disabled={busy} className="ml-1.5 px-2.5 py-1 text-xs rounded border border-gray-300 text-gray-600 hover:bg-gray-50 disabled:opacity-40">Fjern</button>
      </td>
    </tr>
  )
}

function IssueRow({ p, issue, tree, onSaved }: { p: Row; issue: Issue; tree: Node[]; onSaved: () => void }) {
  const [v, setV] = useState({ c: '', s: '' })
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | string>('idle')
  async function save() {
    setState('busy')
    const r = await fetch(`/api/products/${p.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories: [v.c, ...(v.s ? [v.s] : [])] }) }).catch(() => null)
    if (!r?.ok) return setState((await r?.json().catch(() => ({})))?.error ?? 'Kunne ikke gemme')
    setState('saved'); onSaved()
  }
  return (
    <tr className={state === 'saved' ? 'opacity-50' : ''}>
      <td className="px-3 py-2 align-top">
        <Link href={`/admin/products/${p.id}`} className="font-medium text-gray-900 hover:text-blue-700 hover:underline">{p.name}</Link>
        <div className="text-xs text-gray-400">{p.internal_sku}{p.brand ? ` · ${p.brand}` : ''}</div>
      </td>
      <td className="px-3 py-2 align-top text-xs text-gray-600">{STATUS[p.status] ?? p.status}</td>
      <td className="px-3 py-2 align-top text-xs text-gray-500">{(p.categories ?? []).join(', ') || '—'}</td>
      <td className="px-3 py-2 align-top text-right tabular-nums text-gray-700">{kr(p.sales_price)}</td>
      <td className="px-3 py-2 align-top">
        {issue === 'no_category' ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <CategorySelect tree={tree} value={v} onChange={setV} disabled={state === 'busy' || state === 'saved'} />
            <button onClick={save} disabled={!v.c || state === 'busy' || state === 'saved'} className="px-2.5 py-1 text-xs rounded bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-40">
              {state === 'saved' ? '✓ Gemt' : 'Gem'}
            </button>
            {!['idle', 'busy', 'saved'].includes(state) && <span className="text-xs text-red-700">{state}</span>}
          </span>
        ) : (
          <Link href={`/admin/products/${p.id}`} className="text-xs text-blue-600 hover:underline">Ret produktet →</Link>
        )}
      </td>
    </tr>
  )
}

export default function CleanupPage() {
  const [tab, setTab] = useState<'kategorier' | 'mangler'>('kategorier')
  const [tree, setTree] = useState<Node[]>([])
  const [foreign, setForeign] = useState<Foreign[]>([])
  const [counts, setCounts] = useState<Partial<Record<Issue, number>>>({})
  const [missing, setMissing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [log, setLog] = useState<string[]>([])
  const [issue, setIssue] = useState<Issue>('no_category')
  const [rows, setRows] = useState<Row[]>([])
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [rowsLoading, setRowsLoading] = useState(false)
  const [bulk, setBulk] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/cleanup').then(r => r.json()).then(j => {
      setTree(j.tree ?? []); setForeign(j.foreign ?? []); setCounts(j.counts ?? {}); setMissing(!!j.migration_missing); setLoading(false)
    }).catch(() => setLoading(false))
  }, [])

  const loadRows = useCallback(() => {
    setRowsLoading(true)
    fetch(`/api/cleanup/products?issue=${issue}&page=${page}`).then(r => r.json()).then(j => {
      setRows(j.data ?? []); setPages(j.total_pages || 1); setRowsLoading(false)
    }).catch(() => setRowsLoading(false))
  }, [issue, page])
  useEffect(() => { if (tab === 'mangler' && !missing) loadRows() }, [tab, loadRows, missing])

  const done = (name: string) => (msg: string) => { setForeign(fs => fs.filter(f => f.name !== name)); setLog(l => [msg, ...l].slice(0, 8)) }
  const fromRules = foreign.filter(f => f.suggestion?.source === 'regel' || f.suggestion?.source === 'stavemåde')

  async function applyAllRules() {
    if (!confirm(`Skift ${fromRules.length} kategorinavne til vores kategori efter dine regler fra Leverandørkategorier og rettet stavemåde?`)) return
    let n = 0
    for (const f of fromRules) {
      setBulk(`${++n} / ${fromRules.length}: ${f.name}`)
      const r = await fetch('/api/cleanup/category', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: f.name, category: f.suggestion!.category, subcategory: f.suggestion!.subcategory }) }).catch(() => null)
      const j = r ? await r.json().catch(() => ({})) : {}
      if (r?.ok && !j.error) done(f.name)(`"${f.name}" → ${f.suggestion!.category}${f.suggestion!.subcategory ? ' › ' + f.suggestion!.subcategory : ''} på ${j.updated} produkter`)
    }
    setBulk(null)
  }

  return (
    <div className="p-6 max-w-7xl space-y-4">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Oprydning af produkter</h2>
        <p className="text-sm text-gray-500 max-w-3xl mt-1">
          Produkter, der allerede er oprettet, kan have leverandørernes egne kategorinavne (dem lagde importen på før) eller mangle det,
          der skal til for at se godt ud i shoppen. Ret dem her. Nye varer får kun vores kategorier fra <Link href="/admin/matching" className="underline">Saml ens varer</Link> og <Link href="/admin/matching/kategorier" className="underline">Leverandørkategorier</Link>.
        </p>
      </div>
      {missing && <div className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2">Kør migration <code>078_product_cleanup.sql</code> i Supabase for at bruge siden.</div>}

      <div className="flex gap-0 rounded-lg border border-gray-200 overflow-hidden w-fit text-sm bg-white">
        {([['kategorier', `Fremmede kategorinavne (${foreign.length.toLocaleString('da-DK')})`], ['mangler', 'Mangler i produkterne']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-4 py-1.5 ${tab === k ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>{label}</button>
        ))}
      </div>

      {log.length > 0 && (
        <ul className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-2 space-y-0.5">{log.map((m, i) => <li key={i}>✓ {m}</li>)}</ul>
      )}

      {loading ? <div className="text-gray-400 py-12 text-center">Henter…</div> : tab === 'kategorier' ? (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <p className="text-gray-500 max-w-3xl">
              Kategorinavne på produkterne, som ikke findes i vores kategorier. Vælg vores kategori (navnet skiftes ud på alle produkterne,
              på samme plads, så den primære kategori bevares) eller fjern navnet. Forslag kommer fra dine valg på Leverandørkategorier.
            </p>
            {fromRules.length > 0 && (
              <button onClick={applyAllRules} disabled={!!bulk} className="ml-auto px-3 py-1.5 text-xs rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50">
                {bulk ?? `Brug alle ${fromRules.length} sikre forslag (stavemåde + Leverandørkategorier)`}
              </button>
            )}
          </div>
          <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500 text-left">
                <tr><th className="px-3 py-2">Kategorinavn på produkterne</th><th className="px-3 py-2 text-right">Produkter</th><th className="px-3 py-2">Vores kategori</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {foreign.slice(0, 300).map(f => <ForeignRow key={f.name} f={f} tree={tree} onDone={done(f.name)} />)}
              </tbody>
            </table>
            {foreign.length === 0 && !missing && <div className="text-center text-gray-400 py-10">Ingen fremmede kategorinavne på produkterne 🎉</div>}
            {foreign.length > 300 && <div className="text-center text-xs text-gray-400 py-2">Viser de 300 største — ret dem, så kommer resten frem</div>}
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 text-sm">
            {(Object.keys(ISSUE_LABEL) as Issue[]).map(k => (
              <button key={k} onClick={() => { setIssue(k); setPage(1) }}
                className={`px-3 py-1 rounded-full border ${issue === k ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`}>
                {ISSUE_LABEL[k]} ({(counts[k] ?? 0).toLocaleString('da-DK')})
              </button>
            ))}
          </div>
          {issue === 'no_category' && <p className="text-xs text-gray-500">Uden kategori = ingen af produktets kategorier findes i vores kategoritræ, så varen kan ikke findes i shoppens menu. Ret de fremmede kategorinavne først — det klarer mange på én gang.</p>}
          <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500 text-left">
                <tr><th className="px-3 py-2">Produkt</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Kategorier nu</th><th className="px-3 py-2 text-right">Pris</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map(p => <IssueRow key={`${issue}-${p.id}`} p={p} issue={issue} tree={tree} onSaved={() => setCounts(c => ({ ...c, [issue]: Math.max(0, (c[issue] ?? 1) - 1) }))} />)}
              </tbody>
            </table>
            {rowsLoading && <div className="text-center text-gray-400 py-6">Henter…</div>}
            {!rowsLoading && rows.length === 0 && <div className="text-center text-gray-400 py-10">Ingen produkter mangler dette 🎉</div>}
          </div>
          {pages > 1 && (
            <div className="flex items-center gap-2 text-sm">
              <button onClick={() => setPage(p => p - 1)} disabled={page === 1} className="px-3 py-1 rounded hover:bg-gray-100 disabled:opacity-30">Forrige</button>
              <span className="text-gray-500">Side {page} / {pages}</span>
              <button onClick={() => setPage(p => p + 1)} disabled={page === pages} className="px-3 py-1 rounded hover:bg-gray-100 disabled:opacity-30">Næste</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
