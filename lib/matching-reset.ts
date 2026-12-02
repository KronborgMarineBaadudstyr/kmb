import { createServiceClient } from '@/lib/supabase/server'

// Slet produkter oprettet i Saml ens varer, så leverandørvarerne kommer ind som nye igen.
// Et produkt hører hertil, hvis en staging_match_groups-række peger på det (product_id) — både "Samme vare" og "Varianter".
// Efter sletning:
//   - leverandørvarerne (supplier_product_staging) sættes tilbage til 'pending_review' uden produkt og uden gruppe,
//     så de ligger i Nye varer og kommer med, næste gang matching køres (importen rører ikke status på behandlede rækker)
//   - grupperne slettes (admins valg af navn/varianter/egenskaber forsvinder med dem)
//   - produktets varianter, leverandørkoblinger, billeder, prishistorik og kampagnelinjer slettes med (ON DELETE CASCADE)
// Ordrer der har solgt produktet beholder deres linjer, men linjerne peger på et produkt der ikke findes længere,
// så salget forsvinder fra salgsanalysen (sales_lines joiner på products). Kassesalg kan kobles igen med
// "Opdatér koblinger" på Importér gamle ordrer, når produkterne er oprettet igen.

export type MatchCreatedProduct = {
  id:            string
  name:          string
  internal_sku:  string | null
  status:        string
  created_at:    string
  own_stock:     number
  create_as:     'same' | 'variants' | null
  match_method:  string
  variants:      number
  staging_items: number
  sales_lines:   number | null   // null = kunne ikke tælles (migration 074 mangler)
  orders:        number | null
}

const BATCH = 100
const chunks = <T,>(a: T[], n = BATCH) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

type GroupRow = { id: string; product_id: string; create_as: 'same' | 'variants' | null; match_method: string }

async function matchGroups(): Promise<GroupRow[]> {
  const supabase = createServiceClient()
  const out: GroupRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('staging_match_groups')
      .select('id, product_id, create_as, match_method')
      .not('product_id', 'is', null)
      .order('id').range(from, from + 999)
    if (error) throw new Error(`Kunne ikke læse grupper: ${error.message}`)
    out.push(...(data as GroupRow[]))
    if (!data || data.length < 1000) break
  }
  return out
}

// Tæller rækker pr. nøgle i en tabel/view, side for side (Supabase giver maks 1000 rækker pr. kald).
async function countBy(table: string, column: string, ids: string[], extra = ''): Promise<Map<string, { n: number; distinct: Set<string> }>> {
  const supabase = createServiceClient()
  const out = new Map<string, { n: number; distinct: Set<string> }>()
  for (const part of chunks(ids)) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table).select(extra ? `${column}, ${extra}` : column)
        .in(column, part).range(from, from + 999)
      if (error) throw new Error(`Kunne ikke læse ${table}: ${error.message}`)
      for (const r of (data ?? []) as unknown as Record<string, string>[]) {
        const e = out.get(r[column]) ?? { n: 0, distinct: new Set<string>() }
        e.n++
        if (extra) e.distinct.add(r[extra])
        out.set(r[column], e)
      }
      if (!data || data.length < 1000) break
    }
  }
  return out
}

// Salg pr. produkt i ét kald (RPC fra migration 074 — gennemløber ordrerne én gang). null hvis funktionen mangler.
async function salesCounts(ids: string[]): Promise<Map<string, { lines: number; orders: number }> | null> {
  const { data, error } = await createServiceClient().rpc('product_sales_counts', { p_ids: ids })
  if (error) { console.error('product_sales_counts:', error.message); return null }
  return new Map((data as { product_id: string; line_count: number; order_count: number }[])
    .map(r => [r.product_id, { lines: r.line_count, orders: r.order_count }]))
}

export async function listMatchCreatedProducts(): Promise<MatchCreatedProduct[]> {
  const supabase = createServiceClient()
  const groups = await matchGroups()
  const byProduct = new Map<string, GroupRow>()
  for (const g of groups) if (!byProduct.has(g.product_id)) byProduct.set(g.product_id, g)
  const ids = [...byProduct.keys()]
  if (!ids.length) return []

  const products: { id: string; name: string; internal_sku: string | null; status: string; created_at: string; own_stock_quantity: number | null }[] = []
  for (const part of chunks(ids)) {
    const { data, error } = await supabase.from('products')
      .select('id, name, internal_sku, status, created_at, own_stock_quantity').in('id', part)
    if (error) throw new Error(`Kunne ikke læse produkter: ${error.message}`)
    products.push(...(data ?? []))
  }

  const [variants, staging, sales] = await Promise.all([
    countBy('product_variants', 'product_id', ids),
    countBy('supplier_product_staging', 'matched_product_id', ids),
    salesCounts(ids),
  ])

  return products.map(p => {
    const g = byProduct.get(p.id)!
    return {
      id: p.id, name: p.name, internal_sku: p.internal_sku, status: p.status, created_at: p.created_at,
      own_stock: p.own_stock_quantity ?? 0,
      create_as: g.create_as, match_method: g.match_method,
      variants: variants.get(p.id)?.n ?? 0,
      staging_items: staging.get(p.id)?.n ?? 0,
      sales_lines: sales ? sales.get(p.id)?.lines ?? 0 : null,
      orders: sales ? sales.get(p.id)?.orders ?? 0 : null,
    }
  }).sort((a, b) => b.created_at.localeCompare(a.created_at))
}

export type ResetResult = { deleted: number; staging_reset: number; groups_deleted: number; errors: string[] }

export async function deleteMatchCreatedProducts(requested: string[]): Promise<ResetResult> {
  const supabase = createServiceClient()
  const groups = await matchGroups()
  // Kun produkter der faktisk er oprettet i Saml ens varer kan slettes herfra.
  const allowed = new Set(groups.map(g => g.product_id))
  const ids = [...new Set(requested)].filter(id => allowed.has(id))
  const result: ResetResult = { deleted: 0, staging_reset: 0, groups_deleted: 0, errors: [] }
  const now = new Date().toISOString()

  for (const part of chunks(ids)) {
    const groupIds = groups.filter(g => part.includes(g.product_id)).map(g => g.id)

    // 1. Leverandørvarerne tilbage til Nye varer: koblet til produktet, eller medlem af gruppen (undtagen afviste).
    const reset = { status: 'pending_review', matched_product_id: null, match_group_id: null, updated_at: now }
    const a = await supabase.from('supplier_product_staging').update(reset)
      .in('matched_product_id', part).neq('status', 'rejected').select('id')
    if (a.error) { result.errors.push(`Leverandørvarer: ${a.error.message}`); continue }
    const b = groupIds.length
      ? await supabase.from('supplier_product_staging').update(reset)
          .in('match_group_id', groupIds).in('status', ['matched', 'new_product']).select('id')
      : { data: [], error: null }
    if (b.error) { result.errors.push(`Leverandørvarer: ${b.error.message}`); continue }
    result.staging_reset += (a.data?.length ?? 0) + (b.data?.length ?? 0)

    // 2. Lagerreservationer har ON DELETE RESTRICT (bruges ikke af appen, men ville blokere sletningen).
    await supabase.from('stock_reservations').delete().in('product_id', part)

    // 3. Produkterne (varianter, leverandørkoblinger, billeder m.m. følger med).
    const d = await supabase.from('products').delete().in('id', part).select('id')
    if (d.error) { result.errors.push(`Produkter: ${d.error.message}`); continue }
    result.deleted += d.data?.length ?? 0

    // 4. Grupperne — resterende medlemmer (fx afviste) mister bare gruppen.
    if (groupIds.length) {
      await supabase.from('supplier_product_staging').update({ match_group_id: null }).in('match_group_id', groupIds)
      const g = await supabase.from('staging_match_groups').delete().in('id', groupIds).select('id')
      if (g.error) result.errors.push(`Grupper: ${g.error.message}`)
      else result.groups_deleted += g.data?.length ?? 0
    }
  }
  return result
}
