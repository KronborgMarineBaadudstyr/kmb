import { syncComstedtStock } from '@/lib/importers/comstedt'
import { backgroundCronImport } from '@/lib/import-chain'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Svarer straks og kører i baggrunden (lib/import-chain.ts) — status ses på Leverandører via livstegnet
export async function GET(request: Request) {
  return backgroundCronImport(request, 'Comstedt', 'stock', onP => syncComstedtStock(onP))
}
