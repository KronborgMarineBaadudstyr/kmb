import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { listPalbyFtp } from '@/lib/importers/palby'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/suppliers/palby/ftp-files — filer på Palbys FTP + produktfilens kolonner (kun læsning)
export async function GET() {
  const denied = await requireAdmin(); if (denied) return denied
  try {
    return NextResponse.json(await listPalbyFtp())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
  }
}
