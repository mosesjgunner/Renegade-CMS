import { CartView } from '@/modules/commerce/CartView'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Checkout' }

export const dynamic = 'force-dynamic'

export default function CheckoutPage() {
  return (
    <div data-checkout-page="true">
      <CartView mode="checkout" />
    </div>
  )
}
