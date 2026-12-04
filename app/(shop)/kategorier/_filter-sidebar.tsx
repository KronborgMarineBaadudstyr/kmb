'use client'

import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import type { Facet, Selection } from '@/lib/shop/facets'

// Filterpanelet i venstre side af kategorisiderne. Filtrene (og deres rækkefølge) vælges i
// admin → Sortiment → Søgefiltre. Alt ligger i URL'en, så filtrerede sider kan deles og bogmærkes.

const paramOf = (f: Facet) => f.kind === 'brand' ? 'brand' : `f_${f.key}`
const kr = (n: number) => n.toLocaleString('da-DK')

function useFilterNav() {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams()
  return useCallback((change: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params.toString())
    change(p)
    p.delete('page')
    const qs = p.toString()
    router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }, [params, pathname, router])
}

function toggle(p: URLSearchParams, key: string, value: string) {
  const cur = p.getAll(key)
  p.delete(key)
  for (const v of cur.includes(value) ? cur.filter(x => x !== value) : [...cur, value]) p.append(key, v)
}

const SHOW = 8

function ValueList({ facet }: { facet: Extract<Facet, { kind: 'attr' | 'brand' }> }) {
  const nav = useFilterNav()
  const [more, setMore] = useState(false)
  const hidden = facet.values.length - SHOW
  const shown = more || hidden <= 1 ? facet.values : facet.values.slice(0, SHOW)
  return (
    <>
      <ul className="ls-filter-values">
        {shown.map(v => (
          <li key={v.value}>
            <label className={`ls-filter-check${v.count === 0 && !v.selected ? ' is-empty' : ''}`}>
              <input type="checkbox" checked={v.selected} disabled={v.count === 0 && !v.selected}
                onChange={() => nav(p => toggle(p, paramOf(facet), v.value))} />
              <span className="ls-filter-check-label">{v.value}</span>
              <span className="ls-filter-count">{v.count}</span>
            </label>
          </li>
        ))}
      </ul>
      {hidden > 1 && (
        <button type="button" className="ls-filter-more" onClick={() => setMore(m => !m)}>
          {more ? 'Vis færre' : `Vis alle (${facet.values.length})`}
        </button>
      )}
    </>
  )
}

function PriceFilter({ facet, selection }: { facet: Extract<Facet, { kind: 'price' }>; selection: Selection }) {
  const nav = useFilterNav()
  const [min, setMin] = useState(selection.min?.toString() ?? '')
  const [max, setMax] = useState(selection.max?.toString() ?? '')
  useEffect(() => { setMin(selection.min?.toString() ?? ''); setMax(selection.max?.toString() ?? '') }, [selection.min, selection.max])
  const apply = () => nav(p => {
    if (min.trim()) p.set('min_price', min.trim()); else p.delete('min_price')
    if (max.trim()) p.set('max_price', max.trim()); else p.delete('max_price')
  })
  return (
    <form className="ls-filter-price" onSubmit={e => { e.preventDefault(); apply() }}>
      <input type="number" inputMode="numeric" min={0} aria-label="Fra kr." placeholder={kr(facet.min)} value={min} onChange={e => setMin(e.target.value)} onBlur={apply} />
      <span>–</span>
      <input type="number" inputMode="numeric" min={0} aria-label="Til kr." placeholder={kr(facet.max)} value={max} onChange={e => setMax(e.target.value)} onBlur={apply} />
      <span>kr.</span>
    </form>
  )
}

export function FilterSidebar({ facets, selection }: { facets: Facet[]; selection: Selection }) {
  const nav = useFilterNav()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const t = () => setOpen(o => !o)
    window.addEventListener('ls-toggle-filters', t)
    return () => window.removeEventListener('ls-toggle-filters', t)
  }, [])
  useEffect(() => { document.body.style.overflow = open ? 'hidden' : ''; return () => { document.body.style.overflow = '' } }, [open])

  if (facets.length === 0) return <aside className="ls-filterbar ls-filterbar--empty" />

  return (
    <aside className={`ls-filterbar${open ? ' is-open' : ''}`} aria-label="Filtre">
      <div className="ls-filterbar-head">
        <span>Filtrér</span>
        <button type="button" onClick={() => setOpen(false)} aria-label="Luk filtre">✕</button>
      </div>
      {facets.map(f => (
        <details key={f.key} className="ls-filter" open>
          <summary>{f.label}</summary>
          {f.kind === 'price' ? <PriceFilter facet={f} selection={selection} />
            : f.kind === 'stock' ? (
              <label className="ls-filter-check">
                <input type="checkbox" checked={selection.inStock}
                  onChange={e => nav(p => { if (e.target.checked) p.set('in_stock', '1'); else p.delete('in_stock') })} />
                <span className="ls-filter-check-label">Kun varer på lager</span>
                <span className="ls-filter-count">{f.count}</span>
              </label>
            ) : <ValueList facet={f} />}
        </details>
      ))}
      <div className="ls-filterbar-foot">
        <button type="button" className="ls-btn" onClick={() => setOpen(false)}>Vis varer</button>
      </div>
    </aside>
  )
}

export function MobileFilterButton({ count }: { count: number }) {
  return (
    <button type="button" className="ls-btn ls-filter-toggle" onClick={() => window.dispatchEvent(new Event('ls-toggle-filters'))}>
      Filtrér{count > 0 ? ` (${count})` : ''}
    </button>
  )
}

export function SortSelect({ sort }: { sort: string }) {
  const nav = useFilterNav()
  return (
    <label className="ls-cat-toolbar-sort">
      <span>Sortér</span>
      <select className="ls-sort-select" value={sort} onChange={e => nav(p => p.set('sort', e.target.value))}>
        <option value="name_asc">Navn A–Å</option>
        <option value="name_desc">Navn Å–A</option>
        <option value="price_asc">Pris lav–høj</option>
        <option value="price_desc">Pris høj–lav</option>
      </select>
    </label>
  )
}

// Valgte filtre som "chips" over varerne — klik fjerner
export function ActiveFilters({ facets, selection }: { facets: Facet[]; selection: Selection }) {
  const nav = useFilterNav()
  const chips: { label: string; remove: (p: URLSearchParams) => void }[] = []
  for (const f of facets) {
    if (f.kind === 'attr' || f.kind === 'brand') {
      for (const v of f.values) if (v.selected) chips.push({ label: v.value, remove: p => toggle(p, paramOf(f), v.value) })
    } else if (f.kind === 'stock' && selection.inStock) {
      chips.push({ label: 'På lager', remove: p => p.delete('in_stock') })
    }
  }
  if (selection.min != null || selection.max != null) {
    chips.push({
      label: `${selection.min != null ? kr(selection.min) : '0'} – ${selection.max != null ? kr(selection.max) : '…'} kr.`,
      remove: p => { p.delete('min_price'); p.delete('max_price') },
    })
  }
  if (chips.length === 0) return null
  return (
    <div className="ls-active-filters">
      {chips.map(c => (
        <button key={c.label} type="button" className="ls-active-filter" onClick={() => nav(c.remove)}>
          {c.label} <span aria-hidden>✕</span>
        </button>
      ))}
      <button type="button" className="ls-active-filter-clear"
        onClick={() => nav(p => { for (const k of [...p.keys()]) if (k !== 'sort' && k !== 'baad') p.delete(k) })}>
        Ryd alle
      </button>
    </div>
  )
}
