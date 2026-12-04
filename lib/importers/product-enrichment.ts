/**
 * product-enrichment.ts
 *
 * Fælles helpers der beriger `products`-rækken med data fra leverandørens feed
 * når et match etableres.
 *
 * Filosofi:
 *  - Fyld kun TOMME felter — overskriv aldrig manuelle redaktioner
 *  - Kategorier er ADDITIVE — vi tilføjer aldrig, aldrig fjerner
 *  - Specifications er MERGE — nye nøgler tilføjes, eksisterende bevares
 *  - Alle funktioner er idempotente og best-effort (fejl logges, kastes ikke)
 */

import { createServiceClient } from '@/lib/supabase/server'

type Supabase = ReturnType<typeof createServiceClient>

// ── Dimensioner & vægt ────────────────────────────────────────────────────────

export type Dimensions = {
  weight?: number | null
  length?: number | null
  width?:  number | null
  height?: number | null
}

/**
 * Udfylder tomme dimensions/vægt-felter på produktet.
 * Eksisterende værdier overskrives IKKE.
 */
export async function applyDimensionsToProduct(
  productId: string,
  dims:       Dimensions,
  supabase:   Supabase,
): Promise<void> {
  if (!dims.weight && !dims.length && !dims.width && !dims.height) return

  const { data: current } = await supabase
    .from('products')
    .select('weight, length, width, height')
    .eq('id', productId)
    .single()

  if (!current) return

  const updates: Record<string, number> = {}
  if (dims.weight != null && !current.weight) updates.weight = dims.weight
  if (dims.length != null && !current.length) updates.length = dims.length
  if (dims.width  != null && !current.width)  updates.width  = dims.width
  if (dims.height != null && !current.height) updates.height = dims.height

  if (Object.keys(updates).length === 0) return

  await supabase.from('products')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', productId)
}

// ── Beskrivelser ─────────────────────────────────────────────────────────────

export type Descriptions = {
  description?:       string | null
  short_description?: string | null
}

/**
 * Udfylder tomme beskrivelse-felter på produktet.
 * Eksisterende tekster overskrives IKKE.
 */
export async function applyDescriptionsToProduct(
  productId: string,
  descs:     Descriptions,
  supabase:  Supabase,
): Promise<void> {
  if (!descs.description && !descs.short_description) return

  const { data: current } = await supabase
    .from('products')
    .select('description, short_description')
    .eq('id', productId)
    .single()

  if (!current) return

  const updates: Record<string, string> = {}
  if (descs.description       && !current.description)       updates.description       = descs.description
  if (descs.short_description && !current.short_description) updates.short_description = descs.short_description

  if (Object.keys(updates).length === 0) return

  await supabase.from('products')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', productId)
}

// ── Kategorier ───────────────────────────────────────────────────────────────

// Navnene i vores kategoritræ (kategorier + underkategorier) — hentes én gang pr. kørsel (5 min cache)
let treeCache: { at: number; names: Promise<Set<string>> } | null = null
function ourCategoryNames(supabase: Supabase): Promise<Set<string>> {
  if (!treeCache || Date.now() - treeCache.at > 5 * 60_000) {
    treeCache = { at: Date.now(), names: Promise.resolve(supabase.from('categories').select('name, subcategories').eq('active', true)).then(({ data }) => {
      const names = new Set<string>()
      for (const c of (data ?? []) as { name: string; subcategories: { name: string }[] | null }[]) {
        names.add(c.name); for (const sc of c.subcategories ?? []) if (sc?.name) names.add(sc.name)
      }
      return names
    }) }
  }
  return treeCache.names
}

/**
 * Tilføjer nye kategorier til produktet (additivt — fjerner aldrig eksisterende).
 * Kun navne fra VORES kategoritræ — leverandørens egne kategorier (fx Engholms "Ankring, Rig & Dæksudstyr")
 * kom før med ind på produkterne ved hver import og rodede strukturen til. Placering sker i Saml ens varer.
 */
export async function applyCategoriesToProduct(
  productId:  string,
  categories: string[],
  supabase:   Supabase,
): Promise<void> {
  const ours = await ourCategoryNames(supabase)
  const newCats = categories.map(c => c.trim()).filter(c => c && ours.has(c))
  if (newCats.length === 0) return

  const { data: current } = await supabase
    .from('products')
    .select('categories')
    .eq('id', productId)
    .single()

  if (!current) return

  const existing: string[] = current.categories ?? []
  const merged = [...new Set([...existing, ...newCats])]

  if (merged.length === existing.length) return // Ingen nye kategorier

  await supabase.from('products')
    .update({ categories: merged, updated_at: new Date().toISOString() })
    .eq('id', productId)
}

// ── Manufacturer SKU ─────────────────────────────────────────────────────────

/**
 * Udfylder products.manufacturer_sku hvis det er tomt.
 *
 * NB: DB-triggeren `trg_auto_original_number` (migration 030) opfanger
 * denne UPDATE automatisk og opgraderer original_number fra 'ean'/'internal_sku'
 * til 'manufacturer_sku' — ingen ekstra kode nødvendig her.
 */
export async function applyManufacturerSkuToProduct(
  productId:       string,
  manufacturerSku: string | null,
  supabase:        Supabase,
): Promise<void> {
  if (!manufacturerSku) return

  const { data: current } = await supabase
    .from('products')
    .select('manufacturer_sku')
    .eq('id', productId)
    .single()

  if (!current || current.manufacturer_sku) return // Allerede udfyldt

  await supabase.from('products')
    .update({ manufacturer_sku: manufacturerSku, updated_at: new Date().toISOString() })
    .eq('id', productId)
  // Triggeren håndterer automatisk original_number → 'manufacturer_sku'
}

// ── Specifikationer ───────────────────────────────────────────────────────────

/**
 * Merger nye nøgle-værdi specifikationer ind i products.specifications (jsonb).
 * Eksisterende nøgler overskrives IKKE.
 *
 * @param specs  Record<string, string | number | null>
 */
export async function applySpecificationsToProduct(
  productId: string,
  specs:     Record<string, string | number | null | undefined>,
  supabase:  Supabase,
): Promise<void> {
  const cleanSpecs: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(specs)) {
    if (v != null && v !== '') cleanSpecs[k] = v
  }
  if (Object.keys(cleanSpecs).length === 0) return

  const { data: current } = await supabase
    .from('products')
    .select('specifications')
    .eq('id', productId)
    .single()

  if (!current) return

  const existing: Record<string, unknown> = (current.specifications as Record<string, unknown>) ?? {}
  // Tilføj kun nøgler der ikke allerede eksisterer
  const merged: Record<string, unknown> = { ...cleanSpecs, ...existing } // existing vinder

  // Ingen ændring hvis alle nøgler allerede fandtes
  const newKeys = Object.keys(cleanSpecs).filter(k => !(k in existing))
  if (newKeys.length === 0) return

  await supabase.from('products')
    .update({ specifications: merged, updated_at: new Date().toISOString() })
    .eq('id', productId)
}

// ── Variant-attributter ───────────────────────────────────────────────────────

/**
 * Opdaterer products.attributes med variant-attributter fra leverandørens feed
 * (f.eks. Farve, Størrelse fra Kap-Horn).
 *
 * Bruges til at sikre at attributterne er synlige på produktkortet selv
 * inden varianter oprettes manuelt.
 * Eksisterende attributes berøres ikke.
 */
export async function applyVariantAttributesToProduct(
  productId:  string,
  attributes: Array<{ name: string; value: string }>,
  supabase:   Supabase,
): Promise<void> {
  if (attributes.length === 0) return

  const { data: current } = await supabase
    .from('products')
    .select('attributes')
    .eq('id', productId)
    .single()

  if (!current) return

  const existing: Array<{ name: string; value: string }> =
    Array.isArray(current.attributes) ? current.attributes : []

  const existingNames = new Set(existing.map((a: { name: string }) => a.name.toLowerCase()))
  const toAdd = attributes.filter(a => !existingNames.has(a.name.toLowerCase()))

  if (toAdd.length === 0) return

  await supabase.from('products')
    .update({ attributes: [...existing, ...toAdd], updated_at: new Date().toISOString() })
    .eq('id', productId)
}

// ── Kombineret enrichment ─────────────────────────────────────────────────────

export type ProductEnrichmentData = {
  dimensions?:          Dimensions
  descriptions?:        Descriptions
  categories?:          string[]
  manufacturerSku?:     string | null
  specifications?:      Record<string, string | number | null | undefined>
  variantAttributes?:   Array<{ name: string; value: string }>
}

/**
 * Kør alle relevant enrichment-operationer for et produkt-match i ét kald.
 * Alle operationer er parallelle og best-effort.
 */
export async function enrichMatchedProduct(
  productId: string,
  data:      ProductEnrichmentData,
  supabase:  Supabase,
): Promise<void> {
  const ops: Promise<void>[] = []

  if (data.dimensions)
    ops.push(applyDimensionsToProduct(productId, data.dimensions, supabase))

  if (data.descriptions)
    ops.push(applyDescriptionsToProduct(productId, data.descriptions, supabase))

  if (data.categories?.length)
    ops.push(applyCategoriesToProduct(productId, data.categories, supabase))

  if (data.manufacturerSku)
    ops.push(applyManufacturerSkuToProduct(productId, data.manufacturerSku, supabase))

  if (data.specifications && Object.keys(data.specifications).length > 0)
    ops.push(applySpecificationsToProduct(productId, data.specifications, supabase))

  if (data.variantAttributes?.length)
    ops.push(applyVariantAttributesToProduct(productId, data.variantAttributes, supabase))

  await Promise.all(ops)
}

// ── Hele batchen på én gang ───────────────────────────────────────────────────
// Samme regler som funktionerne ovenfor, men med ét opslag af produkterne og ét af billederne for hele
// batchen i stedet for 5–6 kald pr. vare. Opdateringerne for et produkt samles til én UPDATE (før kunne
// beskrivelse, kategorier og specifikationer for samme produkt skrives samtidig af hver sit kald).

export type ProductSnapshot = {
  weight?: number | null; length?: number | null; width?: number | null; height?: number | null
  description?: string | null; short_description?: string | null
  categories?: string[] | null
  manufacturer_sku?: string | null
  specifications?: Record<string, unknown> | null
  attributes?: Array<{ name: string; value: string }> | null
}

// Ren funktion: hvilke felter berigelsen udfylder på produktet. `current` opdateres, så flere leverandørvarer
// til samme produkt i samme batch bygger videre på hinanden.
export function planEnrichment(
  current: ProductSnapshot, data: ProductEnrichmentData, ourCategories: Set<string>,
): Record<string, unknown> {
  const updates: Record<string, unknown> = {}
  const set = (k: keyof ProductSnapshot, v: unknown) => { updates[k] = v; (current as Record<string, unknown>)[k] = v }

  const d = data.dimensions
  if (d) for (const k of ['weight', 'length', 'width', 'height'] as const) {
    if (d[k] != null && !current[k]) set(k, d[k])
  }
  const ds = data.descriptions
  if (ds?.description       && !current.description)       set('description', ds.description)
  if (ds?.short_description && !current.short_description) set('short_description', ds.short_description)

  if (data.categories?.length) {
    const existing = current.categories ?? []
    const merged = [...new Set([...existing, ...data.categories.map(c => c.trim()).filter(c => c && ourCategories.has(c))])]
    if (merged.length > existing.length) set('categories', merged)
  }
  if (data.manufacturerSku && !current.manufacturer_sku) set('manufacturer_sku', data.manufacturerSku)

  if (data.specifications) {
    const clean: Record<string, string | number> = {}
    for (const [k, v] of Object.entries(data.specifications)) if (v != null && v !== '') clean[k] = v
    const existing = current.specifications ?? {}
    if (Object.keys(clean).some(k => !(k in existing))) set('specifications', { ...clean, ...existing })
  }
  if (data.variantAttributes?.length) {
    const existing = Array.isArray(current.attributes) ? current.attributes : []
    const names = new Set(existing.map(a => a.name.toLowerCase()))
    const toAdd = data.variantAttributes.filter(a => !names.has(a.name.toLowerCase()))
    if (toAdd.length) set('attributes', [...existing, ...toAdd])
  }
  return updates
}

export type EnrichEntry = {
  productId: string
  data:      ProductEnrichmentData
  images?:   Array<{ url: string; alt: string; is_primary: boolean }>
  source:    string
}

const ENRICH_COLS = 'id, weight, length, width, height, description, short_description, categories, manufacturer_sku, specifications, attributes'

// Beriger alle produkterne i batchen og kopierer leverandørbilleder (samme regler som syncImagesToProduct).
// Best effort: fejl returneres som tekster (til importens fejllog), kastes ikke.
export async function enrichProductsBatch(supabase: Supabase, entries: EnrichEntry[]): Promise<string[]> {
  if (entries.length === 0) return []
  const errors: string[] = []
  const ids = [...new Set(entries.map(e => e.productId))]
  const wantImages = entries.some(e => e.images?.length)

  const products = new Map<string, ProductSnapshot>()
  const images = new Map<string, { url: string; is_primary: boolean }[]>()
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const { data, error } = await supabase.from('products').select(ENRICH_COLS).in('id', chunk)
    if (error) { errors.push(`berigelse: kunne ikke hente produkter: ${error.message}`); return errors }
    for (const p of (data ?? []) as unknown as (ProductSnapshot & { id: string })[]) products.set(p.id, p)
  }
  if (wantImages) {
    const withImages = [...new Set(entries.filter(e => e.images?.length).map(e => e.productId))]
    for (let i = 0; i < withImages.length; i += 100) {
      const chunk = withImages.slice(i, i + 100)
      for (let page = 0; ; page++) {
        const { data, error } = await supabase.from('product_images').select('id, product_id, url, is_primary')
          .in('product_id', chunk).order('id').range(page * 1000, page * 1000 + 999)
        if (error) { errors.push(`billeder: kunne ikke hente eksisterende: ${error.message}`); return errors }
        for (const r of (data ?? []) as { product_id: string; url: string; is_primary: boolean }[]) {
          const l = images.get(r.product_id); if (l) l.push(r); else images.set(r.product_id, [r])
        }
        if (!data || data.length < 1000) break
      }
    }
  }

  const ours = await ourCategoryNames(supabase)
  const updates = new Map<string, Record<string, unknown>>()
  const newImages: Record<string, unknown>[] = []
  for (const e of entries) {
    const current = products.get(e.productId)
    if (!current) continue
    const u = planEnrichment(current, e.data, ours)
    if (Object.keys(u).length) updates.set(e.productId, { ...(updates.get(e.productId) ?? {}), ...u })

    if (e.images?.length) {
      const existing = images.get(e.productId) ?? []
      const urls = new Set(existing.map(r => r.url))
      const hasPrimary = existing.some(r => r.is_primary)
      const add = e.images.filter(img => img.url && !urls.has(img.url)).map((img, idx) => ({
        product_id: e.productId, url: img.url, alt_text: img.alt || null,
        is_primary: !hasPrimary && idx === 0, position: existing.length + idx, source: e.source, storage_path: null,
      }))
      newImages.push(...add)
      images.set(e.productId, [...existing, ...add.map(a => ({ url: a.url, is_primary: a.is_primary }))])
    }
  }

  const now = new Date().toISOString()
  await runPool([...updates], 10, async ([id, u]) => {
    const { error } = await supabase.from('products').update({ ...u, updated_at: now }).eq('id', id)
    if (error) errors.push(`berigelse af produkt ${id}: ${error.message}`)
  })

  if (newImages.length) {
    const { error } = await supabase.from('product_images').insert(newImages)
    if (error) {
      // Én dårlig række må ikke stoppe resten — prøv pr. produkt, og log fejlene som før
      const byProduct = new Map<string, Record<string, unknown>[]>()
      for (const r of newImages) { const k = r.product_id as string; byProduct.set(k, [...(byProduct.get(k) ?? []), r]) }
      await runPool([...byProduct], 10, async ([productId, rows]) => {
        const { error: e2 } = await supabase.from('product_images').insert(rows)
        if (!e2) return
        errors.push(`billeder til produkt ${productId}: ${e2.message}`)
        await supabase.from('import_change_log').insert({
          supplier_id: null, product_id: productId, field_name: 'product_images', change_type: 'image_sync_error',
          new_value: JSON.stringify({ source: rows[0].source, urls: rows.map(r => r.url), error: e2.message }), changed_at: now,
        }).then(() => {}, () => {})
      })
    }
  }
  return errors
}

// Kører fn på alle elementer med højst n samtidige kald
export async function runPool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++])
  }))
}
