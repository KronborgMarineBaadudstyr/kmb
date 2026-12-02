'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { PRICE_WINDOW_DAYS, type PriceSeries } from '@/lib/shop/price-history'

// Prisudvikling på produktsiden: trinvis linje (en pris gælder til næste ændring), markør ved hver ændring,
// krydshår + tooltip ved hover/berøring, og en tabel med alle ændringer (samme data uden graf).
// Én serie → ingen forklaring; titlen siger hvad det er. Farver fra designguiden (navy på hvid).

const kr = (n: number) => n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.'
const day = (iso: string) => new Date(iso).toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: 'numeric' })
const H = 200
const PAD = { top: 16, right: 16, bottom: 28, left: 64 }

function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo || hi || 1
  const raw = span / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100)
  return out
}

export function PriceChart({ series }: { series: PriceSeries }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  const [hover, setHover] = useState<number | null>(null)   // index i points

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pts = series.points
  const geo = useMemo(() => {
    if (!w) return null
    const t0 = new Date(pts[0].at).getTime()
    const t1 = Math.max(new Date(pts[pts.length - 1].at).getTime(), t0 + 86_400_000)
    const lo0 = series.lowest, hi0 = series.highest
    const pad = hi0 > lo0 ? (hi0 - lo0) * 0.25 : hi0 * 0.1
    const lo = Math.max(0, lo0 - pad), hi = hi0 + pad
    const iw = w - PAD.left - PAD.right, ih = H - PAD.top - PAD.bottom
    const x = (iso: string) => PAD.left + ((new Date(iso).getTime() - t0) / (t1 - t0)) * iw
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * ih
    let d = `M${x(pts[0].at)},${y(pts[0].price)}`
    for (let i = 1; i < pts.length; i++) d += `H${x(pts[i].at)}V${y(pts[i].price)}`
    return { x, y, d, ticks: niceTicks(lo, hi).filter(v => v >= lo && v <= hi), t0, t1, iw }
  }, [w, pts, series.lowest, series.highest])

  // Ændringspunkter (ikke udgangspunktet og ikke "i dag"-punktet)
  const changeIdx = pts.map((_, i) => i).filter(i => i > 0 && i < pts.length - 1 && pts[i].price !== pts[i - 1].price)

  function onMove(clientX: number) {
    if (!geo || !wrap.current) return
    const px = clientX - wrap.current.getBoundingClientRect().left
    const t = geo.t0 + ((px - PAD.left) / geo.iw) * (geo.t1 - geo.t0)
    let idx = 0
    for (let i = 0; i < pts.length - 1; i++) if (new Date(pts[i].at).getTime() <= t) idx = i
    setHover(Math.min(idx, pts.length - 2 < 0 ? 0 : pts.length - 2))
  }

  const hp = hover !== null ? pts[hover] : null
  const hx = geo && hover !== null ? Math.min(Math.max(PAD.left, geo.x(pts[hover].at)), w - PAD.right) : 0

  return (
    <section className="ls-pricechart" aria-labelledby="ls-pricechart-title">
      <h2 id="ls-pricechart-title" className="ls-pricechart-title">Prisudvikling · {PRICE_WINDOW_DAYS} dage</h2>
      <dl className="ls-pricechart-stats">
        <div><dt>Pris nu</dt><dd>{kr(series.current)}</dd></div>
        <div><dt>Laveste pris de seneste 30 dage</dt><dd>{kr(series.lowest30)}</dd></div>
        <div><dt>Laveste / højeste i perioden</dt><dd>{series.lowest === series.highest ? kr(series.lowest) : `${kr(series.lowest)} / ${kr(series.highest)}`}</dd></div>
      </dl>

      <div ref={wrap} className="ls-pricechart-plot"
        onMouseMove={e => onMove(e.clientX)} onMouseLeave={() => setHover(null)}
        onTouchStart={e => onMove(e.touches[0].clientX)} onTouchMove={e => onMove(e.touches[0].clientX)}>
        {geo && (
          <svg width={w} height={H} role="img"
            aria-label={`Prisudvikling fra ${day(series.since)} til i dag: ${series.changes === 0 ? `uændret ${kr(series.current)}` : `${series.changes} ændringer, laveste ${kr(series.lowest)}, højeste ${kr(series.highest)}, nu ${kr(series.current)}`}`}>
            {geo.ticks.map(v => (
              <g key={v}>
                <line x1={PAD.left} x2={w - PAD.right} y1={geo.y(v)} y2={geo.y(v)} className="ls-pricechart-grid" />
                <text x={PAD.left - 8} y={geo.y(v)} dy="0.32em" textAnchor="end" className="ls-pricechart-axis">
                  {v.toLocaleString('da-DK', { maximumFractionDigits: v % 1 ? 2 : 0 })}
                </text>
              </g>
            ))}
            <text x={PAD.left} y={H - 6} className="ls-pricechart-axis">{day(pts[0].at)}</text>
            <text x={w - PAD.right} y={H - 6} textAnchor="end" className="ls-pricechart-axis">I dag</text>

            <path d={geo.d} className="ls-pricechart-line" />
            {changeIdx.map(i => <circle key={i} cx={geo.x(pts[i].at)} cy={geo.y(pts[i].price)} r={4} className="ls-pricechart-dot" />)}
            <circle cx={geo.x(pts[pts.length - 1].at)} cy={geo.y(series.current)} r={4.5} className="ls-pricechart-dot" />

            {hp && (
              <g pointerEvents="none">
                <line x1={hx} x2={hx} y1={PAD.top} y2={H - PAD.bottom} className="ls-pricechart-cross" />
                <circle cx={hx} cy={geo.y(hp.price)} r={5} className="ls-pricechart-dot" />
              </g>
            )}
          </svg>
        )}
        {geo && hp && hover !== null && (
          <div className="ls-pricechart-tip" style={{ left: Math.min(Math.max(hx, 90), w - 90) }}>
            <strong>{kr(hp.price)}</strong>
            <span>{day(hp.at)}{hover + 1 < pts.length - 1 ? ` – ${day(pts[hover + 1].at)}` : ' – i dag'}</span>
          </div>
        )}
      </div>

      {series.changes === 0
        ? <p className="ls-pricechart-note">Prisen har været uændret siden {day(series.since)}.</p>
        : (
          <details className="ls-pricechart-table">
            <summary>Se prisændringerne ({series.changes})</summary>
            <table>
              <thead><tr><th scope="col">Fra dato</th><th scope="col">Pris</th></tr></thead>
              <tbody>
                {pts.slice(0, -1).map((p, i) => ({ p, i })).filter(({ p, i }) => i === 0 || p.price !== pts[i - 1].price).reverse().map(({ p }) => (
                  <tr key={p.at}><td>{day(p.at)}</td><td>{kr(p.price)}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
    </section>
  )
}
