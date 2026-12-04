import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { runAutoConfirm } from '@/lib/auto-confirm'

export const dynamic    = 'force-dynamic'
export const maxDuration = 60

// POST /api/matching/auto-confirm — samme regler som pipelinen (lib/auto-confirm.ts)
export async function POST() {
  const denied = await requireAdmin(); if (denied) return denied
  try {
    const r = await runAutoConfirm(createServiceClient())
    return NextResponse.json({ ok: true, auto_confirmed: r.ean + r.parent_sku + r.single, total_checked: r.checked, ...r })
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 })
  }
}
