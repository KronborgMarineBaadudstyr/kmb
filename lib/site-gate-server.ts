import { headers } from 'next/headers'
import { siteGateEnabled } from './site-gate'

// Har det domæne, siden vises på, kodeord? Host-headeren først: Vercel router efter den, så den kan ikke snydes til
// et andet projekts domæne. (server components / route handlers — middleware bruger siteGateEnabled(host))
export async function siteGateActive(): Promise<boolean> {
  const h = await headers()
  return siteGateEnabled(h.get('host') ?? h.get('x-forwarded-host'))
}
