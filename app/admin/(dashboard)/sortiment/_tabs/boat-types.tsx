import { BOATS, type BoatSlug } from '@/lib/shop/boat-types'
import { getBoatImages } from '@/lib/shop/boat-settings'
import { BoatImageUpload } from './boat-image-upload'

// Sortiment → Bådtyper: billede pr. bådtype (baggrund på forsidens knap "Sejlbåd"/"Motorbåd" + hero på bådtypesiden).
// Hvilke kategorier der hører til hver bådtype, vælges på fanen Kategorier.
export default async function BoatTypesTab() {
  const images = await getBoatImages()
  return (
    <div className="p-6 grid gap-4 md:grid-cols-2 max-w-5xl">
      {(Object.keys(BOATS) as BoatSlug[]).map(slug => (
        <div key={slug} className="bg-white border border-gray-200 rounded-lg p-4 space-y-3">
          <div className="flex items-baseline justify-between">
            <h3 className="font-semibold text-gray-900">{BOATS[slug].icon} {BOATS[slug].label}</h3>
            <a href={`/${slug}`} target="_blank" className="text-xs text-blue-600 hover:underline">Se siden ↗</a>
          </div>
          <p className="text-xs text-gray-500">{BOATS[slug].tagline}</p>
          <BoatImageUpload slug={slug} label={BOATS[slug].label} initial={images[slug]} />
        </div>
      ))}
    </div>
  )
}
