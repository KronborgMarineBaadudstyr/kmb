// Apple Pay domæneverifikation (Swedbank Pay). Apple henter filen her for at bekræfte, at domænet må bruge Apple Pay
// gennem Swedbank Pay. Filen skal være byte-for-byte den samme som Swedbanks original, så vi henter den derfra i
// stedet for at lægge en kopi i repoet (en kopi gemt i Windows/Word ændrer let indholdet eller får .txt på).
// Krav fra Swedbank: offentlig over HTTPS, uden login, Content-Type "text/plain; charset=utf-8".
// Siden er undtaget fra kodeordet før lancering i middleware.ts (UNGATED '/.well-known').

// Bygges ikke på forhånd (ingen hentning hos Swedbank under bygningen); svaret caches i Next' fetch-cache i et døgn
export const dynamic = 'force-dynamic'
const DAY = 86400

const SOURCE = 'https://ecom.payex.com/.well-known/apple-developer-merchantid-domain-association'

export async function GET() {
  try {
    const res = await fetch(SOURCE, { next: { revalidate: DAY }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = await res.arrayBuffer()
    return new Response(body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    })
  } catch (e) {
    console.error('[apple-pay] kunne ikke hente verifikationsfilen fra Swedbank Pay', e)
    return new Response('Verifikationsfilen kunne ikke hentes', { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}
