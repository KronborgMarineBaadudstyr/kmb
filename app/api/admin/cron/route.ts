import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { isCronPath } from '@/lib/cron-schedule'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// GET: er de automatiske kørsler sat op? Vercel kalder /api/cron/* med "Authorization: Bearer <CRON_SECRET>".
// Mangler CRON_SECRET på serveren, afviser cron-ruterne alle kald (401), og intet kører om natten.
export async function GET() {
  const denied = await requireAdmin(); if (denied) return denied
  return NextResponse.json({
    secret: !!process.env.CRON_SECRET,
    env: process.env.VERCEL_ENV ?? 'lokal',
  })
}

// POST { path, full?, resume? }: start en automatisk kørsel nu — samme vej som Vercels natlige kald (cron-ruten, i baggrunden
// og i dele på serveren uden browseren). Bruges til at teste opsætningen og til store importer som Engholm.
export async function POST(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const { path, full, resume } = await request.json().catch(() => ({})) as { path?: string; full?: boolean; resume?: boolean }
  if (!path || !isCronPath(path)) return NextResponse.json({ error: 'Ukendt kørsel' }, { status: 400 })
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET er ikke sat på serveren — se vejledningen øverst på siden' }, { status: 400 })
  const url = new URL(path, request.url)
  if (full && path === '/api/cron/sync-palby-stock') url.searchParams.set('full', '1')
  if (resume) url.searchParams.set('continue', '1')   // fortsæt en opdelt kørsel, der gik i stå (lib/import-chain.ts)
  url.searchParams.set('by', resume ? 'resume' : 'manual')   // vises pr. del på Leverandører (og kørslen står som Manuel)
  const headers: Record<string, string> = { Authorization: `Bearer ${secret}` }
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(285_000) })
    const text = await r.text()
    return NextResponse.json({ status: r.status, ok: r.ok, body: text.slice(0, 300) }, { status: r.ok ? 200 : 502 })
  } catch (e) {
    return NextResponse.json({ error: `Kaldet fejlede: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 })
  }
}
