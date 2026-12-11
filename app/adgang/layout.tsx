import type { Metadata } from 'next'
import { sourceSans, playfair } from '../_fonts'
import '../(shop)/shop.css'

// Kodeordssiden før lancering — shoppens udseende, men uden menu/kurv (de leder alligevel hertil)

export const metadata: Metadata = { title: 'LoveSailing.dk', robots: { index: false, follow: false } }

export default function GateLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${sourceSans.variable} ${playfair.variable} ls-root`}>{children}</div>
}
