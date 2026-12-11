import { importScanmarine } from '@/lib/importers/scanmarine'
import { backgroundCronImport } from '@/lib/import-chain'

export const dynamic    = 'force-dynamic'
export const maxDuration = 300

// Svarer straks og kører i baggrunden (lib/import-chain.ts) — status ses på Leverandører via livstegnet
export async function GET(request: Request) {
  return backgroundCronImport(request, 'Scanmarine', 'products', onP => importScanmarine(onP))
}
