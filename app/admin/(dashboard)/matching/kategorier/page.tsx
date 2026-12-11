'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ImportFlow } from '../../_import-flow'
import { HelpBox } from '../../_help'

// Leverandørkategorier: vælg vores kategori for en hel leverandørkategori på én gang.
// Reglen bruges af alle forslag i Saml ens varer (kilde "Lært"), af næste import og af den automatiske
// bekræftelse (lib/auto-confirm.ts) — medmindre "Automatisk" er slået fra for kategorien.
type Rule = { category: string; subcategory: string | null; auto_confirm: boolean; updated_by?: string | null; updated_at?: string | null }
type Row = {
  supplier_id: string; supplier_name: string; supplier_category: string
  items: number; open_items: number; examples: string[] | null; rule: Rule | null
}
type Node = { name: string; subcategories: string[] }

const keyOf = (r: Pick<Row, 'supplier_id' | 'supplier_category'>) => `${r.supplier_id}|${r.supplier_category}`

// Kolonnerne i leverandørens fil ved seneste import (Scanmarine: sync_state.feed_columns)
function FeedColumns({ rows }: { rows: { name: string; columns: string[]; at: string | null }[] }) {
  if (!rows.length) return null
  return (
    <div className="mt-2 max-w-3xl text-xs text-gray-500 space-y-1">
      {rows.map(f => (
        <p key={f.name}>Kolonner i {f.name}s fil{f.at ? ` (${new Date(f.at).toLocaleDateString('da-DK')})` : ''}: <span className="font-mono text-gray-700">{f.columns.join(', ')}</span></p>
      ))}
    </div>
  )
}

export default function SupplierCategoriesPage() {
  const [rows, setRows] = useState<Row[]>([])
  const [tree, setTree] = useState<Node[]>([])
  const [loading, setLoading] = useState(true)
  const [missing, setMissing] = useState(false)
  const [feeds, setFeeds] = useState<{ name: string; columns: string[]; at: string | null }[]>([])
  const [supplier, setSupplier] = useState('')
  const [onlyOpen, setOnlyOpen] = useState(true)
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(150)
  const [state, setState] = useState<Record<string, { saving?: boolean; error?: string; saved?: boolean }>>({})

  useEffect(() => {
    fetch('/api/supplier-categories').then(r => r.json()).then(j => {
      setRows(j.rows ?? []); setTree(j.tree ?? []); setMissing(!!j.migration_missing); setFeeds(j.feeds ?? []); setLoading(false)
    }).catch(() => setLoading(false))
  }, [])

  const suppliers = useMemo(() => [...new Map(rows.map(r => [r.supplier_id, r.supplier_name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'da')), [rows])
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return rows
      .filter(r => !supplier || r.supplier_id === supplier)
      .filter(r => !onlyOpen || !r.rule || state[keyOf(r)])   // rækker, du lige har rettet, bliver stående
      .filter(r => !needle || r.supplier_category.toLowerCase().includes(needle) || (r.examples ?? []).some(e => e.toLowerCase().includes(needle)))
      // Uden kategori først, derefter flest varer — de største huller øverst
      .sort((a, b) => (a.rule ? 1 : 0) - (b.rule ? 1 : 0) || b.open_items - a.open_items || b.items - a.items || a.supplier_category.localeCompare(b.supplier_category, 'da'))
  }, [rows, supplier, onlyOpen, q, state])

  const total = rows.filter(r => r.items > 0).length
  const placed = rows.filter(r => r.items > 0 && r.rule).length
  const itemsPlaced = rows.reduce((s, r) => s + (r.rule ? r.items : 0), 0)
  const itemsAll = rows.reduce((s, r) => s + r.items, 0)

  async function save(row: Row, patch: { category: string | null; subcategory: string | null; auto_confirm: boolean }) {
    const k = keyOf(row)
    setState(s => ({ ...s, [k]: { saving: true } }))
    const res = await fetch('/api/supplier-categories', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplier_id: row.supplier_id, supplier_category: row.supplier_category, ...patch }),
    }).catch(() => null)
    const j = res ? await res.json().catch(() => ({})) : { error: 'Ingen forbindelse' }
    if (!res?.ok || j.error) { setState(s => ({ ...s, [k]: { error: j.error ?? 'Fejl' } })); return }
    setRows(rs => rs.map(r => keyOf(r) === k ? { ...r, rule: patch.category ? { category: patch.category, subcategory: patch.subcategory, auto_confirm: patch.auto_confirm } : null } : r))
    setState(s => ({ ...s, [k]: { saved: true } }))
  }

  return (
    <div className="p-6 max-w-7xl space-y-4">
      <ImportFlow />
      <div>
        <Link href="/admin/matching" className="text-sm text-blue-600 hover:underline">← Saml ens varer</Link>
        <h2 className="text-xl font-bold text-gray-900 mt-1">Leverandørkategorier</h2>
        <p className="text-sm text-gray-500 max-w-3xl mt-1">
          Leverandørernes egne kategorier bliver aldrig vist i shoppen, men de gemmes som leverandørinfo. Her vælger du <strong>vores</strong> kategori for en hel
          leverandørkategori på én gang. Det gælder alle varer i den, også dem der kommer med næste import,
          og dine valg på kortene i Saml ens varer lander her af sig selv.
        </p>
        <HelpBox className="mt-2 max-w-3xl">
          <p>Gå listen igennem oppefra: vælg vores kategori (og evt. underkategori) i rullelisterne — valget gemmes med det samme.</p>
          <ul className="list-disc pl-5 space-y-0.5">
          <li><strong>Automatisk</strong>: forslag med samme EAN (eller varianter, som leverandøren selv har angivet) bekræftes af pipelinen uden at du skal se dem. Slå det fra for en kategori, du vil gennemgå vare for vare.</li>
          <li>Leverandørkategorier uden vores kategori og med mange varer står øverst: de er de bedste bud på kategorier, vi mangler. Mangler der en, opretter du den under <Link href="/admin/sortiment?tab=kategorier" className="underline">Sortiment → Kategorier</Link>.</li>
          <li>Palby sender ikke navne på kategorierne, kun numre. Hvert nummer står for sig (&quot;Katalog 44&quot;), så du giver det vores kategori én gang ud fra eksemplerne, og det gælder alle varer med nummeret.</li>
          <li>Scanmarines fil har (endnu) ingen kategori-kolonne. Kommer der en, bruges den automatisk ved næste import — kolonnerne i filen står herunder.</li>
          </ul>
        </HelpBox>
        <FeedColumns rows={feeds} />
      </div>

      {missing && <div className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2">Kør migration <code>076_category_overview_priority.sql</code> i Supabase — ellers kan oversigten ikke tælle leverandørkategorierne.</div>}

      {!loading && total > 0 && (
        <div className="max-w-3xl">
          <div className="flex justify-between text-xs text-gray-500 mb-1">
            <span><strong className="text-gray-800">{placed.toLocaleString('da-DK')}</strong> af {total.toLocaleString('da-DK')} leverandørkategorier har fået vores kategori
              {' '}({itemsPlaced.toLocaleString('da-DK')} af {itemsAll.toLocaleString('da-DK')} varer)</span>
            <span className="tabular-nums">{itemsAll ? Math.round(itemsPlaced / itemsAll * 100) : 0} % af varerne</span>
          </div>
          <div className="h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${itemsAll ? itemsPlaced / itemsAll * 100 : 0}%` }} /></div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select value={supplier} onChange={e => setSupplier(e.target.value)} aria-label="Leverandør" className="px-2 py-1.5 border border-gray-300 rounded bg-white">
          <option value="">Alle leverandører</option>
          {suppliers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Søg i kategori eller varenavn" className="px-2 py-1.5 border border-gray-300 rounded w-64" />
        <label className="flex items-center gap-1.5 text-gray-700">
          <input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} /> Kun uden vores kategori
        </label>
        <span className="text-gray-400 text-xs">{filtered.length.toLocaleString('da-DK')} vist</span>
      </div>

      {loading ? <div className="text-gray-400 py-12 text-center">Henter leverandørkategorier…</div> : (
        <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500 text-left">
              <tr>
                <th className="px-3 py-2">Leverandør</th>
                <th className="px-3 py-2">Leverandørens kategori</th>
                <th className="px-3 py-2 text-right" title="Varer i alt / heraf ikke behandlet endnu">Varer</th>
                <th className="px-3 py-2">Vores kategori</th>
                <th className="px-3 py-2" title="Pipelinen må bekræfte Samme EAN-forslag i denne kategori uden din gennemgang">Automatisk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.slice(0, limit).map(r => {
                const k = keyOf(r); const st = state[k] ?? {}
                const node = tree.find(n => n.name === r.rule?.category)
                return (
                  <tr key={k} className={r.rule ? '' : 'bg-amber-50/40'}>
                    <td className="px-3 py-2 align-top text-gray-600 whitespace-nowrap">{r.supplier_name}</td>
                    <td className="px-3 py-2 align-top">
                      <div className="font-medium text-gray-900">{r.supplier_category}</div>
                      {r.examples?.length ? <div className="text-xs text-gray-400">fx {r.examples.join(' · ')}</div> : r.items === 0 ? <div className="text-xs text-gray-400">Ikke i seneste import</div> : null}
                    </td>
                    <td className="px-3 py-2 align-top text-right tabular-nums whitespace-nowrap">
                      {r.items.toLocaleString('da-DK')}{r.open_items > 0 && <span className="block text-xs text-amber-700">{r.open_items.toLocaleString('da-DK')} åbne</span>}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select value={r.rule?.category ?? ''} disabled={st.saving} aria-label={`Kategori for ${r.supplier_category}`}
                          onChange={e => save(r, { category: e.target.value || null, subcategory: null, auto_confirm: r.rule?.auto_confirm ?? true })}
                          className="px-2 py-1 border border-gray-300 rounded text-xs bg-white max-w-[200px]">
                          <option value="">— Ingen kategori —</option>
                          {tree.map(n => <option key={n.name} value={n.name}>{n.name}</option>)}
                        </select>
                        {node && node.subcategories.length > 0 && (
                          <select value={r.rule?.subcategory ?? ''} disabled={st.saving} aria-label={`Underkategori for ${r.supplier_category}`}
                            onChange={e => save(r, { category: r.rule!.category, subcategory: e.target.value || null, auto_confirm: r.rule!.auto_confirm })}
                            className="px-2 py-1 border border-gray-300 rounded text-xs bg-white max-w-[200px]">
                            <option value="">(ingen underkategori)</option>
                            {node.subcategories.map(s => <option key={s} value={s}>{s}</option>)}
                          </select>
                        )}
                        {st.saving && <span className="text-xs text-gray-400">Gemmer…</span>}
                        {st.saved && <span className="text-xs text-green-700">✓ Gemt</span>}
                        {st.error && <span className="text-xs text-red-700">{st.error}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {r.rule && (
                        <label className="flex items-center gap-1.5 text-xs text-gray-700 whitespace-nowrap">
                          <input type="checkbox" checked={r.rule.auto_confirm} disabled={st.saving}
                            onChange={e => save(r, { category: r.rule!.category, subcategory: r.rule!.subcategory, auto_confirm: e.target.checked })} />
                          {r.rule.auto_confirm ? 'Til' : 'Fra — gennemgå selv'}
                        </label>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {filtered.length === 0 && <div className="text-center text-gray-400 py-10">{onlyOpen ? 'Alle leverandørkategorier har fået vores kategori 🎉' : 'Ingen leverandørkategorier'}</div>}
          {filtered.length > limit && (
            <div className="text-center py-3"><button onClick={() => setLimit(l => l + 300)} className="text-sm text-blue-600 hover:underline">Vis flere ({(filtered.length - limit).toLocaleString('da-DK')} tilbage)</button></div>
          )}
        </div>
      )}
    </div>
  )
}
