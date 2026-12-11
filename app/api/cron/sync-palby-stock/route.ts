import { syncPalbyStock } from '@/lib/importers/palby'
import { backgroundCronImport } from '@/lib/import-chain'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Henter kun delta-lagerfiler nyere end sidst behandlede timestamp. ?full=1 = komplet lagerfil
// (bruges fra Leverandører → "Fuld opdatering", fx ved første opsætning)
// Svarer straks og kører i baggrunden (lib/import-chain.ts) — status ses på Leverandører via livstegnet
export async function GET(request: Request) {
  const full = new URL(request.url).searchParams.get('full') === '1'
  return backgroundCronImport(request, 'Palby', 'stock', onP => syncPalbyStock(onP, { full }))
}
