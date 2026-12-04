import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/api-admin'
import { ISSUES, type Issue } from '@/lib/product-cleanup'

export const dynamic = 'force-dynamic'

// GET /api/cleanup/products?issue=no_category&page=1 — produkter med den mangel (product_issues, migration 078)
export async function GET(request: Request) {
  const denied = await requireAdmin(); if (denied) return denied
  const url = new URL(request.url)
  const issue = (url.searchParams.get('issue') ?? 'no_category') as Issue
  if (!ISSUES.includes(issue)) return NextResponse.json({ error: 'Ukendt mangel' }, { status: 400 })
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
  const per = 50
  const { data, error, count } = await createServiceClient()
    .rpc('product_issues', {}, { count: 'exact' }).eq(issue, true)
    .order('status').order('name').range((page - 1) * per, page * per - 1)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ data: data ?? [], total: count ?? 0, page, total_pages: Math.ceil((count ?? 0) / per) })
}
