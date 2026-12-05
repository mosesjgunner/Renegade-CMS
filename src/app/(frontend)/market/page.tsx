import type { Metadata } from 'next'
import { getPayload } from 'payload'
import config from '@payload-config'
import { discoverListings } from '@/modules/marketplace/service'

export const metadata: Metadata = { title: 'Market' }
export const dynamic = 'force-dynamic'

const money = (amountMinor: string, currency: string) => {
  const value = Number(amountMinor) / 100
  return `${currency} ${value.toFixed(2)}`
}

/**
 * The Market (RC4-10, #52): one discovery surface over real distinct
 * shops. Local-centric — pass ?lat=&lng= and the nearest shops come
 * first. Buying always happens at the seller's own shop, on the
 * seller's own checkout; this page never takes payment.
 */
export default async function MarketPage({
  searchParams,
}: {
  searchParams?: Promise<{ lat?: string; lng?: string; q?: string }>
}) {
  const params = (await searchParams) ?? {}
  const payload = await getPayload({ config })
  const listings = await discoverListings(payload as never, {
    latitude: params.lat !== undefined ? Number(params.lat) : undefined,
    longitude: params.lng !== undefined ? Number(params.lng) : undefined,
    query: params.q,
  })
  let origins: Record<string, string> = {}
  try {
    const settings = (await payload.findGlobal({
      slug: 'site-settings',
      overrideAccess: true,
    } as never)) as unknown as { canonicalOriginsBySite?: Record<string, string> }
    origins = settings?.canonicalOriginsBySite ?? {}
  } catch {
    origins = {}
  }
  return (
    <main>
      <h1>The Market</h1>
      <p>
        Every shop here is independent: it stocks its own goods (its own inventory, an affiliate
        storefront, or a dropship supplier) and runs its own checkout. The Market takes no custody
        of your payment — you buy from the shop, at the shop.
      </p>
      {listings.length === 0 ? (
        <p>No shops are listing anything yet.</p>
      ) : (
        <ul>
          {listings.map((listing) => {
            const origin = origins[listing.sellerSiteId]
            const href = origin && listing.productPath ? `${origin}${listing.productPath}` : null
            return (
              <li key={listing.listingId}>
                <strong>{listing.title}</strong> —{' '}
                {money(listing.priceAmountMinor, listing.currency)} · {listing.sellerName}
                {listing.distanceKm !== null ? ` · ${listing.distanceKm.toFixed(1)} km away` : ''} ·
                stocked by {listing.stockingMode.replace('-', ' ')}
                {href ? (
                  <>
                    {' '}
                    · <a href={href}>Buy from {listing.sellerName}</a>
                  </>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
