import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { LOCATION_COOKIE, isPostcode } from '@/lib/shop/routing'
import { getShopUser } from '@/lib/shop/auth'
import { payAtPickupEligible, contactDefaults } from '@/lib/shop/customers'
import { onlinePaymentAvailable } from '@/lib/shop/payment'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { CheckoutForm } from './_checkout-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Kasse', robots: { index: false } }

export default async function CheckoutPage() {
  const [user, admin] = await Promise.all([getShopUser(), getCurrentAdmin()])
  const account = user
    ? {
        label:       user.email ?? user.phone ?? '',
        defaults:    await contactDefaults(user),
        payAtPickup: await payAtPickupEligible(user.id),
      }
    : null
  // Postnummeret fra sidste besøg i kassen (vælger butik, før kunden har tastet noget)
  const remembered = (await cookies()).get(LOCATION_COOKIE)?.value
  // Swedbank Pay i testmiljø: kun admins ser online betaling
  return <CheckoutForm account={account} onlineAvailable={await onlinePaymentAvailable(!!admin)}
    rememberedPostcode={isPostcode(remembered) ? remembered : ''} />
}
