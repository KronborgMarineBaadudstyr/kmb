import { redirect } from 'next/navigation'
import { getCurrentAdmin } from '@/lib/admin-auth'

// Udskriftssider (plukliste, pakkesedler): kun for admins, men uden admin-menuen, så siden kan printes som den er
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  if (!(await getCurrentAdmin())) redirect('/login')
  return <div className="min-h-full bg-gray-100 print:bg-white">{children}</div>
}
