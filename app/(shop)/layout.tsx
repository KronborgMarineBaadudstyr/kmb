import type { Metadata } from 'next'
import { sourceSans, playfair } from '../_fonts'
import { CartProvider } from './_cart'
import { ShopHeader, BottomNav } from './_shell'
import { ShopFooter } from './_footer'
import { storeBrand } from '@/lib/shop/store-context'
import './shop.css'


export const metadata: Metadata = {
  title: { default: 'LoveSailing.dk', template: '%s — LoveSailing.dk' },
  description: 'Marine bådudstyr til sejl- og motorbåde. Stort udvalg fra de bedste brands.',
}

export default async function ShopLayout({ children }: { children: React.ReactNode }) {
  // Butikkens udgave af shoppen (kronborg.lovesailing.dk eller /butik/kronborg) — lib/shop/store-context.ts
  const brand = await storeBrand()
  return (
    <div className={`${sourceSans.variable} ${playfair.variable} ls-root`}>
      <CartProvider>
        <ShopHeader brand={brand} />
        <main className="ls-main">
          {children}
          <ShopFooter />
        </main>
        <BottomNav home={brand?.home ?? '/'} />
      </CartProvider>
    </div>
  )
}
