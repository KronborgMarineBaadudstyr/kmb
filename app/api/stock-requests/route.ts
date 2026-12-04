import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { createStockRequest } from '@/lib/purchasing'

export const dynamic = 'force-dynamic'

// POST /api/stock-requests — bestil en vare hjem til eget lager. Body: { product_id, variant_id?, qty, note? }
// Kommer på Indkøb under leverandøren (samme regler som varerne til kundeordrer).
export async function POST(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const admin = await getCurrentAdmin()
  let body: { product_id?: string; variant_id?: string | null; qty?: number; note?: string | null }
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Ugyldig JSON' }, { status: 400 }) }
  const err = await createStockRequest({ product_id: String(body.product_id ?? ''), variant_id: body.variant_id ?? null, qty: Number(body.qty), note: body.note ?? null }, admin?.email ?? 'admin')
  if (err) return NextResponse.json({ error: err }, { status: 400 })
  return NextResponse.json({ ok: true })
}
