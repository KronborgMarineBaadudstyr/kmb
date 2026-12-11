import { createServiceClient } from '@/lib/supabase/server'
import { currentStore } from '@/lib/shop/store-context'
import { todayDk } from '@/lib/shop/offers'
import { fetchCards, type CardProduct } from '@/lib/shop/product-cards'

// Kampagne-banner på forsiden (venstre side af hero'en). Admin sætter flueben "Vis på forsiden" på en kampagne
// (/admin/tilbud, campaigns.show_on_frontpage — migration 080) og kan give den billede og tekst.
// Forsiden viser ÉN af de kørende kampagner, tilfældigt valgt ved hver visning. Kampagnen linker til /kampagne/<id>.
//
// Kørende = samme regler som shoppen bruger for at vise kampagnen:
//   • tilbud (type 'individual'): status Aktiv, start ≤ i dag ≤ slut, og mindst én vare vises faktisk med tilbud
//     (reglerne for prismarkedsføring — ellers ville banneret love et tilbud, shoppen ikke viser)
//   • mængderabat/sæt: status Aktiv, start ≤ i dag, slut valgfri
//   • sæt fra den gamle Bundler-side (record_type 'bundle'): is_active + starts_at/ends_at

export type CampaignRow = {
  id: string; name: string; description: string | null; type: string | null; record_type: string | null
  status: string | null; is_active: boolean | null
  start_date: string | null; end_date: string | null; starts_at: string | null; ends_at: string | null
  banner_image_url?: string | null; banner_text?: string | null; show_on_frontpage?: boolean | null
  campaign_products: { product_id: string }[]
}

export type CampaignKind = 'offer' | 'qty' | 'kit'
export const kindOf = (c: Pick<CampaignRow, 'type' | 'record_type'>): CampaignKind =>
  c.record_type === 'bundle' || c.type === 'bundle_kit' ? 'kit' : c.type === 'bundle_qty' ? 'qty' : 'offer'
export const KIND_LABEL: Record<CampaignKind, string> = { offer: 'Tilbud', qty: 'Mængderabat', kit: 'Sæt' }

// Ren funktion: kører kampagnen i dag (datoer og status)? Tilbuddenes regler tjekkes separat.
export function isLive(c: CampaignRow, now = new Date()): boolean {
  if (c.campaign_products.length === 0) return false
  if (c.record_type === 'bundle') {
    if (c.is_active === false) return false
    if (c.starts_at && Date.parse(c.starts_at) > now.getTime()) return false
    if (c.ends_at && Date.parse(c.ends_at) < now.getTime()) return false
    return true
  }
  const today = todayDk(now)
  if (c.status !== 'active' || !c.start_date || c.start_date > today) return false
  if (c.end_date && c.end_date < today) return false
  if (kindOf(c) === 'offer' && !c.end_date) return false   // tilbud skal have slutdato (vises som "t.o.m.")
  return true
}

const SELECT_BASE = 'id, name, description, type, record_type, status, is_active, start_date, end_date, starts_at, ends_at, campaign_products ( product_id )'
const SELECT = `${SELECT_BASE}, banner_image_url, banner_text, show_on_frontpage`

export type Banner = { id: string; name: string; text: string | null; image: string | null; href: string; kind: CampaignKind; end_date: string | null }

function toBanner(c: CampaignRow): Banner {
  return {
    id: c.id, name: c.name, text: c.banner_text?.trim() || c.description?.trim() || null, image: c.banner_image_url ?? null,
    href: `/kampagne/${c.id}`, kind: kindOf(c), end_date: c.record_type === 'bundle' ? c.ends_at?.slice(0, 10) ?? null : c.end_date,
  }
}

// Varerne i en kørende kampagne, som kort. Tilbud: kun varer der faktisk vises med tilbud.
export async function campaignCards(c: CampaignRow): Promise<CardProduct[]> {
  const cards = await fetchCards([...new Set(c.campaign_products.map(cp => cp.product_id))].slice(0, 100))
  return kindOf(c) === 'offer' ? cards.filter(p => p.offer) : cards
}

// Butikkernes egne kampagner (campaigns.store_id, migration 094): id → butik. Tom før migrationen.
async function storeCampaigns(): Promise<Map<string, string>> {
  const { data, error } = await createServiceClient().from('campaigns').select('id, store_id').not('store_id', 'is', null).limit(1000)
  if (error) return new Map()
  return new Map(((data ?? []) as { id: string; store_id: string }[]).map(r => [r.id, r.store_id]))
}

// LoveSailing.dk's forside: kun LoveSailings egne kampagner (butikkernes restsalg vises på butikkens side)
export async function pickFrontpageBanner(): Promise<Banner | null> {
  const { data, error } = await createServiceClient().from('campaigns').select(SELECT).eq('show_on_frontpage', true).limit(50)
  if (error) return null   // migration 080 ikke kørt
  const own = await storeCampaigns()
  const live = ((data ?? []) as unknown as CampaignRow[]).filter(c => isLive(c) && !own.has(c.id))
  // Tilfældig rækkefølge; første der har noget at vise, vinder
  for (let i = live.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [live[i], live[j]] = [live[j], live[i]] }
  for (const c of live) {
    if (kindOf(c) !== 'offer' || (await campaignCards(c)).length > 0) return toBanner(c)
  }
  return null
}

// Kampagnesiden (/kampagne/<id>) — kun kørende kampagner
export async function getLiveCampaign(id: string): Promise<{ campaign: CampaignRow; banner: Banner } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const supabase = createServiceClient()
  let res = await supabase.from('campaigns').select(SELECT).eq('id', id).maybeSingle()
  if (res.error) res = await supabase.from('campaigns').select(SELECT_BASE).eq('id', id).maybeSingle()
  const c = res.data as unknown as CampaignRow | null
  if (!c || !isLive(c)) return null
  // En butiks kampagne vises kun i butikkens udgave af shoppen
  const storeId = (await storeCampaigns()).get(c.id)
  if (storeId && storeId !== (await currentStore())?.id) return null
  return { campaign: c, banner: toBanner(c) }
}
