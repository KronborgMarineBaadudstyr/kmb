import Link from 'next/link'
import { CategoryTile } from '../_category-tile'
import { createServiceClient } from '@/lib/supabase/server'
import type { Metadata } from 'next'
import { getCategoryCounts } from '@/lib/shop/categories'

export const metadata: Metadata = { title: 'Kategorier' }
export const dynamic = 'force-dynamic'

function slugify(s: string) {
  return s.toLowerCase()
    .replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

const FALLBACK_ICONS: Record<string, string> = {
  'sikkerhed': '🛡️', 'tovværk': '⚓', 'anker': '⚓', 'elektronik': '📡',
  'navigation': '🧭', 'rig': '⛵', 'bådpleje': '🪣', 'vedligehold': '🔧',
  'motor': '⚙️', 'el': '💡', 'installationer': '💡', 'vand': '💧',
  'sanitet': '💧', 'komfort': '☕', 'sejlertøj': '🧥', 'tøj': '🧥',
  'vandsport': '🏄', 'gave': '🎁', 'sko': '👟',
}
function catIcon(name: string) {
  const n = name.toLowerCase()
  for (const [key, icon] of Object.entries(FALLBACK_ICONS)) {
    if (n.includes(key)) return icon
  }
  return '📦'
}

export default async function CategoriesPage() {
  const supabase = createServiceClient()

  // Hent beskrivelser og billeder fra categories-tabellen
  const [{ data: catRows }, categoryCounts] = await Promise.all([
    supabase.from('categories').select('name, description, image_url'),
    getCategoryCounts(),
  ])

  const descMap = new Map<string, { description: string | null; image_url: string | null }>()
  for (const row of catRows ?? []) {
    descMap.set(row.name, { description: row.description, image_url: row.image_url })
  }

  // Antal produkter pr. kategori (ét kald via product_category_counts())
  const counts = new Map(categoryCounts.map(c => [c.name, c.product_count]))

  const categories = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({
      name,
      count,
      slug: slugify(name),
      icon: catIcon(name),
      description: descMap.get(name)?.description ?? null,
      image_url:   descMap.get(name)?.image_url   ?? null,
    }))

  return (
    <>
      {/* Hero-banner */}
      <div className="ls-cat-hero">
        <div className="ls-cat-hero-content">
          <div className="ls-hero-kicker">
            <span className="ls-hero-kicker-dot" />
            Sortiment
          </div>
          <h1>Alle kategorier</h1>
          <p>{categories.length} kategorier · {[...counts.values()].reduce((a, b) => a + b, 0).toLocaleString('da-DK')} produkter</p>
        </div>
      </div>

      {/* Grid */}
      <div className="ls-catgrid-full">
        {categories.map(c => (
          <CategoryTile key={c.slug} href={`/kategorier/${c.slug}`} name={c.name} description={c.description} count={c.count} image={c.image_url} icon={c.icon} />
        ))}
      </div>

      <div style={{ height: 48 }} />
    </>
  )
}
