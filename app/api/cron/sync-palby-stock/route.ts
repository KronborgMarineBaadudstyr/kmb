import { syncPalbyStock } from '@/lib/importers/palby'
import { trackImport } from '@/lib/import-run'
import { verifyCronRequest } from '@/lib/cron-auth'
import { NextResponse } from 'next/server'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Henter kun delta-lagerfiler nyere end sidst behandlede timestamp. ?full=1 = komplet lagerfil
// (bruges fra Leverandører → "Fuld opdatering", fx ved første opsætning)
export async function GET(request: Request) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let updated = 0, errors = 0
  const full = new URL(request.url).searchParams.get('full') === '1'

  try {
    await trackImport({ supplier: 'Palby', source: 'cron', kind: 'stock' }, onP => syncPalbyStock(onP, { full }), p => {
      updated = p.updated ?? 0; errors = p.errors ?? 0
    })  // kun delta-filer

    console.log(`[cron] Palby lagersync done — updated:${updated} errors:${errors}`)
    return NextResponse.json({ ok: true, updated, errors })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[cron] Palby lagersync fejl:', msg)
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
