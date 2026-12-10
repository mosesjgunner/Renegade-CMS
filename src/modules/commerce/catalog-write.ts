import { assertCatalogReady, catalogProductFromDocument, validateCatalogProduct } from './catalog'

/**
 * HARD-06 F6-8: the content optimistic-concurrency pattern
 * (review-write-guard.ts) applied to catalog writes. When the caller
 * supplies the `updatedAt` it saw (`expectedUpdatedAt`, via the
 * collection hook's `context.expectedUpdatedAt`), a product that has
 * been saved since is a 409 conflict, never a silent overwrite. The
 * error carries `status: 409` so collection hooks and routes can
 * surface it as a conflict instead of a generic 400.
 */
export class CatalogVersionConflictError extends Error {
  readonly status = 409
  constructor() {
    super('Product was modified by another editor. Reload before saving your changes.')
    this.name = 'CatalogVersionConflictError'
  }
}

export const isCatalogVersionConflict = (error: unknown): boolean =>
  error instanceof CatalogVersionConflictError ||
  (typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 409 &&
    (error as { message?: unknown }).message ===
      'Product was modified by another editor. Reload before saving your changes.')

/** Native collection writes and operator routes share this boundary. */
export function validateCatalogWrite(
  data: Record<string, unknown>,
  original: Record<string, unknown> = {},
  workflow = false,
  expectedUpdatedAt?: string,
) {
  if (
    expectedUpdatedAt !== undefined &&
    original.updatedAt !== undefined &&
    String(original.updatedAt) !== expectedUpdatedAt
  )
    throw new CatalogVersionConflictError()
  const merged = { ...original, ...data }
  if (
    ['review', 'approved', 'published'].includes(String(data.state)) &&
    data.state !== original.state &&
    !workflow
  )
    throw new Error('Use the catalog review and publication workflow.')
  // Operational stock updates remain live; editorial changes require another review.
  const editorial = [
    'name',
    'summary',
    'description',
    'offers',
    'productCapabilities',
    'media',
    'digitalDelivery',
    'optionDimensions',
    'slug',
    'podMappings',
    'canonicalPath',
  ]
  const withoutStock = (value: unknown) =>
    Array.isArray(value)
      ? value.map((item) => {
          const { inventoryQuantity: _quantity, id: _id, ...variant } = item
          return variant
        })
      : value
  const variantsChanged =
    'variants' in data &&
    JSON.stringify(withoutStock(data.variants)) !== JSON.stringify(withoutStock(original.variants))
  if (
    !workflow &&
    ['review', 'approved', 'published'].includes(String(original.state)) &&
    (variantsChanged ||
      editorial.some(
        (key) => key in data && JSON.stringify(data[key]) !== JSON.stringify(original[key]),
      ))
  ) {
    data.state = 'draft'
    merged.state = 'draft'
  }
  if (merged.catalogContractVersion) {
    const product = catalogProductFromDocument(merged)
    const issues = validateCatalogProduct(product)
    if (issues.length) throw new Error(issues.join(' '))
    if (['approved', 'published'].includes(String(merged.state))) assertCatalogReady(product)
  }
  return data
}
