/** Native storefront classification uses canonical, freshly read server catalog
 * records only. It never accepts client product kind, country as proof of a
 * storefront, payment result, consent, or a URL. A physical review is not a
 * purchase authorization; the dedicated browser handoff must revalidate scope,
 * offer, quantity and the full current cart under the canonical cart lock. */
export type NativeCartClassification = 'physical' | 'digital' | 'mixed' | 'unknown'
type Product = {
  id: string
  siteId: string
  state: unknown
  kind: unknown
  productCapabilities: unknown
}
type Line = { productId: string; variantSku: string; quantity: number }
const recognized = new Set([
  'shippable',
  'digital-entitlement',
  'subscription',
  'donation',
  'affiliate',
  'pod',
])
function classifyProduct(product: Product): NativeCartClassification {
  if (product.state !== 'published' || !Array.isArray(product.productCapabilities)) return 'unknown'
  const caps = product.productCapabilities
  if (
    !caps.length ||
    new Set(caps).size !== caps.length ||
    caps.some((c) => typeof c !== 'string' || !recognized.has(c))
  )
    return 'unknown'
  if (caps.includes('affiliate') || caps.includes('donation')) return 'unknown'
  const physical = caps.includes('shippable') || caps.includes('pod')
  const digital = caps.includes('digital-entitlement') || caps.includes('subscription')
  if (physical && digital) return 'mixed'
  if (product.kind === 'physical' && caps.length === 1 && caps[0] === 'shippable') return 'physical'
  if (
    product.kind === 'pod-reference' &&
    caps.includes('pod') &&
    caps.every((c) => c === 'pod' || c === 'shippable')
  )
    return 'physical'
  if (product.kind === 'digital' && caps.length === 1 && caps[0] === 'digital-entitlement')
    return 'digital'
  if (
    (product.kind === 'membership' || product.kind === 'subscription') &&
    caps.includes('subscription') &&
    caps.every((c) => c === 'subscription' || c === 'digital-entitlement')
  )
    return 'digital'
  // Service, event, donation, license, legacy and inconsistent kinds require an
  // explicit independently reviewed consumption/fulfillment mapping.
  return 'unknown'
}
export function classifyNativeCart(
  siteId: string,
  lines: readonly Line[],
  products: readonly Product[],
): NativeCartClassification {
  if (!siteId || !lines.length || lines.length > 100 || products.length > 100) return 'unknown'
  let physical = false,
    digital = false
  for (const line of lines) {
    if (
      !line.productId ||
      !line.variantSku ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 9999
    )
      return 'unknown'
    const matching = products.filter((p) => p.id === line.productId)
    if (matching.length !== 1 || matching[0].siteId !== siteId) return 'unknown'
    const kind = classifyProduct(matching[0])
    if (kind === 'unknown') return 'unknown'
    physical ||= kind === 'physical' || kind === 'mixed'
    digital ||= kind === 'digital' || kind === 'mixed'
  }
  return physical && digital ? 'mixed' : physical ? 'physical' : digital ? 'digital' : 'unknown'
}
export function nativePurchaseAction(input: {
  platform: 'android' | 'ios'
  classification: NativeCartClassification
  storefront: string | null
}): 'physical-review' | 'unavailable' {
  if (!['android', 'ios'].includes(input.platform)) return 'unavailable'
  // No provider verification or per-region live approval exists. A locale or
  // country alone is never authority. Existing subscribed users may continue
  // to consume content through the usual entitlement gates.
  return input.classification === 'physical' ? 'physical-review' : 'unavailable'
}
