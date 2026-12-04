import { syncKapHornStock } from '@/lib/importers/kaphorn'
import { backgroundCronImport } from '@/lib/import-chain'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Svarer straks og kører i baggrunden (lib/import-chain.ts) — status ses på Leverandører via livstegnet
export async function GET(request: Request) {
  return backgroundCronImport(request, 'Kap-Horn', 'stock', onP => syncKapHornStock(onP))
}
