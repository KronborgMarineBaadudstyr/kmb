import { redirect } from 'next/navigation'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { deleteMatchCreatedProducts, listMatchCreatedProducts } from '@/lib/matching-reset'
import { ImportFlow } from '../../_import-flow'
import { SelectForm } from './_select-form'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

async function deleteProducts(formData: FormData) {
  'use server'
  if (!(await getCurrentAdmin())) throw new Error('Ikke logget ind')
  const ids = formData.getAll('id').map(String).filter(Boolean)
  const r = await deleteMatchCreatedProducts(ids)
  const q = new URLSearchParams({ slettet: String(r.deleted), varer: String(r.staging_reset) })
  if (r.errors.length) q.set('fejl', r.errors.slice(0, 3).join(' · '))
  redirect(`/admin/matching/oprettede?${q}`)
}

export default async function MatchCreatedPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams
  const products = await listMatchCreatedProducts()

  return (
    <div className="p-6 max-w-6xl space-y-4">
      <ImportFlow />
      <div>
        <a href="/admin/matching" className="text-sm text-blue-600 hover:underline">← Saml ens varer</a>
        <h2 className="text-xl font-bold text-gray-900 mt-1">Produkter oprettet i Saml ens varer</h2>
        <p className="text-sm text-gray-500 max-w-3xl mt-1">
          Her kan du slette produkter, der er lavet i Saml ens varer (både <strong>Samme vare</strong> og <strong>Varianter</strong>), fx hvis
          variantværdierne ikke kom rigtigt med. Leverandørvarerne lægges tilbage i <a href="/admin/staging" className="underline">Nye varer</a> med
          det samme, og næste gang du trykker <em>Kør matching</em>, foreslås de igen som nye — så kan du samle dem forfra.
          Dine tidligere valg (navn, samme vare/varianter, egenskaber) slettes sammen med produkterne.
        </p>
      </div>

      {sp.slettet && (
        <div className="text-sm bg-green-50 border border-green-200 text-green-800 rounded-lg px-4 py-2">
          {sp.slettet} produkter slettet — {sp.varer ?? 0} leverandørvarer er lagt tilbage i Nye varer.
        </div>
      )}
      {sp.fejl && <div className="text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-2">Fejl: {sp.fejl}</div>}

      {products.length === 0
        ? <p className="text-sm text-gray-500">Der er ingen produkter oprettet i Saml ens varer.</p>
        : <SelectForm products={products} action={deleteProducts} />}
    </div>
  )
}
