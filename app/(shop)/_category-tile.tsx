import Link from 'next/link'

// Kategoriflise. Med foto/grafik (categories.image_url, uploades under Sortiment → Kategorier) som på
// kronborgmarinebaadudstyr.dk: billedet fylder flisen, navnet på en hvid etiket nederst. Uden billede: ikon-flise.
export function CategoryTile({ href, name, description, count, image, icon }: {
  href: string; name: string; description?: string | null; count: number; image?: string | null; icon: string
}) {
  if (image) {
    return (
      <Link href={href} className="ls-cattile-photo">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt="" loading="lazy" />
        <span className="ls-cattile-photo-label">
          <span className="ls-cattile-photo-name">{name}</span>
          <span className="ls-cattile-photo-count">{count.toLocaleString('da-DK')} varer</span>
        </span>
      </Link>
    )
  }
  return (
    <Link href={href} className="ls-cattile-full">
      <div className="ls-cattile-full-icon"><span>{icon}</span></div>
      <div className="ls-cattile-full-body">
        <div className="ls-cattile-full-name">{name}</div>
        {description && <div className="ls-cattile-full-desc">{description}</div>}
        <div className="ls-cattile-full-count">{count.toLocaleString('da-DK')} varer</div>
      </div>
      <div className="ls-cattile-full-arrow">→</div>
    </Link>
  )
}
