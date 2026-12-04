import type { Metadata } from 'next'
import { Source_Sans_3, Playfair_Display } from 'next/font/google'
import '../(shop)/shop.css'

// Kodeordssiden før lancering — shoppens udseende, men uden menu/kurv (de leder alligevel hertil)
const sourceSans = Source_Sans_3({ subsets: ['latin'], variable: '--font-sans', display: 'swap' })
const playfair   = Playfair_Display({ subsets: ['latin'], weight: ['400', '600', '700'], variable: '--font-serif', display: 'swap' })

export const metadata: Metadata = { title: 'LoveSailing.dk', robots: { index: false, follow: false } }

export default function GateLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${sourceSans.variable} ${playfair.variable} ls-root`}>{children}</div>
}
