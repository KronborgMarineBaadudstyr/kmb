import { getCategoryTree, type ShopSubcategory } from '@/lib/shop/categories'

// Shoppens indgang: Sejlbåd / Motorbåd → kategorier for bådtypen → kategori.
// Hvilke kategorier der hører til hvilken bådtype, styres i Sortiment → Kategorier (categories.boat_types).
// Produkter med bådtype (products.boat_type) kun for den anden bådtype skjules; produkter uden bådtype vises for begge.

export type BoatSlug = 'sejlbaad' | 'motorbaad'
export type BoatType = 'sejlbåd' | 'motorbåd'

export const BOATS: Record<BoatSlug, { type: BoatType; other: BoatType; label: string; icon: string; tagline: string }> = {
  sejlbaad:  { type: 'sejlbåd',  other: 'motorbåd', label: 'Sejlbåd',  icon: '⛵', tagline: 'Rig, sejl, dæk og alt til livet under sejl' },
  motorbaad: { type: 'motorbåd', other: 'sejlbåd',  label: 'Motorbåd', icon: '🚤', tagline: 'Motor, styring, el og udstyr til motorbåden' },
}

export const isBoatSlug = (s: unknown): s is BoatSlug => s === 'sejlbaad' || s === 'motorbaad'

export type BoatCategory = { name: string; slug: string; count: number; description: string | null; image_url: string | null; subcategories: ShopSubcategory[] }

// Kategorier for en bådtype: de overordnede kategorier, der er markeret til bådtypen (eller ikke har nogen markering).
// Underkategorierne foldes ud under knappen (_category-grid.tsx) og vises på kategoriens egen side.
export async function getBoatCategories(boat: BoatSlug): Promise<BoatCategory[]> {
  const { type } = BOATS[boat]
  return (await getCategoryTree())
    .filter(c => c.boat_types.length === 0 || c.boat_types.includes(type))
    .map(c => ({ name: c.name, slug: c.slug, count: c.count, description: c.description, image_url: c.image_url, subcategories: c.subcategories }))
}
