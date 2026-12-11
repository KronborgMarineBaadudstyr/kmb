import Link from 'next/link'
import { getStore } from '@/lib/shop/store'
import { currentStore, hoursLine } from '@/lib/shop/store-context'
import { storeAddress, storeByline } from '@/lib/stores'

// Sidefod med firmaoplysninger og link til handelsbetingelser (oplysningspligt). Data fra Butiksoplysninger.
// I butikkens udgave af shoppen står butikkens adresse, kontakt og åbningstider øverst; sælger er stadig LoveSailing.
export async function ShopFooter() {
  const [s, shop] = await Promise.all([getStore(), currentStore()])
  const hours = shop ? hoursLine(shop.opening_hours) : ''
  const address = shop ? storeAddress(shop) : null
  return (
    <footer className="ls-footer">
      {shop && (
        <span className="ls-footer-store">
          <strong>{storeByline(shop)}</strong>
          {address && <> · {address}</>}
          {shop.phone && <> · tlf. {shop.phone}</>}
          {shop.email && <> · <a href={`mailto:${shop.email}`}>{shop.email}</a></>}
          {hours && <> · Åbent: {hours}</>}
        </span>
      )}
      <span>
        © {new Date().getFullYear()} {s.legalName ?? s.name}
        {s.cvr && <> · CVR {s.cvr}</>}
        {s.address && <> · {s.address}</>}
        {s.email && <> · <a href={`mailto:${s.email}`}>{s.email}</a></>}
        {s.phone && <> · tlf. {s.phone}</>}
      </span>
      <nav>
        <Link href="/handelsbetingelser">Handelsbetingelser</Link>
        <Link href="/konto">Min konto</Link>
      </nav>
    </footer>
  )
}
