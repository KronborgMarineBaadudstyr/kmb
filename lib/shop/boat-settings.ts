import { cache } from 'react'
import { createServiceClient } from '@/lib/supabase/server'
import { isBoatSlug, type BoatSlug } from '@/lib/shop/boat-types'
import { isMissingTable } from '@/lib/db-errors'

// Billeder til bådtyperne (Sejlbåd / Motorbåd): baggrund på forsidens bådknapper og hero på /sejlbaad og /motorbaad.
// Sættes i Sortiment → Bådtyper. Gemmes i store_settings.data.boats (migration 067 — jsonb, så ingen ny migration):
//   { boats: { sejlbaad: { image_url }, motorbaad: { image_url } } }
// Butiksoplysninger gemmer i samme række og fletter, så de to ikke overskriver hinanden.

export type BoatImages = Record<BoatSlug, string | null>
const EMPTY: BoatImages = { sejlbaad: null, motorbaad: null }

async function readData(): Promise<{ data: Record<string, unknown>; ok: boolean; error: string | null }> {
  const { data, error } = await createServiceClient().from('store_settings').select('data').eq('id', 'store').maybeSingle()
  if (error) return { data: {}, ok: false, error: isMissingTable(error) ? 'Kør migration 067_store_settings.sql i Supabase først' : error.message }
  return { data: (data?.data as Record<string, unknown>) ?? {}, ok: true, error: null }
}

export function boatImagesFrom(data: Record<string, unknown>): BoatImages {
  const boats = (data.boats ?? {}) as Record<string, { image_url?: unknown }>
  const url = (s: BoatSlug) => { const u = boats[s]?.image_url; return typeof u === 'string' && u.trim() ? u.trim() : null }
  return { sejlbaad: url('sejlbaad'), motorbaad: url('motorbaad') }
}

export const getBoatImages = cache(async (): Promise<BoatImages> => {
  const { data, ok } = await readData()
  return ok ? boatImagesFrom(data) : EMPTY
})

export async function setBoatImage(slug: string, imageUrl: string | null, by: string | null): Promise<string | null> {
  if (!isBoatSlug(slug)) return 'Ukendt bådtype'
  const { data, ok, error: readError } = await readData()
  if (!ok) return readError
  const boats = { ...((data.boats ?? {}) as Record<string, unknown>), [slug]: { image_url: imageUrl } }
  const { error } = await createServiceClient().from('store_settings').upsert({
    id: 'store', data: { ...data, boats }, updated_at: new Date().toISOString(), updated_by: by,
  })
  return error ? error.message : null
}
