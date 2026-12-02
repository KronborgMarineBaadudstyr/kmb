'use client'

import { useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'
import type { MatchCreatedProduct } from '@/lib/matching-reset'

const STATUS: Record<string, string> = { draft: 'Kladde', validated: 'Valideret', published: 'Udgivet' }

function Submit({ count }: { count: number }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={count === 0 || pending}
      onClick={e => {
        if (!confirm(`Slet ${count} produkt${count === 1 ? '' : 'er'}? Leverandørvarerne lægges tilbage i Nye varer, og det kan ikke fortrydes.`)) e.preventDefault()
      }}
      className="px-4 py-2 text-sm rounded-md font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-40">
      {pending ? 'Sletter…' : `Slet ${count} valgte`}
    </button>
  )
}

export function SelectForm({ products, action }: { products: MatchCreatedProduct[]; action: (fd: FormData) => Promise<void> }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(products.map(p => p.id)))
  const [filter, setFilter] = useState<'all' | 'same' | 'variants'>('all')
  const shown = useMemo(() => products.filter(p =>
    filter === 'all' || (filter === 'variants' ? p.create_as === 'variants' : p.create_as !== 'variants')), [products, filter])
  const toggle = (id: string) => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const setAll = (on: boolean) => setSelected(s => { const n = new Set(s); for (const p of shown) if (on) n.add(p.id); else n.delete(p.id); return n })
  const sold = products.filter(p => selected.has(p.id) && (p.sales_lines ?? 0) > 0)
  const salesUnknown = products.some(p => p.sales_lines === null)
  const stocked = products.filter(p => selected.has(p.id) && p.own_stock > 0)

  return (
    <form action={action} className="space-y-3">
      {[...selected].map(id => <input key={id} type="hidden" name="id" value={id} />)}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="flex rounded-md border border-gray-300 overflow-hidden">
          {([['all', 'Alle'], ['same', 'Samme vare'], ['variants', 'Varianter']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={`px-3 py-1.5 ${filter === k ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
              {label} ({products.filter(p => k === 'all' || (k === 'variants' ? p.create_as === 'variants' : p.create_as !== 'variants')).length})
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setAll(true)} className="text-blue-600 hover:underline">Vælg alle viste</button>
        <button type="button" onClick={() => setAll(false)} className="text-gray-500 hover:underline">Fravælg alle viste</button>
        <span className="text-gray-500 ml-auto">{selected.size} af {products.length} valgt</span>
      </div>

      {salesUnknown && (
        <div className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2">
          Salget kunne ikke tælles — kør migration <code>074_product_sales_counts.sql</code> i Supabase, så kan du se hvilke produkter der er solgt, før du sletter.
        </div>
      )}
      {(sold.length > 0 || stocked.length > 0) && (
        <div className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2 space-y-1">
          {sold.length > 0 && <p><strong>{sold.length}</strong> af de valgte er solgt ({sold.reduce((s, p) => s + (p.orders ?? 0), 0)} ordrer/bonner). Salget forsvinder fra salgsanalysen, indtil varerne er oprettet igen og kassesalget er koblet på ny (Importér gamle ordrer → Opdatér koblinger). Webshop-ordrer beholder navn og pris på linjen, men linket til produktet virker ikke længere.</p>}
          {stocked.length > 0 && <p><strong>{stocked.length}</strong> af de valgte har eget lager ({stocked.reduce((s, p) => s + p.own_stock, 0)} stk.). Lagertallet slettes med produktet — skriv det ned, hvis det skal tastes ind igen.</p>}
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-500 text-xs text-left">
            <tr>
              <th className="px-3 py-2 w-8"></th>
              <th className="px-3 py-2">Produkt</th>
              <th className="px-3 py-2">Oprettet som</th>
              <th className="px-3 py-2 text-right">Varianter</th>
              <th className="px-3 py-2 text-right">Leverandørvarer</th>
              <th className="px-3 py-2 text-right">Solgt</th>
              <th className="px-3 py-2 text-right">Eget lager</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Oprettet</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(p => (
              <tr key={p.id} className={`border-t border-gray-100 ${selected.has(p.id) ? '' : 'opacity-50'}`}>
                <td className="px-3 py-1.5"><input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} /></td>
                <td className="px-3 py-1.5">
                  <a href={`/admin/products/${p.id}`} target="_blank" className="text-blue-700 hover:underline">{p.name}</a>
                  {p.internal_sku && <span className="block text-xs text-gray-400">{p.internal_sku}</span>}
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap">{p.create_as === 'variants' ? '🔀 Varianter' : '🟰 Samme vare'}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{p.variants || '–'}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{p.staging_items}</td>
                <td className={`px-3 py-1.5 text-right tabular-nums ${p.sales_lines ? 'text-amber-700 font-medium' : 'text-gray-400'}`}>
                  {p.sales_lines === null ? '?' : p.sales_lines ? `${p.orders} ordrer` : '–'}
                </td>
                <td className={`px-3 py-1.5 text-right tabular-nums ${p.own_stock ? 'text-amber-700 font-medium' : 'text-gray-400'}`}>{p.own_stock || '–'}</td>
                <td className="px-3 py-1.5">{STATUS[p.status] ?? p.status}</td>
                <td className="px-3 py-1.5 text-gray-500 whitespace-nowrap">{new Date(p.created_at).toLocaleDateString('da-DK')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Submit count={selected.size} />
    </form>
  )
}
