// Fejl fra Supabase/PostgREST, når en tabel slet ikke findes (migrationen er ikke kørt).
// Brug den, før der vises "Kør migration …" — andre fejl (rettigheder, check-regler, netværk) skal vises som de er,
// ellers beder siden om at køre en migration, der allerede er kørt.
export function isMissingTable(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false
  if (error.code === '42P01' || error.code === 'PGRST205') return true
  return /could not find the table|relation .* does not exist/i.test(error.message ?? '')
}
