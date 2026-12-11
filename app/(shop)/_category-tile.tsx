import Link from 'next/link'

// Kategori som knap med navnet (underkategorierne på kategorisiden). Overordnede kategorier med fold-ud: _category-grid.tsx.
// Kategoriens billede bruges som hero øverst på kategorisiden — ikke her.
export function CategoryTile({ href, name }: { href: string; name: string }) {
  return <Link href={href} className="ls-btn ls-catbtn">{name}</Link>
}
