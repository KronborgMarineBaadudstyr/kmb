import { redirect } from 'next/navigation'

// Bundler & Kampagner er samlet under Tilbud & kampagner (sæt, mængderabat og tilbud ét sted)
export default function BundlesPage() {
  redirect('/admin/tilbud')
}
