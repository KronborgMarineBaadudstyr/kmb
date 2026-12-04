import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/api-admin'
import { loadCleanupOverview } from '@/lib/product-cleanup'

export const dynamic = 'force-dynamic'

// GET /api/cleanup — fremmede kategorinavne + antal produkter pr. mangel (/admin/oprydning)
export async function GET() {
  const denied = await requireAdmin(); if (denied) return denied
  try {
    return NextResponse.json(await loadCleanupOverview(createServiceClient()))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
