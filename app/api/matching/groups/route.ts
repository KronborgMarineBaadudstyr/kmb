import { createServiceClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-admin'
import { loadCategoryContext, suggestCategory, supplierCategoryKey } from '@/lib/category-suggest'

export const dynamic = 'force-dynamic'

let lastPriorityRefresh = 0

// GET /api/matching/groups?status=pending_review&confidence=high&page=1&per_page=50
export async function GET(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const url        = new URL(request.url)
  const status     = url.searchParams.get('status')     || 'pending_review'
  const confidence = url.searchParams.get('confidence') || ''
  const method     = url.searchParams.get('method')     || ''
  const supplierId = url.searchParams.get('supplier')   || ''   // kun grupper med en vare fra denne leverandør
  const sort       = url.searchParams.get('sort')       || 'important'
  const page       = Math.max(1,   parseInt(url.searchParams.get('page')     || '1',  10))
  const perPage    = Math.min(100, parseInt(url.searchParams.get('per_page') || '50', 10))
  const from       = (page - 1) * perPage
  const to         = from + perPage - 1

  const supabase = createServiceClient()

  // Fetch groups
  // Vigtigste først: solgt i butikken (varer endnu ikke oprettet) → flest leverandører → højeste pris (migration 076).
  // Prioriteten genberegnes højst hvert 10. minut pr. server og af pipelinen.
  let important = sort === 'important'
  if (important && page === 1 && Date.now() - lastPriorityRefresh > 10 * 60_000) {
    const { error } = await supabase.rpc('refresh_match_group_priority')
    if (error) important = false   // før migration 076
    else lastPriorityRefresh = Date.now()
  }
  const build = (imp: boolean) => {
    let q = supabase
      .from('staging_match_groups')
      .select(supplierId ? '*, supplier_product_staging!inner(supplier_id)' : '*', { count: 'exact' })
    if (imp) q = q.order('sold_qty', { ascending: false }).order('supplier_count', { ascending: false }).order('max_price', { ascending: false, nullsFirst: false })
    else if (sort === 'newest') q = q.order('created_at', { ascending: false })
    else q = q.order('supplier_count', { ascending: false })
    q = q.order('created_at', { ascending: false }).order('id').range(from, to)
    if (supplierId)       q = q.eq('supplier_product_staging.supplier_id', supplierId)
    if (status !== 'all') q = q.eq('status', status)
    if (confidence)       q = q.eq('match_confidence', confidence)
    if (method) {
      // method kan være kommasepareret: 'variant,parent_sku'
      const methods = method.split(',').map(m => m.trim()).filter(Boolean)
      if (methods.length === 1) q = q.eq('match_method', methods[0])
      else                      q = q.in('match_method', methods)
    } else {
      // Skjul enkelt-leverandør grupper fra matchning-UI — de kræver ikke manuel gennemgang
      q = q.gt('supplier_count', 1)
    }
    return q
  }
  const runQuery = async () => {
    const r = await build(important)
    return r.error && important ? build(false) : r   // sold_qty findes først efter migration 076
  }

  const [{ data: rawGroups, error: gErr, count }, { data: supplierRows }] = await Promise.all([
    runQuery(),
    supabase.from('suppliers').select('id, name').order('name'),
  ])
  if (gErr) return NextResponse.json({ error: gErr.message }, { status: 500 })
  const suppliers = supplierRows ?? []
  // Det indlejrede filter-led (supplier_product_staging) skal ikke med ud
  const groups = (rawGroups ?? []).map(g => {
    const { supplier_product_staging: _f, ...rest } = g as unknown as Record<string, unknown>; void _f
    return rest as { id: string }
  })

  if (groups.length === 0) {
    return NextResponse.json({ data: [], total: count ?? 0, page, per_page: perPage, total_pages: 0, suppliers })
  }

  const groupIds = groups.map((g: { id: string }) => g.id)
  const catCtx = await loadCategoryContext(supabase)

  // Fetch staging members for these groups (with supplier name)
  const { data: members, error: mErr } = await supabase
    .from('supplier_product_staging')
    .select('id, match_group_id, supplier_id, normalized_name, normalized_ean, normalized_sku, raw_data, suppliers(name)')
    .in('match_group_id', groupIds)

  if (mErr) return NextResponse.json({ error: mErr.message }, { status: 500 })

  // Attach members to their groups
  const membersByGroup = new Map<string, typeof members>()
  for (const m of (members ?? [])) {
    const gid = (m as { match_group_id: string }).match_group_id
    if (!membersByGroup.has(gid)) membersByGroup.set(gid, [])
    membersByGroup.get(gid)!.push(m)
  }

  // Fetch stats via individual count queries (avoids 1000-row Supabase default limit)
  const [
    { count: totalCount },
    { count: pendingCount },
    { count: highCount },
    { count: mediumCount },
    { count: variantCount },
    { count: singleCount },
    { count: confirmedCount },
    { count: rejectedCount },
    { count: createdCount },
  ] = await Promise.all([
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('status', 'pending_review').gt('supplier_count', 1),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('match_confidence', 'high').eq('match_method', 'ean').eq('status', 'pending_review').gt('supplier_count', 1),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('match_confidence', 'medium').eq('status', 'pending_review').gt('supplier_count', 1),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).in('match_method', ['variant', 'parent_sku']).eq('status', 'pending_review').gt('supplier_count', 1),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('match_method', 'single').eq('status', 'pending_review').gt('supplier_count', 1),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('status', 'confirmed'),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('status', 'rejected'),
    supabase.from('staging_match_groups').select('*', { count: 'exact', head: true }).eq('status', 'product_created'),
  ])

  const stats = {
    total:     totalCount     ?? 0,
    pending:   pendingCount   ?? 0,
    high:      highCount      ?? 0,
    medium:    mediumCount    ?? 0,
    variant:   variantCount   ?? 0,
    single:    singleCount    ?? 0,
    confirmed: confirmedCount ?? 0,
    rejected:  rejectedCount  ?? 0,
    created:   createdCount   ?? 0,
  }

  const enriched = (groups as unknown as Array<{
    id: string
    status: string
    match_confidence: string
    match_method: string
    supplier_count: number
    suggested_name: string | null
    suggested_ean: string | null
    product_id: string | null
    notes: string | null
    created_at: string
    updated_at: string
  }>).map(g => {
    const ms = (membersByGroup.get(g.id) ?? []) as unknown as { supplier_id: string; normalized_name: string; raw_data: Record<string, unknown> | null }[]
    const gg = g as typeof g & { category?: string | null; subcategory?: string | null }
    const name = g.suggested_name || ms[0]?.normalized_name || ''
    // Kategori fra vores træ: valgt / lært / nøgleord / varetype — aldrig leverandørens (lib/category-suggest.ts)
    const category_suggestion = suggestCategory(name, ms, catCtx, gg.category ? { category: gg.category, subcategory: gg.subcategory ?? null } : null)
    return {
      ...g,
      members: ms,
      category_suggestion,
      supplier_categories: [...new Set(ms.map(m => supplierCategoryKey(m.raw_data)).filter((x): x is string => !!x))],
    }
  })

  return NextResponse.json({
    category_tree: catCtx.tree.map(c => ({ name: c.name, subcategories: (c.subcategories ?? []).map(sc => sc.name) })),
    data:        enriched,
    total:       count ?? 0,
    page,
    per_page:    perPage,
    total_pages: Math.ceil((count ?? 0) / perPage),
    stats,
    suppliers,
  })
}
