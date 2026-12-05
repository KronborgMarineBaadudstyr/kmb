import { after, NextResponse } from 'next/server'
import { verifyCronRequest } from '@/lib/cron-auth'
import { createServiceClient } from '@/lib/supabase/server'
import { runPart } from '@/lib/import-chain'
import { RESUMABLE, findStalled } from '@/lib/import-resume'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Om natten to gange i timen (vercel.json — 14 daglige jobs med ?slot=, fordi Hobby-planen kun tillader daglige cron-jobs): fortsætter opdelte produktimporter, der står stille. Vercel stopper en kæde
// af dele, der kalder sig selv, efter 3–4 kald (HTTP 508) — her starter en ny kæde fra det gemte varenummer.
// Delene køres direkte her (ikke via HTTP), så kæden får sine fulde 3–4 kald.
export async function GET(request: Request) {
  if (!verifyCronRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const stalled = await findStalled(createServiceClient())
  const origin = new URL(request.url).origin
  for (const supplier of stalled) {
    const r = RESUMABLE[supplier]
    after(() => runPart({ base: origin, path: r.path, supplier, kind: 'products', run: r.run, resumable: true, resume: true, startedBy: 'pickup' }))
  }
  console.log(`[cron] continue-imports: ${stalled.length ? stalled.join(', ') : 'intet at fortsætte'}`)
  return NextResponse.json({ ok: true, resumed: stalled }, { status: stalled.length ? 202 : 200 })
}
