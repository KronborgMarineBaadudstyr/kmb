import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { DesignGuide } from './_guide'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Designguide', robots: { index: false, follow: false } }

// Kun for admins — en levende udgave af designguiden med shoppens egne komponenter.
export default async function DesignGuidePage() {
  if (!(await getCurrentAdmin())) notFound()
  return <DesignGuide />
}
