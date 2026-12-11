import { createServiceClient } from '@/lib/supabase/server'

// Betal ved afhentning: alle kunder, der er logget ind (e-mail eller telefon er bekræftet ved login).
// Admin kan spærre (eller udtrykkeligt tillade) en kunde med pay_at_pickup_allowed på /admin/customers.
export async function payAtPickupEligible(userId: string): Promise<boolean> {
  const { data: user } = await createServiceClient().from('shop_users')
    .select('pay_at_pickup_allowed').eq('id', userId).maybeSingle()
  if (!user) return false
  return user.pay_at_pickup_allowed !== false
}

export type ContactDefaults = { name: string; email: string; phone: string; address: string; postcode: string; city: string }

// Udfyld checkout med kontoens oplysninger og adressen fra seneste ordre.
export async function contactDefaults(user: { id: string; email: string | null; phone: string | null; name: string | null }): Promise<ContactDefaults> {
  const { data: last } = await createServiceClient().from('orders')
    .select('customer_info').eq('shop_user_id', user.id).neq('source', 'pos')   // kassebonner har ingen adresse
    .order('ordered_at', { ascending: false }).limit(1).maybeSingle()
  const c = (last?.customer_info ?? {}) as Partial<ContactDefaults>
  return {
    name:     user.name ?? c.name ?? '',
    email:    user.email ?? c.email ?? '',
    phone:    c.phone ?? user.phone ?? '',
    address:  c.address ?? '',
    postcode: c.postcode ?? '',
    city:     c.city ?? '',
  }
}
