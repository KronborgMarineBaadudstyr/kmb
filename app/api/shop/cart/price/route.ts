import { NextResponse } from 'next/server'
import { priceCart } from '@/lib/shop/cart-pricing'

export const dynamic = 'force-dynamic'

// Offentlig (under /api/shop): kurvens priser med tilbud, sæt- og mængderabat — samme beregning som ordren.
// Body: { items: [{ id, qty }] }
export async function POST(request: Request) {
  let body: { items?: unknown }
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Ugyldig JSON' }, { status: 400 }) }
  const raw = Array.isArray(body.items) ? body.items as { id?: unknown; qty?: unknown }[] : []
  const items = raw
    .map(i => ({ id: typeof i?.id === 'string' ? i.id.slice(0, 80) : '', qty: Math.floor(Number(i?.qty)) }))
    .filter(i => i.id && Number.isFinite(i.qty) && i.qty >= 1 && i.qty <= 99)
    .slice(0, 100)
  if (!items.length) return NextResponse.json({ lines: [], applied: [], subtotal: 0, base: {}, unavailable: [] })
  const r = await priceCart(items)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.error === 'db' ? 503 : 400 })
  const { ok: _ok, ...out } = r
  void _ok
  return NextResponse.json(out)
}
