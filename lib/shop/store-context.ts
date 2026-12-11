import { cache } from 'react'
import { headers } from 'next/headers'
import { createServiceClient } from '@/lib/supabase/server'
import type { Store } from '@/lib/stores'

// Butikkens egen udgave af shoppen: kronborg.lovesailing.dk (underdomæne = butikkens slug) eller, uden
// DNS-opsætning, /butik/kronborg (sætter cookien ls_store, så resten af shoppen også er butikkens).
// middleware.ts finder butikken og sender den videre i headeren x-ls-store til sider og API.
// I butikkens udgave vises butikkens egne restsalgskampagner, forsiden er butikkens, og sidefoden viser
// butikkens adresse og åbningstider. Ordrer med butikkens priser går altid til butikken.

import { validStoreSlug, STORE_HEADER } from '@/lib/shop/store-slug'
export { STORE_HEADER, STORE_COOKIE, STORE_COOKIE_DAYS, storeSlugFromHost, validStoreSlug } from '@/lib/shop/store-slug'

export const getStoreBySlug = cache(async (slug: string): Promise<Store | null> => {
  if (!validStoreSlug(slug)) return null
  const { data, error } = await createServiceClient().from('stores').select('*').eq('slug', slug).eq('active', true).maybeSingle()
  if (error) return null
  return (data as Store | null) ?? null
})

/** Butikken, shoppen vises for lige nu (null = LoveSailing.dk). Uden for en forespørgsel: null. */
export const currentStore = cache(async (): Promise<Store | null> => {
  let slug: string | null = null
  try { slug = (await headers()).get(STORE_HEADER) } catch { return null }
  return slug ? getStoreBySlug(slug) : null
})

/** Butikkens åbningstider som én linje. */
export function hoursLine(h: Record<string, string> | null | undefined): string {
  return Object.entries(h ?? {}).map(([k, v]) => `${k} ${v}`).join(' · ')
}
