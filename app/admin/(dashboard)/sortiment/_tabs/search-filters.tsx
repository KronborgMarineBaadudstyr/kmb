'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { HelpBox } from '../../_help'
import { BUILTIN, BUILTIN_LABEL, isBuiltin, resolveFilterDefs, type FilterConfigRow } from '@/lib/shop/filter-defs'

// Sortiment → Søgefiltre: hvilke filtre kunden ser i venstre side af hver kategori i shoppen (lib/shop/facets.ts).
// Faste filtre (Brand, Pris, På lager) er med, til de slås fra. Egenskaber (Farve, Størrelse …) vælges ud fra det,
// kategoriens varer faktisk har. Underkategorier bruger kategoriens filtre, til de får deres egne.

type Row = FilterConfigRow & { id: string }
type TreeCat = { name: string; subcategories: string[] }
type FoundAttr = { name: string; products: number; distinct: number; values: string[] }

const subKey = (cat: string, sub: string) => `${cat} > ${sub}`

export default function SearchFiltersTab() {
  const [rows, setRows]   = useState<Row[]>([])
  const [tree, setTree]   = useState<TreeCat[]>([])
  const [known, setKnown] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [sel, setSel] = useState<{ cat: string; sub: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    const j = await fetch('/api/category-filters').then(r => r.json())
    setRows(j.data ?? []); setTree(j.tree ?? []); setKnown(j.knownAttributes ?? [])
    return j.tree as TreeCat[]
  }, [])
  useEffect(() => {
    reload().then(t => { if (t?.[0]) setSel(s => s ?? { cat: t[0].name, sub: null }) }).finally(() => setLoading(false))
  }, [reload])

  const ownCount = (key: string) => rows.filter(r => r.category === key).length
  const activeCount = (keys: string[]) => resolveFilterDefs(rows, keys).filter(d => !isBuiltin(d.key)).length

  if (loading) return <p className="p-6 text-sm text-gray-400">Henter…</p>

  return (
    <div className="p-6 grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6 max-w-6xl">
      <nav className="bg-white border border-gray-200 rounded-xl overflow-hidden self-start">
        <p className="px-3 py-2 text-xs font-semibold text-gray-500 bg-gray-50 border-b border-gray-100">Vælg kategori</p>
        <ul className="max-h-[70vh] overflow-y-auto text-sm">
          {tree.map(c => (
            <li key={c.name}>
              <button onClick={() => setSel({ cat: c.name, sub: null })}
                className={`w-full text-left px-3 py-1.5 flex justify-between gap-2 hover:bg-gray-50 ${sel?.cat === c.name && !sel.sub ? 'bg-blue-50 text-blue-800 font-medium' : 'text-gray-800'}`}>
                <span>{c.name}</span>
                <span className="text-xs text-gray-400">{activeCount([c.name]) || ''}</span>
              </button>
              {c.subcategories.map(s => {
                const own = ownCount(subKey(c.name, s)) > 0
                return (
                  <button key={s} onClick={() => setSel({ cat: c.name, sub: s })}
                    className={`w-full text-left pl-7 pr-3 py-1 flex justify-between gap-2 text-xs hover:bg-gray-50 ${sel?.cat === c.name && sel.sub === s ? 'bg-blue-50 text-blue-800 font-medium' : 'text-gray-600'}`}>
                    <span>{s}</span>
                    <span className="text-gray-400">{own ? activeCount([subKey(c.name, s)]) || '' : 'arver'}</span>
                  </button>
                )
              })}
            </li>
          ))}
        </ul>
      </nav>

      <div className="space-y-4 min-w-0">
        <HelpBox>
            <p>Du vælger, hvilke filtre kunden ser i venstre side, når en kategori er valgt i shoppen, og i hvilken rækkefølge.</p>
            <p><strong>Brand, Pris og På lager</strong> er med fra start. Slå dem fra, hvis de ikke giver mening i kategorien.</p>
            <p><strong>Egenskaber</strong> (Farve, Størrelse, Diameter …) tilføjes fra listen over det, kategoriens varer faktisk har.
              Et filter vises kun i shoppen, når mindst én vare har en værdi. Værdier med samme betydning samles via Variant-egenskaber (navy = Marineblå).</p>
            <p><strong>Underkategorier</strong> bruger kategoriens filtre, til du giver dem deres egne.</p>
        </HelpBox>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {sel && (
          <Editor key={`${sel.cat}|${sel.sub}`} cat={sel.cat} sub={sel.sub} rows={rows} known={known}
            onChanged={reload} onError={setError} />
        )}
      </div>
    </div>
  )
}

function Editor({ cat, sub, rows, known, onChanged, onError }: {
  cat: string; sub: string | null; rows: Row[]; known: string[]
  onChanged: () => Promise<unknown>; onError: (e: string | null) => void
}) {
  const key = sub ? subKey(cat, sub) : cat
  const own = rows.filter(r => r.category === key)
  const inherits = !!sub && own.length === 0
  const defs = useMemo(() => resolveFilterDefs(rows, sub ? [key, cat] : [key]), [rows, key, cat, sub])
  const [found, setFound] = useState<{ attributes: FoundAttr[]; products: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [custom, setCustom] = useState('')

  useEffect(() => {
    const p = new URLSearchParams(); p.append('c', cat); if (sub) p.append('c', sub)
    fetch(`/api/category-filters/attributes?${p}`).then(r => r.json()).then(setFound).catch(() => setFound({ attributes: [], products: 0 }))
  }, [cat, sub])

  async function run(fn: () => Promise<Response | void>) {
    setBusy(true); onError(null)
    try {
      const res = await fn()
      if (res && !res.ok) onError((await res.json().catch(() => ({}))).error ?? 'Kunne ikke gemme')
      await onChanged()
    } finally { setBusy(false) }
  }
  const save = (body: Record<string, unknown>) =>
    fetch('/api/category-filters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: key, ...body }) })

  // Gemmer hele rækkefølgen (også faste filtre, så de får en plads)
  async function saveOrder(keys: string[]) {
    await run(async () => {
      for (const [i, k] of keys.entries()) {
        const r = await save({ attribute_name: k, use_for_search: true, position: i })
        if (!r.ok) return r
      }
    })
  }
  const move = (i: number, d: -1 | 1) => {
    const keys = defs.map(x => x.key); const j = i + d
    if (j < 0 || j >= keys.length) return
    ;[keys[i], keys[j]] = [keys[j], keys[i]]
    saveOrder(keys)
  }
  const remove = (k: string) => run(async () => {
    const row = own.find(r => r.attribute_name === k)
    // Slås fra (rækken bevares) — så en underkategori ikke falder tilbage til kategoriens filtre
    return save({ attribute_name: k, use_for_search: false, position: row?.position ?? 999 })
  })
  const add = (name: string) => run(() => save({
    attribute_name: name, use_for_search: true,
    position: Math.max(-1, ...own.filter(r => r.use_for_search).map(r => r.position)) + 1,
  }))
  const rename = (k: string, label: string) => run(() => {
    const row = own.find(r => r.attribute_name === k)
    return save({ attribute_name: k, filter_label: label.trim() || null, use_for_search: true, position: row?.position ?? defs.findIndex(d => d.key === k) })
  })

  const active = new Set(defs.map(d => d.key))
  const offBuiltins = Object.values(BUILTIN).filter(b => !active.has(b))
  const candidates = (found?.attributes ?? []).filter(a => !active.has(a.name))
  const examples = new Map((found?.attributes ?? []).map(a => [a.name.toLowerCase(), a]))

  return (
    <div className={`bg-white border border-gray-200 rounded-xl ${busy ? 'opacity-60 pointer-events-none' : ''}`}>
      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold text-gray-900">{sub ? <>{cat} <span className="text-gray-400">›</span> {sub}</> : cat}</h2>
        {found && <span className="text-xs text-gray-400">{found.products.toLocaleString('da-DK')} varer</span>}
      </div>

      {inherits ? (
        <div className="p-4 space-y-3">
          <p className="text-sm text-gray-600">Bruger filtrene fra <strong>{cat}</strong>:{' '}
            {defs.map(d => d.label).join(', ') || 'ingen'}.</p>
          <button onClick={() => run(async () => {
            const keys = defs.map(d => d.key)
            if (rows.some(r => r.category === cat)) {
              const r = await fetch('/api/category-filters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: key, copy_from: cat }) })
              if (!r.ok) return r
            }
            for (const [i, k] of keys.entries()) { const r = await save({ attribute_name: k, use_for_search: true, position: i }); if (!r.ok) return r }
          })} className="px-3 py-1.5 text-sm font-medium bg-blue-600 text-white rounded hover:bg-blue-700">
            Giv {sub} egne filtre
          </button>
        </div>
      ) : (
        <div className="p-4 space-y-5">
          <section>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Filtre i shoppen (i denne rækkefølge)</h3>
            {defs.length === 0 ? <p className="text-sm text-gray-400">Ingen filtre — siden viser kun varerne.</p> : (
              <ol className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
                {defs.map((d, i) => {
                  const ex = examples.get(d.key.toLowerCase())
                  return (
                    <li key={d.key} className="flex items-center gap-3 px-3 py-2">
                      <span className="text-xs text-gray-300 w-4">{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <input defaultValue={d.label} aria-label="Navn i shoppen"
                          onBlur={e => { if (e.target.value.trim() !== d.label) rename(d.key, e.target.value) }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                          className="text-sm font-medium text-gray-900 bg-transparent border-b border-transparent hover:border-gray-200 focus:border-blue-400 focus:outline-none w-full max-w-xs" />
                        <p className="text-xs text-gray-400 truncate">
                          {isBuiltin(d.key) ? 'Fast filter'
                            : ex ? `Egenskab "${d.key}" · ${ex.products} varer · fx ${ex.values.slice(0, 5).join(', ')}`
                            : `Egenskab "${d.key}" · ingen varer i kategorien har den endnu (vises ikke i shoppen)`}
                        </p>
                      </div>
                      <button onClick={() => move(i, -1)} disabled={i === 0} className="text-gray-400 hover:text-gray-800 disabled:opacity-20 px-1" title="Op">↑</button>
                      <button onClick={() => move(i, 1)} disabled={i === defs.length - 1} className="text-gray-400 hover:text-gray-800 disabled:opacity-20 px-1" title="Ned">↓</button>
                      <button onClick={() => remove(d.key)} className="text-xs text-gray-400 hover:text-red-600 px-1">Fjern</button>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          {offBuiltins.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Slået fra</h3>
              <div className="flex flex-wrap gap-2">
                {offBuiltins.map(b => (
                  <button key={b} onClick={() => add(b)} className="px-2.5 py-1 text-xs border border-gray-200 rounded hover:border-blue-400 hover:text-blue-700">
                    + {BUILTIN_LABEL[b]}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Egenskaber i kategoriens varer</h3>
            {!found ? <p className="text-sm text-gray-400">Finder egenskaber…</p>
              : candidates.length === 0 ? <p className="text-sm text-gray-400">
                  {found.attributes.length === 0 ? 'Varerne i kategorien har ingen egenskaber endnu (varianter med fx Størrelse/Farve).' : 'Alle egenskaber er valgt.'}
                </p>
              : (
                <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
                  {candidates.map(a => (
                    <li key={a.name} className="flex items-center gap-3 px-3 py-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-gray-900">{a.name} <span className="text-xs text-gray-400">· {a.products} varer · {a.distinct} værdier</span></p>
                        <p className="text-xs text-gray-400 truncate">fx {a.values.join(', ')}</p>
                      </div>
                      <button onClick={() => add(a.name)} className="px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded hover:bg-blue-50 whitespace-nowrap">
                        + Tilføj som filter
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            <form className="flex gap-2 mt-3" onSubmit={e => { e.preventDefault(); if (custom.trim()) { add(custom.trim()); setCustom('') } }}>
              <input value={custom} onChange={e => setCustom(e.target.value)} list="sf-known" placeholder="Anden egenskab (fx fra Variant-egenskaber)…"
                className="flex-1 max-w-xs px-2 py-1.5 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-400" />
              <datalist id="sf-known">{known.filter(k => !active.has(k)).map(k => <option key={k} value={k} />)}</datalist>
              <button type="submit" disabled={!custom.trim()} className="px-3 py-1.5 text-sm border border-gray-200 rounded hover:border-blue-400 disabled:opacity-40">Tilføj</button>
            </form>
          </section>

          {sub && (
            <button onClick={() => run(async () => {
              for (const r of own) { const x = await fetch(`/api/category-filters/${r.id}`, { method: 'DELETE' }); if (!x.ok) return x }
            })} className="text-xs text-gray-400 hover:text-red-600">
              Brug {cat}s filtre igen (slet underkategoriens egne)
            </button>
          )}
        </div>
      )}
    </div>
  )
}
