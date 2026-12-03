'use client'

import { useState } from 'react'
import { Source_Sans_3, Playfair_Display } from 'next/font/google'
import { stripHtml, type ProductPreview } from '@/lib/match-preview'
import '../../../(shop)/shop.css'

// Sådan ender produktet i shoppen — tegnet med shoppens egne klasser og skrifttyper (designguiden),
// ud fra kortets aktuelle valg (navn, samme vare/varianter, egenskaber, kategori). Opdateres mens man retter.
const sans = Source_Sans_3({ subsets: ['latin'], variable: '--font-sans', display: 'swap' })
const serif = Playfair_Display({ subsets: ['latin'], weight: ['400', '600', '700'], variable: '--font-serif', display: 'swap' })

const kr = (n: number) => n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.'
const LEVEL = {
  fejl:    { icon: '✕', cls: 'text-red-700' },
  mangler: { icon: '!', cls: 'text-amber-700' },
  obs:     { icon: 'i', cls: 'text-gray-600' },
} as const

export function PreviewSummary({ p, open, onToggle }: { p: ProductPreview; open: boolean; onToggle: () => void }) {
  const errors = p.issues.filter(i => i.level === 'fejl').length
  const missing = p.issues.filter(i => i.level === 'mangler').length
  return (
    <button onClick={onToggle} className="mt-3 w-full flex items-center gap-3 text-left text-xs rounded-lg border border-gray-200 px-3 py-2 hover:bg-gray-50">
      <span className="font-medium text-gray-700">👁 Sådan ser den ud i shoppen</span>
      <span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden max-w-40">
        <span className={`block h-full ${p.ready === 100 ? 'bg-green-500' : p.ready >= 67 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ width: `${p.ready}%` }} />
      </span>
      <span className="text-gray-600">{p.ready} % komplet</span>
      {errors > 0 && <span className="text-red-700">{errors} fejl</span>}
      {missing > 0 && <span className="text-amber-700">{missing} mangler</span>}
      <span className="text-blue-600 ml-auto">{open ? 'Skjul' : 'Vis'}</span>
    </button>
  )
}

export function ShopPreview({ p }: { p: ProductPreview }) {
  const [img, setImg] = useState(0)
  const groups = new Map<string, string[]>()
  for (const v of p.variants) for (const a of v.attrs) {
    const vals = groups.get(a.name) ?? []
    if (!vals.includes(a.value)) vals.push(a.value)
    groups.set(a.name, vals)
  }
  const desc = p.description ? stripHtml(p.description) : ''
  return (
    <div className="mt-2 grid lg:grid-cols-[1fr_260px] gap-3">
      <div className={`${sans.variable} ${serif.variable} ls-root`} style={{ minHeight: 0, background: 'var(--kmb-white)', border: '1px solid var(--line)', padding: '4px 16px 16px' }}>
        <nav className="ls-breadcrumb" style={{ paddingTop: 10 }}>
          <span>Hjem</span><span>/</span>
          {p.category ? <span>{p.category}</span> : <span style={{ color: 'var(--danger)' }}>(ingen kategori)</span>}
          {p.subcategory && <><span>/</span><span>{p.subcategory}</span></>}
        </nav>
        <div className="ls-pdp" style={{ gridTemplateColumns: 'minmax(140px, 220px) 1fr', gap: 20, padding: '12px 0 0' }}>
          <div>
            <div className="ls-pdp-images">
              {p.images.length
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={p.images[img]} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 12 }} />
                : <span className="placeholder">⚓</span>}
            </div>
            {p.images.length > 1 && (
              <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                {p.images.slice(0, 6).map((u, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={u} src={u} alt="" onClick={() => setImg(i)}
                    style={{ width: 36, height: 36, objectFit: 'contain', border: `1px solid ${i === img ? 'var(--navy)' : 'var(--line)'}`, cursor: 'pointer', background: '#fff' }} />
                ))}
                {p.images.length > 6 && <span className="ls-pdp-brand" style={{ alignSelf: 'center' }}>+{p.images.length - 6}</span>}
              </div>
            )}
          </div>
          <div className="ls-pdp-info" style={{ gap: 10 }}>
            {p.brand ? <div className="ls-pdp-brand">{p.brand}</div> : <div className="ls-pdp-brand" style={{ color: 'var(--danger)' }}>(intet brand)</div>}
            <h1 className="ls-pdp-name" style={{ fontSize: 'var(--fs-h3)' }}>{p.name || '(intet navn)'}</h1>
            <div className="ls-pdp-price" style={{ fontSize: 'var(--fs-h4)' }}>{p.price ? kr(p.price) : <span style={{ color: 'var(--danger)', fontSize: 'var(--fs-body)' }}>Ingen pris</span>}</div>
            {groups.size > 0 && (
              <div className="ls-varpicker" style={{ margin: 0 }}>
                {[...groups].map(([name, vals]) => (
                  <div key={name} className="ls-varpicker-group">
                    <span className="ls-varpicker-label">{name}</span>
                    <div className="ls-varpicker-chips">{vals.map(v => <span key={v} className="ls-varpicker-chip" style={{ display: 'inline-flex', alignItems: 'center' }}>{v}</span>)}</div>
                  </div>
                ))}
              </div>
            )}
            {p.shortDescription && <div className="ls-pdp-desc">{stripHtml(p.shortDescription)}</div>}
            {desc
              ? <div className="ls-pdp-desc" style={{ whiteSpace: 'pre-line', maxHeight: 140, overflow: 'hidden', maskImage: 'linear-gradient(#000 70%, transparent)' }}>{desc}</div>
              : <div className="ls-pdp-desc" style={{ color: 'var(--danger)' }}>(ingen beskrivelse)</div>}
          </div>
        </div>
      </div>
      <div className="text-xs space-y-1.5">
        <p className="font-medium text-gray-700">Tjekliste</p>
        {p.issues.length === 0 && <p className="text-green-700">✓ Alt det vigtige er der</p>}
        {p.issues.map(i => (
          <p key={i.text} className={`flex gap-1.5 ${LEVEL[i.level].cls}`}><span className="font-bold w-3 shrink-0">{LEVEL[i.level].icon}</span><span>{i.text}</span></p>
        ))}
        {p.variants.length > 0 && (
          <div className="pt-2">
            <p className="font-medium text-gray-700">Varianter ({p.variants.length})</p>
            <ul className="mt-1 space-y-0.5 text-gray-600">
              {p.variants.map(v => <li key={v.label}>{v.label}<span className="text-gray-400"> · {v.suppliers.join(', ')}{v.ean ? ` · EAN ${v.ean}` : ''}</span></li>)}
            </ul>
          </div>
        )}
        <p className="pt-2 text-gray-400">Leverandører: {p.suppliers.join(', ')}. Navn, brand og beskrivelse kan rettes på produktet efter oprettelse.</p>
      </div>
    </div>
  )
}
