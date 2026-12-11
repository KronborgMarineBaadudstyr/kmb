'use client'

import Link from 'next/link'
import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'

// Kategoriknapper med fold-ud: klik på en kategori med underkategorier åbner et panel under knappens række
// (rækkerne nedenunder skubbes ned). Klik igen, Esc eller "Luk" lukker. Kategorier uden underkategorier er
// almindelige links. Ctrl/⌘/Shift-klik og midterklik åbner kategorisiden som normalt (href er bevaret).
// Bruges på forsiden, bådtypesiderne og /kategorier.

import type { GridCategory } from '@/lib/shop/categories'

export function CategoryGrid({ categories, style }: { categories: GridCategory[]; style?: CSSProperties }) {
  const gridRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const tileRefs = useRef<(HTMLAnchorElement | null)[]>([])
  const [cols, setCols] = useState(1)
  const [open, setOpen] = useState<number | null>(null)
  const uid = useId()

  // Antal kolonner i gitteret (auto-fill → afhænger af bredden) — bruges til at finde rækkens sidste knap
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const measure = () => setCols(Math.max(1, getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Luk og sæt fokus tilbage på kategoriknappen
  const close = () => {
    if (open != null) tileRefs.current[open]?.focus()
    setOpen(null)
  }

  useEffect(() => {
    if (open == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      tileRefs.current[open]?.focus()
      setOpen(null)
    }
    document.addEventListener('keydown', onKey)
    // Panelet skal kunne ses — rul kun, hvis det er uden for skærmen
    panelRef.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const onTileClick = (i: number) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    setOpen(prev => (prev === i ? null : i))
  }

  const rowEnd = open == null ? -1 : Math.min(categories.length - 1, (Math.floor(open / cols) + 1) * cols - 1)
  const panelId = `${uid}-panel`

  const items: ReactNode[] = []
  categories.forEach((c, i) => {
    const expandable = c.subs.length > 0
    const isOpen = open === i
    items.push(
      <Link key={c.href} href={c.href} ref={el => { tileRefs.current[i] = el }}
        className={`ls-btn ls-catbtn${expandable ? ' ls-catbtn--expand' : ''}${isOpen ? ' is-hover' : ''}`}
        {...(expandable ? { onClick: onTileClick(i), 'aria-expanded': isOpen, 'aria-controls': isOpen ? panelId : undefined } : {})}>
        <span>{c.name}</span>
        {expandable && <span className="ls-catbtn-caret" aria-hidden="true" />}
      </Link>,
    )
    if (i === rowEnd && open != null) {
      const oc = categories[open]
      const col = open % cols
      items.push(
        <div key="panel" id={panelId} ref={panelRef} className="ls-catpanel" role="region" aria-label={`Underkategorier i ${oc.name}`}
          style={{ '--arrow-x': `${((col + 0.5) / cols) * 100}%` } as CSSProperties}>
          <ul className="ls-catpanel-list">
            {oc.subs.map(s => (
              <li key={s.href}>
                <Link href={s.href}>{s.name}</Link>
                <span className="ls-catpanel-count">{s.count.toLocaleString('da-DK')}</span>
              </li>
            ))}
          </ul>
          <div className="ls-catpanel-foot">
            <Link href={oc.href} className="ls-catpanel-all">Se alt i {oc.name} →</Link>
            <button type="button" className="ls-catpanel-close" onClick={close}>Luk</button>
          </div>
        </div>,
      )
    }
  })

  return <div ref={gridRef} className="ls-catgrid-full" style={style}>{items}</div>
}
