import { createServiceClient } from '@/lib/supabase/server'
import { todayDk } from '@/lib/shop/offers'
import { fetchCards, type CardProduct } from '@/lib/shop/product-cards'

// Butikkens egne restsalgskampagner (campaigns.store_id, migration 094) som kort til butikkens forside.
// Kortene hentes i butikkens udgave af shoppen, så de får butikkens pris (lib/shop/offers.ts) — og kun varer,
// butikken faktisk har på ledigt lager med en gyldig restsalgspris, vises.
export async function storeClearanceCards(storeId: string): Promise<CardProduct[]> {
  const today = todayDk()
  const { data, error } = await createServiceClient().from('campaigns')
    .select('id, start_date, end_date, status, campaign_products ( product_id )')
    .eq('store_id', storeId).eq('type', 'individual').eq('status', 'active')
    .lte('start_date', today)
  if (error) return []
  type C = { end_date: string | null; campaign_products: { product_id: string }[] }
  const ids = [...new Set(((data ?? []) as C[])
    .filter(c => !c.end_date || c.end_date >= today)
    .flatMap(c => (c.campaign_products ?? []).map(cp => cp.product_id)))]
  const cards = await fetchCards(ids.slice(0, 100))
  return cards.filter(p => (p.offer as { store?: boolean } | null | undefined)?.store)
}
