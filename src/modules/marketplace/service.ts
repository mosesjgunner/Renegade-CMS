/* eslint-disable @typescript-eslint/no-explicit-any */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import {
  assertCatalogItem,
  canonicalCatalogPayload,
  catalogChecksum,
  computeMarketFee,
  haversineKm,
  validCoordinates,
  type CatalogItem,
  type MarketFeeQuote,
  type MarketHostingMode,
  type MarketStatementBucket,
  type MarketStockingMode,
} from './contracts'

/**
 * RC4-10 Marketplace service (#52). All money figures come from
 * persisted records (the order document), never from request input.
 * Fee accrual is idempotent on the order: one order can ever produce
 * one fee record, and a replay returns the record that already
 * exists. Nothing here moves money — checkout and settlement stay
 * with the seller's own merchant connection (no custody).
 */

export const relId = (value: any): string =>
  String(typeof value === 'object' && value !== null ? (value.id ?? '') : (value ?? ''))

async function findAll(
  db: any,
  collection: string,
  where: Record<string, unknown>,
): Promise<any[]> {
  const docs: any[] = []
  let page = 1
  for (;;) {
    const result = await db.find({
      collection,
      where,
      page,
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    docs.push(...result.docs)
    if (page >= (result.totalPages ?? 1)) return docs
    page += 1
  }
}

export async function sellerForSite(db: any, siteId: string): Promise<any | null> {
  const docs = await findAll(db, 'market-sellers', { site: { equals: siteId } })
  return docs[0] ?? null
}

export async function enrollSeller(
  db: any,
  input: {
    siteId: string
    displayName: string
    hostingMode: MarketHostingMode
    stockingModes: readonly MarketStockingMode[]
    city?: string
    region?: string
    country?: string
    latitude?: number
    longitude?: number
    catalogKeyId?: string
    catalogPublicKeyPem?: string
    activate?: boolean
  },
): Promise<any> {
  if (!input.displayName.trim()) throw new Error('A market seller needs a display name.')
  if (!input.stockingModes.length)
    throw new Error('A market seller must declare at least one stocking mode.')
  if (
    (input.latitude === undefined) !== (input.longitude === undefined) ||
    (input.latitude !== undefined && !validCoordinates(input.latitude, input.longitude))
  )
    throw new Error('Seller latitude/longitude must be a valid pair or both omitted.')
  const data: Record<string, unknown> = {
    site: input.siteId,
    displayName: input.displayName.trim(),
    hostingMode: input.hostingMode,
    stockingModes: [...input.stockingModes],
    city: input.city,
    region: input.region,
    country: input.country,
    latitude: input.latitude,
    longitude: input.longitude,
    catalogKeyId: input.catalogKeyId,
    catalogPublicKeyPem: input.catalogPublicKeyPem,
    status: input.activate === false ? 'pending' : 'active',
    enrolledAt: new Date().toISOString(),
    suspensionReason: undefined,
  }
  const existing = await sellerForSite(db, input.siteId)
  if (existing)
    return db.update({
      collection: 'market-sellers',
      id: existing.id,
      data,
      overrideAccess: true,
    })
  return db.create({ collection: 'market-sellers', data, overrideAccess: true })
}

export async function setSellerStatus(
  db: any,
  input: { sellerId: string; status: 'active' | 'suspended'; reason?: string },
): Promise<any> {
  return db.update({
    collection: 'market-sellers',
    id: input.sellerId,
    data: {
      status: input.status,
      suspensionReason: input.status === 'suspended' ? (input.reason ?? '') : undefined,
    },
    overrideAccess: true,
  })
}

/** Mirror one of the seller's own published products into the Market. */
export async function listOwnProduct(
  db: any,
  input: { sellerId: string; productId: string },
): Promise<any> {
  const seller = await db.findByID({
    collection: 'market-sellers',
    id: input.sellerId,
    depth: 0,
    overrideAccess: true,
  })
  if (!seller) throw new Error('Market seller not found.')
  if (seller.status !== 'active') throw new Error('Only an active seller can list products.')
  const product = await db.findByID({
    collection: 'products',
    id: input.productId,
    depth: 0,
    overrideAccess: true,
  })
  if (!product) throw new Error('Product not found.')
  if (relId(product.site) !== relId(seller.site))
    throw new Error('A seller can only list products from its own shop.')
  if (product.state !== 'published')
    throw new Error('Only a published product can be listed in the Market.')
  const price = Array.isArray(product.prices) ? product.prices[0] : undefined
  if (!price) throw new Error('Product has no price to list.')
  const data: Record<string, unknown> = {
    site: relId(seller.site),
    seller: seller.id,
    sourceProduct: product.id,
    title: String(product.name),
    priceAmountMinor: String(price.amountMinor),
    currency: String(price.currency),
    stockingMode: 'own-inventory',
    status: 'listed',
  }
  const existing = await findAll(db, 'market-listings', {
    and: [{ seller: { equals: seller.id } }, { sourceProduct: { equals: product.id } }],
  })
  if (existing[0]) {
    // A taken-down listing stays taken down until an operator restores
    // it; a seller re-listing cannot quietly undo a takedown.
    if (existing[0].status === 'taken-down') return existing[0]
    return db.update({
      collection: 'market-listings',
      id: existing[0].id,
      data,
      overrideAccess: true,
    })
  }
  return db.create({ collection: 'market-listings', data, overrideAccess: true })
}

export async function setListingStatus(
  db: any,
  input: { listingId: string; status: 'listed' | 'delisted' | 'taken-down'; reason?: string },
): Promise<any> {
  return db.update({
    collection: 'market-listings',
    id: input.listingId,
    data: {
      status: input.status,
      ...(input.status === 'taken-down' ? { takedownReason: input.reason ?? '' } : {}),
    },
    overrideAccess: true,
  })
}

export type CatalogSubmissionResult = Readonly<{
  accepted: boolean
  checksum: string
  itemCount: number
  rejectionReason?: string
  submissionId: string
}>

/**
 * Signed catalog discovery. A seller (typically a self-hosted shop
 * submitting from outside this install) presents its full catalog
 * plus an RSA-SHA256 signature over the canonical payload. The
 * signature is the credential: an unsigned or wrongly signed catalog
 * changes nothing and is recorded as rejected with the reason.
 */
export async function submitSignedCatalog(
  db: any,
  input: { sellerId: string; items: readonly unknown[]; signature: string },
): Promise<CatalogSubmissionResult> {
  const seller = await db.findByID({
    collection: 'market-sellers',
    id: input.sellerId,
    depth: 0,
    overrideAccess: true,
  })
  if (!seller) throw new Error('Market seller not found.')
  const record = async (status: 'accepted' | 'rejected', checksum: string, reason?: string) => {
    const submission = await db.create({
      collection: 'market-catalog-submissions',
      data: {
        site: relId(seller.site),
        seller: seller.id,
        checksum,
        keyId: String(seller.catalogKeyId ?? ''),
        status,
        rejectionReason: reason,
        itemCount: Array.isArray(input.items) ? input.items.length : 0,
        submittedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
    return String(submission.id)
  }
  let items: CatalogItem[]
  try {
    items = (input.items ?? []).map((item, index) => assertCatalogItem(item, index))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid catalog items.'
    const submissionId = await record('rejected', catalogChecksum(''), reason)
    return {
      accepted: false,
      checksum: catalogChecksum(''),
      itemCount: 0,
      rejectionReason: reason,
      submissionId,
    }
  }
  const canonical = canonicalCatalogPayload({
    sellerKeyId: String(seller.catalogKeyId ?? ''),
    items,
  })
  const checksum = catalogChecksum(canonical)
  const reject = async (reason: string): Promise<CatalogSubmissionResult> => {
    const submissionId = await record('rejected', checksum, reason)
    return {
      accepted: false,
      checksum,
      itemCount: items.length,
      rejectionReason: reason,
      submissionId,
    }
  }
  if (seller.status !== 'active') return reject(`Seller is not active (status: ${seller.status}).`)
  if (!seller.catalogKeyId || !seller.catalogPublicKeyPem)
    return reject('Seller has no catalog signing key enrolled.')
  let signatureValid = false
  try {
    signatureValid = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(canonical, 'utf8'),
      createPublicKey(String(seller.catalogPublicKeyPem)),
      Buffer.from(String(input.signature ?? ''), 'base64'),
    )
  } catch {
    signatureValid = false
  }
  if (!signatureValid)
    return reject('Catalog signature did not verify against the enrolled public key.')

  const existing = await findAll(db, 'market-listings', { seller: { equals: seller.id } })
  const external = new Map(
    existing.filter((l) => l.externalRef).map((l) => [String(l.externalRef), l]),
  )
  const seen = new Set<string>()
  for (const item of items) {
    seen.add(item.externalRef)
    const data: Record<string, unknown> = {
      site: relId(seller.site),
      seller: seller.id,
      externalRef: item.externalRef,
      title: item.title,
      priceAmountMinor: item.priceAmountMinor,
      currency: item.currency,
      stockingMode: item.stockingMode,
      catalogChecksum: checksum,
      status: 'listed',
    }
    const prior = external.get(item.externalRef)
    if (prior) {
      // An operator takedown outranks the seller's catalog: refresh the
      // facts, keep the takedown.
      if (prior.status === 'taken-down') data.status = 'taken-down'
      await db.update({ collection: 'market-listings', id: prior.id, data, overrideAccess: true })
    } else {
      await db.create({ collection: 'market-listings', data, overrideAccess: true })
    }
  }
  // The signed catalog is the seller's full truth: anything previously
  // submitted that is absent now is delisted (taken-down rows persist).
  for (const listing of existing) {
    if (
      listing.externalRef &&
      !seen.has(String(listing.externalRef)) &&
      listing.status === 'listed'
    )
      await db.update({
        collection: 'market-listings',
        id: listing.id,
        data: { status: 'delisted' },
        overrideAccess: true,
      })
  }
  const submissionId = await record('accepted', checksum)
  return { accepted: true, checksum, itemCount: items.length, submissionId }
}

export type MarketDiscoveryRow = Readonly<{
  listingId: string
  title: string
  priceAmountMinor: string
  currency: string
  stockingMode: string
  sellerId: string
  sellerName: string
  sellerSiteId: string
  productId: string | null
  /** The product's path on its own shop (seller-owned checkout lives there). */
  productPath: string | null
  externalRef: string | null
  distanceKm: number | null
}>

/**
 * Local-centric discovery: only listed items from active sellers,
 * nearest shops first when the buyer supplies a location (listings
 * whose shop has no location sort after located shops), title order
 * otherwise. Distances are computed from the seller's enrolled shop
 * location — the buyer's coordinates are used for this sort only and
 * are never stored.
 */
export async function discoverListings(
  db: any,
  input: { latitude?: number; longitude?: number; query?: string; limit?: number } = {},
): Promise<MarketDiscoveryRow[]> {
  const listings = await findAll(db, 'market-listings', { status: { equals: 'listed' } })
  if (!listings.length) return []
  const sellerIds = [...new Set(listings.map((l) => relId(l.seller)))]
  const sellers = new Map<string, any>()
  for (const id of sellerIds) {
    const seller = await db
      .findByID({ collection: 'market-sellers', id, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (seller && seller.status === 'active') sellers.set(id, seller)
  }
  const productIds = [
    ...new Set(
      listings.map((l) => (l.sourceProduct ? relId(l.sourceProduct) : '')).filter(Boolean),
    ),
  ]
  const productPaths = new Map<string, string>()
  for (const id of productIds) {
    const product = await db
      .findByID({ collection: 'products', id, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (product?.canonicalPath) productPaths.set(id, String(product.canonicalPath))
  }
  const buyer =
    input.latitude !== undefined &&
    input.longitude !== undefined &&
    validCoordinates(input.latitude, input.longitude)
      ? { latitude: input.latitude, longitude: input.longitude }
      : null
  const query = (input.query ?? '').trim().toLowerCase()
  const rows: MarketDiscoveryRow[] = []
  for (const listing of listings) {
    const seller = sellers.get(relId(listing.seller))
    if (!seller) continue
    if (query && !String(listing.title).toLowerCase().includes(query)) continue
    const distanceKm =
      buyer && validCoordinates(seller.latitude, seller.longitude)
        ? haversineKm(buyer, { latitude: seller.latitude, longitude: seller.longitude })
        : null
    rows.push({
      listingId: String(listing.id),
      title: String(listing.title),
      priceAmountMinor: String(listing.priceAmountMinor),
      currency: String(listing.currency),
      stockingMode: String(listing.stockingMode),
      sellerId: String(seller.id),
      sellerName: String(seller.displayName),
      sellerSiteId: relId(seller.site),
      productId: listing.sourceProduct ? relId(listing.sourceProduct) : null,
      productPath: listing.sourceProduct
        ? (productPaths.get(relId(listing.sourceProduct)) ?? null)
        : null,
      externalRef: listing.externalRef ? String(listing.externalRef) : null,
      distanceKm,
    })
  }
  rows.sort((a, b) => {
    if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm
    if (a.distanceKm !== null) return -1
    if (b.distanceKm !== null) return 1
    return a.title.localeCompare(b.title)
  })
  return rows.slice(0, input.limit ?? 100)
}

const PAID_STATES = ['paid', 'fulfilling', 'fulfilled', 'refunded']

/**
 * Accrue the market fee for one persisted order. Returns the fee
 * record, the existing record on replay, or null when the order is
 * not a Market sale (no active enrollment for the shop, or no order
 * line matches one of the seller's listings). The gross is the
 * order's own persisted amountMinor — the server-authoritative total
 * the buyer actually paid through the seller's checkout.
 */
export async function accrueMarketFeeForOrder(
  db: any,
  orderId: string,
  knownOrder?: any,
): Promise<any | null> {
  const existing = await findAll(db, 'market-fees', { order: { equals: orderId } })
  if (existing[0]) return existing[0]
  const order =
    knownOrder ??
    (await db
      .findByID({ collection: 'orders', id: orderId, depth: 0, overrideAccess: true })
      .catch(() => null))
  if (!order || !PAID_STATES.includes(String(order.state))) return null
  const seller = await sellerForSite(db, relId(order.site))
  if (!seller || seller.status !== 'active') return null
  const lines: any[] = Array.isArray(order.items) ? order.items : []
  const productIds = new Set(lines.map((line) => String(line?.productId ?? '')).filter(Boolean))
  if (!productIds.size) return null
  const listings = await findAll(db, 'market-listings', { seller: { equals: seller.id } })
  const attributed = listings.some((l) => l.sourceProduct && productIds.has(relId(l.sourceProduct)))
  if (!attributed) return null
  const quote: MarketFeeQuote = computeMarketFee({
    hostingMode: seller.hostingMode as MarketHostingMode,
    grossAmountMinor: String(order.amountMinor),
  })
  try {
    return await db.create({
      collection: 'market-fees',
      data: {
        site: relId(order.site),
        seller: seller.id,
        order: order.id,
        orderNumber: String(order.orderNumber),
        grossAmountMinor: String(order.amountMinor),
        feeAmountMinor: quote.feeAmountMinor,
        currency: String(order.currency),
        basis: quote.basis,
        status: 'accrued',
        explanation: quote.explanation,
      },
      overrideAccess: true,
    })
  } catch {
    // A concurrent accrual won the race (unique order index): the
    // record that exists is the one true fee for this order.
    const winner = await findAll(db, 'market-fees', { order: { equals: orderId } })
    return winner[0] ?? null
  }
}

/** Reverse a fee when its order is refunded in full. Idempotent. */
export async function reverseMarketFeeForOrder(
  db: any,
  orderId: string,
  reason: string,
): Promise<any | null> {
  const existing = await findAll(db, 'market-fees', { order: { equals: orderId } })
  const fee = existing[0]
  if (!fee) return null
  if (fee.status === 'reversed') return fee
  return db.update({
    collection: 'market-fees',
    id: fee.id,
    data: { status: 'reversed', reversedAt: new Date().toISOString(), reversalReason: reason },
    overrideAccess: true,
  })
}

export type { MarketStatementBucket } from './contracts'

/** Earn Center depth: the seller's Market lines, from the fee ledger. */
export async function marketStatementRows(
  db: any,
  siteId: string,
): Promise<MarketStatementBucket[]> {
  const fees = await findAll(db, 'market-fees', { site: { equals: siteId } })
  const byCurrency = new Map<string, any[]>()
  for (const fee of fees) {
    const list = byCurrency.get(String(fee.currency)) ?? []
    list.push(fee)
    byCurrency.set(String(fee.currency), list)
  }
  const sum = (rows: any[], pick: (f: any) => string) =>
    rows.reduce((total, f) => total + BigInt(pick(f) || '0'), 0n)
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, rows]) => {
      const charged = sum(rows, (f) => f.feeAmountMinor)
      const reversedTotal = sum(
        rows.filter((f) => f.status === 'reversed'),
        (f) => f.feeAmountMinor,
      )
      return {
        currency,
        grossMarketSalesMinor: sum(rows, (f) => f.grossAmountMinor).toString(),
        feesAccruedMinor: charged.toString(),
        feesReversedMinor: reversedTotal.toString(),
        feesOutstandingMinor: (charged - reversedTotal).toString(),
        orderCount: rows.length,
      }
    })
}
