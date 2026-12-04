import { GET as getProducts } from '@/app/api/products/route'

export type CardProduct = { id: string; primary_image_url?: string | null; offer?: unknown } & Record<string, unknown>

// Kortdata for netop disse varer (samme handler som produktlisterne — pris, tilbud, outlet, billeder), i den givne rækkefølge.
// Maks 100 pr. kald.
export async function fetchCards(ids: string[]): Promise<CardProduct[]> {
  if (ids.length === 0) return []
  const params = new URLSearchParams({ shop: '1', ids: ids.slice(0, 100).join(','), per_page: String(Math.min(ids.length, 100)) })
  const res = await getProducts(new Request(`http://internal/api/products?${params.toString()}`))
  if (!res.ok) return []
  const byId = new Map(((await res.json()).data as CardProduct[] ?? []).map(p => [p.id, p]))
  return ids.map(id => byId.get(id)).filter((p): p is CardProduct => !!p)
}

// ProductCard forventer product_images
export const toCardShape = (p: CardProduct) =>
  ({ ...p, product_images: p.primary_image_url ? [{ url: p.primary_image_url, is_primary: true }] : [] })
