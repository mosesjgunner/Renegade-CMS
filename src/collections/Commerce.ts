import {
  APIError,
  type CollectionBeforeDeleteHook,
  type CollectionConfig,
  type Field,
  type Where,
} from 'payload'
import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  resolveOperatorGrantContext,
} from '../modules/operations/operator-grants'
import { publicSiteForHostInRequest } from '../modules/public/site-scope'
import {
  enforceSiteTenantBoundary,
  ownerFields,
  retentionFields,
  seoFields,
} from './canonical-shared'
import { validatePlanWrite } from '../modules/commerce/plan-write'
import { isCatalogVersionConflict, validateCatalogWrite } from '../modules/commerce/catalog-write'
import { catalogProductFromDocument, deriveCatalogListingFields } from '../modules/commerce/catalog'
import { decryptCredential } from '../modules/commerce/pod-connection'
import { searchProjectionHooks } from '../modules/public/search-projection'
import { assertCampaignTransition, assertDonationTransition } from '../modules/commerce/donations'
import {
  assignRecordSemanticPath,
  assertRecordSemanticPath,
  recordPublishedPathHistory,
} from '../modules/public/semantic-url-service'

const publishedProductRead: NonNullable<CollectionConfig['access']>['read'] = async ({ req }) => {
  if (['owner', 'administrator', 'staff'].includes(String(req.user?.role)))
    return operatorSiteReadAccess({ req })
  const siteId = await publicSiteForHostInRequest(req.payload, req.headers.get('host'), req)
  return siteId
    ? { and: [{ site: { equals: siteId } }, { state: { equals: 'published' } }] }
    : false
}
const base = (slug: string, title: string): CollectionConfig => ({
  slug,
  lockDocuments: false,
  admin: { useAsTitle: title, group: 'Commerce' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [],
})
const ref = (name: string, relationTo: string | string[], required = false): Field =>
  ({ name, type: 'relationship', relationTo: relationTo as never, required, index: true }) as Field
const select = (name: string, options: string[], defaultValue?: string): Field =>
  ({
    name,
    type: 'select',
    required: true,
    options,
    ...(defaultValue ? { defaultValue } : {}),
  }) as Field

export const MerchantConnections: CollectionConfig = {
  ...base('merchant-connections', 'label'),
  fields: [
    ...ownerFields(),
    { name: 'label', type: 'text', required: true },
    { name: 'providerKey', type: 'text', required: true },
    { name: 'merchantCountry', type: 'text', required: true },
    select('status', ['active', 'disabled', 'degraded'], 'active'),
    {
      name: 'credentialReference',
      type: 'text',
      admin: {
        description: 'Secret-manager reference only; never store processor credentials in Payload.',
      },
    },
    { name: 'configuration', type: 'json', defaultValue: {} },
  ],
}
export const PaymentMethodCapabilities: CollectionConfig = {
  ...base('payment-method-capabilities', 'railKey'),
  fields: [
    ...ownerFields(),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'providerKey', type: 'text', required: true },
    { name: 'railKey', type: 'text', required: true },
    select('family', [
      'card',
      'wallet',
      'bank-debit',
      'bank-transfer',
      'open-banking',
      'mobile-money',
      'cash-voucher',
      'buy-now-pay-later',
      'crypto',
      'external-link',
    ]),
    select('flow', ['hosted', 'redirect', 'qr', 'asynchronous', 'manual']),
    { name: 'merchantCountries', type: 'json', defaultValue: [] },
    { name: 'buyerCountries', type: 'json', defaultValue: [] },
    { name: 'presentmentCurrencies', type: 'json', defaultValue: [] },
    { name: 'settlementCurrencies', type: 'json', defaultValue: [] },
    { name: 'minimumAmountMinor', type: 'text' },
    { name: 'maximumAmountMinor', type: 'text' },
    { name: 'recurring', type: 'checkbox', defaultValue: false },
    { name: 'refunds', type: 'checkbox', defaultValue: false },
    { name: 'enabled', type: 'checkbox', defaultValue: true },
    select('health', ['healthy', 'degraded', 'unavailable'], 'healthy'),
    { name: 'requiredCustomerFields', type: 'json', defaultValue: [] },
    { name: 'instructions', type: 'textarea' },
  ],
}
export const Products: CollectionConfig = {
  ...base('products', 'name'),
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
    read: publishedProductRead,
  },
  hooks: {
    beforeValidate: [
      ({ data, originalDoc, context }) => {
        if (
          data?.podMappings !== undefined &&
          JSON.stringify(data.podMappings ?? []) !==
            JSON.stringify(originalDoc?.podMappings ?? []) &&
          context?.fulfillmentMappingWrite !== true
        )
          throw new APIError('Use the authorized fulfillment mapping workflow.', 403)
        if (
          ['review', 'approved', 'published'].includes(String(data?.state)) &&
          data?.state !== originalDoc?.state &&
          context?.catalogWorkflow !== true
        )
          throw new APIError(
            'Publish and review products through the catalog or coordinated release workflow.',
            400,
          )
        return data
      },
      async ({ data, originalDoc, req, context }) => {
        data = (await assignRecordSemanticPath({
          payload: req.payload,
          collection: 'products',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
          allowCanonicalPathChange: context?.semanticRouteChange === true,
        })) as typeof data
        await assertRecordSemanticPath({
          payload: req.payload,
          collection: 'products',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
        })
        if (data) {
          try {
            validateCatalogWrite(
              data,
              originalDoc,
              context?.catalogWorkflow === true,
              // HARD-06 F6-8: a caller that saw the product earlier may
              // pin the updatedAt it saw via context; drift is a 409.
              typeof context?.expectedUpdatedAt === 'string'
                ? context.expectedUpdatedAt
                : undefined,
            )
          } catch (error) {
            throw new APIError(
              error instanceof Error ? error.message : 'Invalid catalog product.',
              isCatalogVersionConflict(error) ? 409 : 400,
            )
          }
          const merged = { ...originalDoc, ...data }
          const relationId = (value: unknown) =>
            String(
              typeof value === 'object' && value !== null && 'id' in value
                ? value.id
                : (value ?? ''),
            )
          for (const mediaId of Array.isArray(merged.media) ? merged.media : []) {
            const asset = await req.payload.findByID({
              collection: 'media-assets',
              id: relationId(mediaId),
              depth: 0,
              req,
              overrideAccess: true,
            })
            if (relationId(asset.site) !== relationId(merged.site))
              throw new APIError('Product media must belong to the product site.', 400)
          }
          for (const entry of merged.digitalDelivery?.assets ?? []) {
            const asset = await req.payload.findByID({
              collection: 'media-assets',
              id: entry.mediaId,
              depth: 0,
              req,
              overrideAccess: true,
            })
            if (
              relationId(asset.site) !== relationId(merged.site) ||
              asset.publicPolicy !== 'private' ||
              asset.rightsStatus !== 'approved'
            )
              throw new APIError(
                'Digital delivery requires approved private media belonging to the product site.',
                400,
              )
          }
        }
        return data
      },
      ({ data, originalDoc }) => {
        // RC3-20 SHOP-UX Pass 01: keep the denormalized listing projection
        // (min price / currency / availability) in step with the offers and
        // variants being written, so storefront filters and sorts can use
        // native indexed queries. Offers remain the only price truth.
        if (!data) return data
        const merged = { ...originalDoc, ...data } as {
          offers?: unknown
          variants?: unknown
        }
        if (Array.isArray(merged.offers) && Array.isArray(merged.variants)) {
          try {
            const derived = deriveCatalogListingFields(
              catalogProductFromDocument(merged as Record<string, unknown>),
            )
            data.minPriceMinor =
              derived.minPriceMinor === null
                ? null
                : derived.minPriceMinor.length <= 15
                  ? Number(derived.minPriceMinor)
                  : null
            data.priceCurrency = derived.priceCurrency
            data.anyAvailable = derived.anyAvailable
          } catch {
            // Derivation is best-effort: a malformed offers payload is
            // rejected by validateCatalogWrite above; never block the write
            // on the projection.
          }
        }
        return data
      },
    ],
    afterChange: [
      ...searchProjectionHooks('products').afterChange,
      async ({ doc, previousDoc, operation, req }) => {
        await recordPublishedPathHistory({
          collection: 'products',
          doc: doc as unknown as Record<string, unknown>,
          previousDoc: previousDoc as unknown as Record<string, unknown>,
          operation: operation as 'create' | 'update',
          payload: req.payload,
        })
        return doc
      },
    ],
    afterDelete: searchProjectionHooks('products').afterDelete,
  },
  fields: [
    ...ownerFields(),
    ref('merchantConnection', 'merchant-connections'),
    { name: 'catalogContractVersion', type: 'number', min: 1, defaultValue: 1, required: true },
    { name: 'name', type: 'text', required: true },
    { name: 'summary', type: 'textarea' },
    { name: 'slug', type: 'text', required: true },
    { name: 'canonicalPath', type: 'text', required: true },
    select('kind', [
      'physical',
      'digital',
      'pod-reference',
      'subscription',
      'membership',
      'donation',
      'affiliate',
      // RC3-CE: services/events (CE-02) and licensed rights (CE-10)
      // are canonical product kinds; both sell through this checkout.
      'service',
      'license',
    ]),
    select('state', ['draft', 'review', 'approved', 'published', 'archived'], 'draft'),
    { name: 'publishedAt', type: 'date' },
    {
      name: 'featured',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Merchant-curated: eligible for the storefront featured rail (RC3-20 SHOP-UX Pass 01).',
      },
    },
    {
      name: 'minPriceMinor',
      type: 'number',
      admin: {
        readOnly: true,
        description:
          'Derived at write time from active offers (lowest purchasable variant price, minor units). Projection only — offers remain the price truth.',
      },
    },
    {
      name: 'priceCurrency',
      type: 'text',
      admin: {
        readOnly: true,
        description: 'Currency of the derived minimum price.',
      },
    },
    {
      name: 'anyAvailable',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        readOnly: true,
        description: 'Derived at write time: at least one variant is purchasable right now.',
      },
    },
    { name: 'archivedAt', type: 'date' },
    { name: 'redirectTo', type: 'text' },
    { name: 'description', type: 'textarea' },
    {
      name: 'localized',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Prompt 2 reviewed product text keyed by locale; legal/payment copy is kept separately and reviewed.',
      },
    },
    ref('categories', 'categories'),
    { name: 'topics', type: 'relationship', relationTo: 'topics' as never, hasMany: true },
    { name: 'tags', type: 'relationship', relationTo: 'tags' as never, hasMany: true },
    { name: 'collections', type: 'relationship', relationTo: 'albums' as never, hasMany: true },
    { name: 'media', type: 'relationship', relationTo: 'media-assets' as never, hasMany: true },
    { name: 'relationships', type: 'relationship', relationTo: 'products' as never, hasMany: true },
    {
      name: 'productCapabilities',
      type: 'json',
      required: true,
      defaultValue: [],
      admin: {
        description:
          'Allowlisted capabilities: shippable, digital-entitlement, subscription, donation, affiliate, pod.',
      },
    },
    {
      name: 'optionDimensions',
      type: 'json',
      defaultValue: [],
      admin: {
        description:
          'Deliberate option dimensions and allowed values; variants are authored explicitly.',
      },
    },
    {
      name: 'variants',
      type: 'array',
      fields: [
        { name: 'sku', type: 'text', required: true },
        { name: 'title', type: 'text', required: true },
        { name: 'attributes', type: 'json', defaultValue: {} },
        { name: 'optionValues', type: 'json', defaultValue: {} },
        {
          name: 'status',
          type: 'select',
          options: ['active', 'unavailable', 'archived'],
          defaultValue: 'active',
        },
        { name: 'weightGrams', type: 'number', min: 1 },
        { name: 'dimensionsMm', type: 'json' },
        {
          name: 'inventoryPolicy',
          type: 'select',
          options: ['untracked', 'tracked', 'external-hook', 'pod-provider', 'affiliate', 'pod'],
          defaultValue: 'untracked',
        },
        { name: 'inventoryQuantity', type: 'number' },
        { name: 'inventoryReference', type: 'text' },
        {
          name: 'digitalFiles',
          type: 'relationship',
          relationTo: 'media-assets' as never,
          hasMany: true,
        },
        { name: 'podReference', type: 'json' },
      ],
    },
    {
      name: 'prices',
      type: 'array',
      fields: [
        { name: 'currency', type: 'text', required: true },
        { name: 'amountMinor', type: 'text', required: true },
        { name: 'compareAtMinor', type: 'text' },
        { name: 'variantSku', type: 'text' },
        { name: 'recurringInterval', type: 'select', options: ['month', 'year'] },
      ],
    },
    {
      name: 'offers',
      type: 'json',
      defaultValue: [],
      admin: {
        description: 'Versioned canonical price offers. Never overwrite historical versions.',
      },
    },
    {
      name: 'digitalDelivery',
      type: 'json',
      admin: {
        description:
          'Private media IDs, entitlement key, limits, expiry and malware/rights evidence. Originals are never public.',
      },
    },
    {
      name: 'affiliatePolicy',
      type: 'json',
      admin: {
        description:
          'Destination, disclosure, allowlisted tracking, observed remote facts and freshness window.',
      },
    },
    {
      name: 'podMappings',
      type: 'json',
      access: {
        read: ({ req }) =>
          Boolean(req.user && ['owner', 'administrator', 'staff'].includes(String(req.user.role))),
      },
      admin: {
        description:
          'Reviewed remote IDs/options, pinned artwork revision, mockup provenance and cost/availability snapshot.',
      },
    },
    {
      name: 'sourcePolicy',
      type: 'json',
      access: {
        read: ({ req }) =>
          Boolean(req.user && ['owner', 'administrator', 'staff'].includes(String(req.user.role))),
      },
      admin: {
        description:
          'RC3-20 adapter sourcing: per-variant source descriptors (own / dropship provider key + remote ref + observed cost/availability snapshot). Supplier facts are observations with a freshness window, never silent overwrites.',
      },
    },
    { name: 'disclosures', type: 'json', defaultValue: [] },
    { name: 'workflowAudit', type: 'json', defaultValue: [] },
    { name: 'revisionSnapshots', type: 'json', defaultValue: [] },
    { name: 'publishedPresentation', type: 'json' },
    {
      name: 'entitlement',
      type: 'text',
      admin: { description: 'Existing entitlement key for subscription/membership products.' },
    },
    { name: 'releaseRevision', type: 'text' },
    ...seoFields(),
    ...retentionFields(),
  ],
  indexes: [
    { fields: ['site', 'slug'], unique: true },
    { fields: ['site', 'canonicalPath'], unique: true },
  ],
}
export const Carts: CollectionConfig = {
  ...base('carts', 'id'),
  fields: [
    ...ownerFields(),
    ref('merchantConnection', 'merchant-connections'),
    { name: 'version', type: 'number', min: 1, defaultValue: 1, required: true },
    { name: 'guestTokenHash', type: 'text', index: true },
    ref('member', 'members'),
    { name: 'customerEmail', type: 'text' },
    { name: 'currency', type: 'text', required: true },
    { name: 'buyerCountry', type: 'text' },
    { name: 'items', type: 'json', required: true, defaultValue: [] },
    { name: 'appliedCouponCodes', type: 'json', defaultValue: [] },
    { name: 'shippingAddress', type: 'json' },
    { name: 'billingAddress', type: 'json' },
    { name: 'selectedShippingRateId', type: 'text' },
    { name: 'reconciliationNotes', type: 'json', defaultValue: [] },
    select('state', ['active', 'converted', 'abandoned', 'expired'], 'active'),
    { name: 'idempotencyKey', type: 'text', index: true },
    { name: 'expiresAt', type: 'date' },
  ],
}
export const Promotions: CollectionConfig = {
  ...base('promotions', 'code'),
  fields: [
    ...ownerFields(),
    { name: 'version', type: 'number', min: 1, defaultValue: 1, required: true },
    { name: 'code', type: 'text', required: true, index: true },
    { name: 'description', type: 'text', required: true },
    select('scope', ['order', 'line', 'category', 'shipping'], 'order'),
    select(
      'discountType',
      ['fixed-minor', 'percentage-basis-points', 'free-shipping'],
      'fixed-minor',
    ),
    { name: 'discountValue', type: 'text', required: true },
    { name: 'maxDiscountMinor', type: 'text' },
    { name: 'currency', type: 'text', required: true },
    { name: 'startsAt', type: 'date' },
    { name: 'endsAt', type: 'date' },
    { name: 'timezone', type: 'text' },
    select('status', ['active', 'paused', 'archived'], 'active'),
    select('stackingRule', ['exclusive', 'stackable', 'priority'], 'stackable'),
    { name: 'stackingPriority', type: 'number', defaultValue: 0, required: true },
    { name: 'usageLimitTotal', type: 'number' },
    { name: 'usageCount', type: 'number', defaultValue: 0, required: true },
    { name: 'usageLimitPerCustomer', type: 'number' },
    { name: 'eligibility', type: 'json', defaultValue: {} },
  ],
  indexes: [{ fields: ['site', 'code'], unique: true }],
}
export const CheckoutProposals: CollectionConfig = {
  ...base('checkout-proposals', 'id'),
  fields: [
    ...ownerFields(),
    ref('cart', 'carts', true),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'cartVersion', type: 'number', required: true },
    { name: 'currency', type: 'text', required: true },
    { name: 'customer', type: 'json', required: true },
    { name: 'shippingAddress', type: 'json' },
    { name: 'billingAddress', type: 'json' },
    { name: 'selectedShippingRate', type: 'json' },
    { name: 'pricingSnapshot', type: 'json', required: true },
    { name: 'taxSnapshot', type: 'json' },
    { name: 'consents', type: 'json', required: true },
    { name: 'fulfillmentSplit', type: 'json', required: true },
    { name: 'integrityHash', type: 'text', required: true },
    select('state', ['active', 'consumed', 'expired', 'cancelled'], 'active'),
    { name: 'expiresAt', type: 'date', required: true },
  ],
  indexes: [{ fields: ['site', 'integrityHash'] }],
}
export const InventoryReservations: CollectionConfig = {
  ...base('inventory-reservations', 'id'),
  fields: [
    ...ownerFields(),
    ref('cart', 'carts', true),
    ref('proposal', 'checkout-proposals'),
    ref('product', 'products', true),
    { name: 'variantSku', type: 'text', required: true },
    { name: 'quantity', type: 'number', required: true, min: 1 },
    select('status', ['active', 'consumed', 'released', 'expired'], 'active'),
    { name: 'expiresAt', type: 'date', required: true },
  ],
  indexes: [{ fields: ['site', 'variantSku', 'status'] }],
}
export const CheckoutSessions: CollectionConfig = {
  ...base('checkout-sessions', 'id'),
  fields: [
    ...ownerFields(),
    ref('cart', 'carts', true),
    ref('proposal', 'checkout-proposals'),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'currency', type: 'text', required: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'buyerCountry', type: 'text' },
    select(
      'state',
      ['open', 'pending', 'completed', 'failed', 'cancelled', 'abandoned', 'expired'],
      'open',
    ),
    { name: 'selectedCapabilityId', type: 'text' },
    { name: 'legalCopy', type: 'json', defaultValue: {} },
    { name: 'idempotencyKey', type: 'text', index: true },
    { name: 'bindingKey', type: 'text', index: true },
    { name: 'customerKey', type: 'text', index: true },
    { name: 'attempt', type: 'number', min: 1, defaultValue: 1, required: true },
    { name: 'guestAccessTokenHash', type: 'text', index: true },
    { name: 'returnPath', type: 'text' },
    { name: 'cancelPath', type: 'text' },
    { name: 'expiresAt', type: 'date' },
    { name: 'shippingExtension', type: 'json' },
    { name: 'taxExtension', type: 'json' },
  ],
}
export const PaymentAttempts: CollectionConfig = {
  ...base('payment-attempts', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('checkoutSession', 'checkout-sessions', true),
    ref('paymentIntent', 'payment-intents', true),
    ref('proposal', 'checkout-proposals'),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'attempt', type: 'number', min: 1, required: true },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'providerKey', type: 'text', required: true },
    { name: 'providerContractVersion', type: 'text', required: true },
    { name: 'providerImplementationVersion', type: 'text', required: true },
    { name: 'providerApiVersion', type: 'text', required: true },
    { name: 'providerReference', type: 'text', index: true },
    { name: 'providerPaymentReference', type: 'text', index: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select(
      'state',
      [
        'initiated',
        'action-required',
        'processing',
        'succeeded',
        'failed',
        'cancelled',
        'partially-refunded',
        'refunded',
        'disputed',
        'unknown',
      ],
      'initiated',
    ),
    { name: 'refundedAmountMinor', type: 'text', required: true, defaultValue: '0' },
    { name: 'lastProviderSequence', type: 'number' },
    // HARD-06 F6-4: ordering watermark for the payment reducer's
    // out-of-order guard (providers without sequence numbers deliver
    // events whose only ordering signal is occurredAt).
    { name: 'lastEventOccurredAt', type: 'date' },
    { name: 'processedEventIds', type: 'json', defaultValue: [] },
    { name: 'unknownSince', type: 'date' },
    { name: 'lastReconciledAt', type: 'date' },
    { name: 'nextReconcileAt', type: 'date' },
    { name: 'failure', type: 'json' },
    { name: 'expiresAt', type: 'date', required: true },
  ],
  indexes: [
    { fields: ['checkoutSession', 'attempt'], unique: true },
    { fields: ['providerKey', 'providerReference'] },
  ],
}
export const PaymentIntents: CollectionConfig = {
  ...base('payment-intents', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('checkoutSession', 'checkout-sessions', true),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'capabilityId', type: 'text', required: true },
    { name: 'providerKey', type: 'text', required: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select(
      'state',
      [
        'created',
        'requires-action',
        'pending',
        'paid',
        'failed',
        'cancelled',
        'expired',
        'refunded',
        'disputed',
        'exception',
      ],
      'created',
    ),
    { name: 'providerReference', type: 'text', index: true },
    {
      name: 'cryptoInvoice',
      type: 'json',
      admin: {
        description:
          'Noncustodial intent-bound invoice: destination, network, asset, exact amount, URI/QR, expiry, server-verified observations, confirmations and reorg history. Never private keys.',
      },
    },
    {
      name: 'fxQuote',
      type: 'json',
      admin: {
        description:
          'RC3-20 frozen FX quote for crypto rails (MoneySnapshot: fiat amount/currency, quotedAt, quoteSource, buyerConfirmedConversion) plus the quoted exact atomic amount. Frozen at intent creation; an expired unpaid intent is re-quoted as a new intent, never silently re-priced.',
      },
    },
    {
      name: 'exception',
      type: 'json',
      admin: {
        description: 'Scoped operational exception only; it does not alter financial history.',
      },
    },
    { name: 'financialEvents', type: 'json', defaultValue: [] },
    {
      name: 'orderLines',
      type: 'json',
      defaultValue: [],
      admin: {
        description: 'Server-priced immutable checkout snapshot; never copied from a later cart.',
      },
    },
    { name: 'expiresAt', type: 'date', required: true },
  ],
}
export const Orders: CollectionConfig = {
  ...base('orders', 'orderNumber'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  // RC4-10 note: Market fee accrual/reversal deliberately does NOT
  // ride an orders hook. Settlement and refund effects run inside
  // their own transactions with a transaction-scoped payload; a hook
  // reading through the request payload cannot see the uncommitted
  // order (proven in the RC4-10 run: findByID returned null for every
  // in-flight settlement). The calls live inside finalizeVerifiedOrder
  // and persistRefundEffects instead, on the same handle that writes
  // the order — see src/modules/marketplace/service.ts.
  fields: [
    ...ownerFields(),
    ref('checkoutSession', 'checkout-sessions', true),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'orderNumber', type: 'text', required: true, unique: true },
    select('state', [
      'pending-payment',
      'paid',
      'fulfilling',
      'fulfilled',
      'cancelled',
      'failed',
      'refunded',
      'exception',
    ]),
    { name: 'currency', type: 'text', required: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'items', type: 'json', required: true },
    { name: 'partySnapshot', type: 'json' },
    { name: 'addressSnapshot', type: 'json' },
    { name: 'totalsSnapshot', type: 'json' },
    { name: 'termsSnapshot', type: 'json' },
    { name: 'sourceSnapshot', type: 'json' },
    {
      name: 'referralAttribution',
      type: 'json',
      admin: {
        readOnly: true,
        description: 'Immutable consented referral snapshot from canonical settlement.',
      },
    },
    { name: 'downstreamInstructions', type: 'json', defaultValue: [] },
    { name: 'transitionLog', type: 'json', defaultValue: [] },
    { name: 'refundExtension', type: 'json' },
    { name: 'receipt', type: 'json' },
    {
      name: 'fulfillmentExtension',
      type: 'json',
      admin: {
        description:
          'External POD fulfillment state, provider request idempotency and tracking. CMS Order remains canonical.',
      },
    },
    { name: 'exception', type: 'json' },
    {
      name: 'posMetadata',
      type: 'json',
      admin: {
        description:
          'Optional note, tip, discount and receipt-brand snapshot; no card or wallet credentials.',
      },
    },
  ],
}
export const PaymentWebhookEvents: CollectionConfig = {
  ...base('payment-webhook-events', 'providerEventId'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const merchants = await req.payload.find({
        collection: 'merchant-connections',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { merchantConnection: { in: merchants.docs.map((merchant) => String(merchant.id)) } }
    },
  },
  fields: [
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'providerKey', type: 'text', required: true },
    { name: 'providerEventId', type: 'text', required: true },
    { name: 'payloadHash', type: 'text', required: true },
    { name: 'verifiedAt', type: 'date', required: true },
    { name: 'occurredAt', type: 'date' },
    { name: 'sequence', type: 'number' },
    { name: 'normalizedKind', type: 'text' },
    { name: 'providerReference', type: 'text', index: true },
    { name: 'sanitizedEvidence', type: 'json', defaultValue: {} },
    select('processingState', ['received', 'processing', 'processed', 'failed', 'gap'], 'received'),
    { name: 'attempts', type: 'number', min: 0, defaultValue: 0, required: true },
    { name: 'lastError', type: 'text' },
    { name: 'processedAt', type: 'date' },
    { name: 'outcome', type: 'json' },
  ],
  indexes: [{ fields: ['providerKey', 'providerEventId'], unique: true }],
}
export const CommerceRefunds: CollectionConfig = {
  ...base('commerce-refunds', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('order', 'orders', true),
    ref('paymentAttempt', 'payment-attempts', true),
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select('kind', ['partial', 'full']),
    select(
      'state',
      ['previewed', 'awaiting-approval', 'processing', 'succeeded', 'failed', 'unknown'],
      'previewed',
    ),
    { name: 'reason', type: 'text', required: true },
    { name: 'requestedBy', type: 'text', required: true },
    { name: 'approvedBy', type: 'text' },
    { name: 'providerRefundReference', type: 'text', index: true },
    { name: 'providerEvidence', type: 'json' },
    { name: 'downstreamPolicy', type: 'json', defaultValue: {} },
    { name: 'correctionReceipt', type: 'json' },
    { name: 'auditLog', type: 'json', defaultValue: [] },
  ],
}
export const CommerceDisputes: CollectionConfig = {
  ...base('commerce-disputes', 'providerDisputeReference'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('order', 'orders', true),
    ref('paymentAttempt', 'payment-attempts', true),
    { name: 'providerDisputeReference', type: 'text', required: true, unique: true, index: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select('state', ['open', 'under-review', 'won', 'lost', 'closed'], 'open'),
    { name: 'reason', type: 'text' },
    { name: 'deadlineAt', type: 'date' },
    { name: 'sanitizedEvidence', type: 'json', defaultValue: {} },
    { name: 'auditLog', type: 'json', defaultValue: [] },
  ],
}
export const CommerceReconciliationCases: CollectionConfig = {
  ...base('commerce-reconciliation-cases', 'legacyId'),
  timestamps: false,
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ref('site', 'sites', true),
    { name: 'legacyType', type: 'text', required: true },
    { name: 'legacyId', type: 'text', required: true },
    { name: 'reason', type: 'text', required: true },
    { name: 'evidence', type: 'json', required: true, defaultValue: {} },
    select('status', ['quarantined', 'resolved', 'dismissed'], 'quarantined'),
    { name: 'createdAt', type: 'date', required: true },
    { name: 'resolvedAt', type: 'date' },
  ],
  indexes: [{ fields: ['legacyType', 'legacyId'], unique: true }],
}
/**
 * HARD-06 F6-11: money records (donations) are undeletable, so the
 * supporter and donation-campaign records they reference must not
 * silently disappear either. Deleting either is refused while any
 * donation references it. (Products, carts and merchant connections
 * are operational records with their own lifecycles and are
 * deliberately not covered.)
 */
export const refuseDeleteWhenDonationsReference =
  (field: 'supporter' | 'campaign', label: string): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    const donations = await req.payload.count({
      collection: 'donations',
      where: { [field]: { equals: id } } as Where,
      overrideAccess: true,
    })
    if (donations.totalDocs > 0)
      throw new APIError(
        `This ${label} cannot be deleted while ${donations.totalDocs} donation(s) reference it. Donation records are retained permanently.`,
        409,
      )
  }

export const Supporters: CollectionConfig = {
  ...base('supporters', 'displayName'),
  hooks: {
    beforeDelete: [refuseDeleteWhenDonationsReference('supporter', 'supporter')],
  },
  fields: [
    ...ownerFields(),
    { name: 'displayName', type: 'text' },
    ref('member', 'members'),
    { name: 'emailHash', type: 'text', index: true },
    { name: 'providerReferences', type: 'json', defaultValue: [] },
    {
      name: 'visibilityPreference',
      type: 'select',
      defaultValue: 'public',
      options: ['public', 'anonymous', 'private'],
    },
  ],
}

const immutableFields =
  (fields: string[]) =>
  ({
    data,
    originalDoc,
    operation,
  }: {
    data?: Record<string, unknown>
    originalDoc?: Record<string, unknown>
    operation: string
  }) => {
    if (operation === 'update' && originalDoc)
      for (const field of fields) {
        if (
          data?.[field] !== undefined &&
          JSON.stringify(data[field]) !== JSON.stringify(originalDoc[field])
        )
          throw new Error(`${field} is an immutable donation snapshot.`)
      }
    return data
  }

/** Each published campaign revision is immutable; edits create a new version. */
export const DonationCampaigns: CollectionConfig = {
  ...base('donation-campaigns', 'title'),
  hooks: {
    beforeDelete: [refuseDeleteWhenDonationsReference('campaign', 'donation campaign')],
    beforeChange: [
      enforceSiteTenantBoundary([{ field: 'organization', collection: 'organizations' }]),
      ({ data, originalDoc, operation }) => {
        if (operation === 'create' && data?.lifecycle && data.lifecycle !== 'draft')
          throw new Error('Campaign revisions must begin in draft.')
        if (
          operation === 'update' &&
          originalDoc &&
          originalDoc.lifecycle !== 'draft' &&
          Object.keys(data ?? {}).some((field) => field !== 'lifecycle')
        )
          throw new Error('Published campaign versions are immutable; create a new version.')
        if (operation === 'update' && originalDoc?.lifecycle && data?.lifecycle)
          assertCampaignTransition(originalDoc.lifecycle as never, data.lifecycle as never)
        const value = { ...(originalDoc ?? {}), ...(data ?? {}) }
        if (
          value.startsAt &&
          value.endsAt &&
          Date.parse(String(value.endsAt)) <= Date.parse(String(value.startsAt))
        )
          throw new Error('Campaign end must follow its start.')
        const amounts = (value.allowedAmounts as string[] | undefined) ?? []
        if (amounts.some((amount) => !/^[1-9][0-9]*$/.test(amount)))
          throw new Error('Allowed amounts must be positive integer minor units.')
        if (value.goalAmountMinor && !/^[1-9][0-9]*$/.test(String(value.goalAmountMinor)))
          throw new Error('Campaign goal must be positive integer minor units.')
        if (
          (value.supporterEntitlement || value.supporterEntitlementTermDays) &&
          (!String(value.supporterEntitlement ?? '').trim() ||
            !Number.isInteger(Number(value.supporterEntitlementTermDays)) ||
            Number(value.supporterEntitlementTermDays) < 1)
        )
          throw new Error(
            'A supporter benefit needs both an entitlement name and a positive whole-day term.',
          )
        return data
      },
    ],
  },
  indexes: [{ fields: ['site', 'campaignKey', 'version'], unique: true }],
  fields: [
    ...ownerFields(),
    ref('organization', 'organizations'),
    { name: 'campaignKey', type: 'text', required: true, index: true },
    { name: 'version', type: 'number', required: true, min: 1 },
    { name: 'title', type: 'text', required: true },
    { name: 'story', type: 'richText' },
    { name: 'media', type: 'json', defaultValue: [] },
    { name: 'purpose', type: 'textarea', required: true },
    { name: 'designations', type: 'json', defaultValue: [] },
    { name: 'startsAt', type: 'date' },
    { name: 'endsAt', type: 'date' },
    { name: 'goalAmountMinor', type: 'text' },
    { name: 'goalRules', type: 'json', defaultValue: {} },
    { name: 'allowedAmounts', type: 'json', defaultValue: [] },
    { name: 'currency', type: 'text', required: true },
    {
      name: 'receiptEntityName',
      type: 'text',
      admin: { description: 'Entity name frozen onto each settled receipt.' },
    },
    { name: 'verifiedNonprofitStatus', type: 'checkbox', defaultValue: false },
    { name: 'verified501c3Status', type: 'checkbox', defaultValue: false },
    { name: 'verifiedTaxDeductibility', type: 'checkbox', defaultValue: false },
    { name: 'taxDisclaimer', type: 'textarea' },
    { name: 'donorWallMinimumMinor', type: 'text', defaultValue: '0' },
    { name: 'supporterEntitlement', type: 'text' },
    { name: 'supporterEntitlementTermDays', type: 'number', min: 1 },
    { name: 'recurrence', type: 'json', required: true, defaultValue: ['one-time'] },
    { name: 'feeCover', type: 'json' },
    select('privacyDefault', ['public', 'anonymous', 'private'], 'private'),
    { name: 'disclosures', type: 'json', required: true, defaultValue: [] },
    select(
      'lifecycle',
      ['draft', 'scheduled', 'active', 'paused', 'completed', 'archived'],
      'draft',
    ),
  ],
}

/** A donation intent is the frozen checkout request; provider truth stays in PaymentIntent. */
export const DonationIntents: CollectionConfig = {
  ...base('donation-intents', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  hooks: {
    beforeChange: [
      immutableFields([
        'idempotencyKey',
        'site',
        'campaign',
        'campaignVersion',
        'designation',
        'donorSnapshot',
        'moneySnapshot',
        'recognition',
        'publicDisplayName',
        'donorMessage',
        'trackingSource',
        'recurrence',
      ]),
      ({ data, originalDoc, operation }) => {
        if (operation === 'update' && originalDoc)
          for (const field of ['paymentIntent', 'subscription'])
            if (
              originalDoc[field] &&
              data?.[field] !== undefined &&
              JSON.stringify(data[field]) !== JSON.stringify(originalDoc[field])
            )
              throw new Error(`${field} linkage is immutable once attached.`)
        if (operation === 'update' && originalDoc?.lifecycle && data?.lifecycle)
          assertDonationTransition(originalDoc.lifecycle as never, data.lifecycle as never)
        return data
      },
    ],
  },
  fields: [
    ...ownerFields(),
    ref('campaign', 'donation-campaigns', true),
    { name: 'idempotencyKey', type: 'text', unique: true, index: true },
    { name: 'campaignVersion', type: 'number', required: true },
    { name: 'designation', type: 'text' },
    { name: 'donorSnapshot', type: 'json', required: true },
    { name: 'moneySnapshot', type: 'json', required: true },
    {
      name: 'recognition',
      type: 'select',
      required: true,
      options: ['public', 'anonymous', 'private'],
    },
    { name: 'publicDisplayName', type: 'text' },
    { name: 'donorMessage', type: 'textarea' },
    { name: 'trackingSource', type: 'json', defaultValue: {} },
    ref('paymentIntent', 'payment-intents'),
    ref('subscription', 'subscriptions'),
    select('recurrence', ['one-time', 'recurring'], 'one-time'),
    select(
      'lifecycle',
      ['created', 'pending', 'succeeded', 'failed', 'cancelled', 'refunded', 'disputed', 'unknown'],
      'created',
    ),
  ],
}

/**
 * Canonical contribution snapshot. Updates are prohibited; corrections append ledger events.
 *
 * HARD-06 F6-5: one donation per payment intent is also a DB
 * backstop — migration `20261209_120000_hard06_data_integrity` adds
 * the named unique index `donations_payment_intent_unique_idx` on
 * `payment_intent_id` (and fails loudly on pre-existing duplicates
 * rather than deduplicating money records). Ingestion's
 * find-then-create dedupe is no longer the only line of defence.
 */
export const Donations: CollectionConfig = {
  ...base('donations', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation }) => {
        if (operation === 'create' && data?.lifecycle && data.lifecycle !== 'succeeded')
          throw new Error('A donation snapshot is created only from successful payment evidence.')
        if (operation === 'update' && originalDoc?.lifecycle && data?.lifecycle)
          assertDonationTransition(originalDoc.lifecycle as never, data.lifecycle as never)
        for (const field of [
          'site',
          'donationIntent',
          'campaign',
          'paymentIntent',
          'subscription',
          'supporter',
          'donorSnapshot',
          'campaignSnapshot',
          'receiptSnapshot',
          'designation',
          'baseAmountMinor',
          'feeCoveredAmountMinor',
          'currency',
          'recognition',
          'publicDisplayName',
          'donorMessage',
          'trackingSource',
        ]) {
          if (
            operation === 'update' &&
            originalDoc &&
            data?.[field] !== undefined &&
            JSON.stringify(data[field]) !== JSON.stringify(originalDoc[field])
          )
            throw new Error(`${field} is an immutable donation snapshot.`)
        }
        return data
      },
    ],
  },
  fields: [
    ...ownerFields(),
    ref('donationIntent', 'donation-intents', true),
    ref('campaign', 'donation-campaigns', true),
    ref('paymentIntent', 'payment-intents', true),
    ref('subscription', 'subscriptions'),
    ref('supporter', 'supporters'),
    { name: 'donorSnapshot', type: 'json', required: true },
    { name: 'campaignSnapshot', type: 'json', required: true },
    { name: 'receiptSnapshot', type: 'json' },
    { name: 'designation', type: 'text' },
    { name: 'baseAmountMinor', type: 'text', required: true },
    { name: 'feeCoveredAmountMinor', type: 'text', required: true, defaultValue: '0' },
    { name: 'currency', type: 'text', required: true },
    {
      name: 'recognition',
      type: 'select',
      required: true,
      options: ['public', 'anonymous', 'private'],
    },
    { name: 'publicDisplayName', type: 'text' },
    { name: 'donorMessage', type: 'textarea' },
    { name: 'trackingSource', type: 'json', defaultValue: {} },
    select(
      'lifecycle',
      ['succeeded', 'partially-refunded', 'refunded', 'disputed', 'exception'],
      'succeeded',
    ),
  ],
}

export const DonationEvents: CollectionConfig = {
  ...base('donation-events', 'eventKey'),
  access: {
    create: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const [scopedDonations, scopedIntents] = await Promise.all([
        req.payload.find({
          collection: 'donations',
          where: { site: { in: grant.authorizedSiteIds } },
          depth: 0,
          limit: 0,
          pagination: false,
          overrideAccess: true,
        }),
        req.payload.find({
          collection: 'donation-intents',
          where: { site: { in: grant.authorizedSiteIds } },
          depth: 0,
          limit: 0,
          pagination: false,
          overrideAccess: true,
        }),
      ])
      const donationIds = scopedDonations.docs.map((d) => String(d.id))
      const intentIds = scopedIntents.docs.map((d) => String(d.id))
      const or: Where[] = []
      if (donationIds.length > 0) {
        or.push({ donation: { in: donationIds } })
      }
      if (intentIds.length > 0) {
        or.push({ donationIntent: { in: intentIds } })
      }
      if (or.length === 0) return false
      return { or }
    },
    update: () => false,
  },
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (Boolean(data?.donation) === Boolean(data?.donationIntent))
          throw new Error(
            'A donation event must reference exactly one donation or donation intent.',
          )
        return data
      },
    ],
  },
  fields: [
    ref('donation', 'donations'),
    ref('donationIntent', 'donation-intents'),
    { name: 'eventKey', type: 'text', required: true, unique: true },
    { name: 'kind', type: 'text', required: true },
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'actor', type: 'text' },
    { name: 'evidence', type: 'json', defaultValue: {} },
  ],
}
function normalizeSourceWhere(where: any): any {
  if (!where || typeof where !== 'object') return where
  if (Array.isArray(where)) return where.map(normalizeSourceWhere)
  for (const [key, val] of Object.entries(where)) {
    if (
      key === 'source' &&
      val &&
      typeof val === 'object' &&
      'equals' in (val as Record<string, unknown>)
    ) {
      const eq = String((val as Record<string, unknown>).equals ?? '')
      if (eq && !eq.includes(':')) {
        return {
          or: [
            { source: { equals: eq } },
            { source: { equals: `subscription:${eq}` } },
            { source: { equals: `order:${eq}` } },
          ],
        }
      }
    }
  }
  const result: Record<string, any> = {}
  for (const [key, val] of Object.entries(where)) {
    result[key] = val && typeof val === 'object' ? normalizeSourceWhere(val) : val
  }
  return result
}

export const Entitlements: CollectionConfig = {
  ...base('entitlements', 'entitlement'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  hooks: {
    beforeOperation: [
      ({ args, operation }) => {
        if (
          (operation === 'read' || operation === 'count') &&
          args &&
          'where' in args &&
          args.where
        ) {
          ;(args as { where: unknown }).where = normalizeSourceWhere(args.where)
        }
        return args
      },
    ],
  },
  fields: [
    ...ownerFields(),
    ref('supporter', 'supporters', true),
    ref('campaign', 'campaigns'),
    ref('paymentIntent', 'payment-intents'),
    { name: 'entitlement', type: 'text', required: true },
    { name: 'source', type: 'text', required: true },
    { name: 'startsAt', type: 'date', required: true },
    { name: 'endsAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'fulfillmentReference', type: 'json' },
    { name: 'resource', type: 'text' },
    { name: 'capability', type: 'text' },
    { name: 'scope', type: 'text' },
    { name: 'grantKey', type: 'text', unique: true, index: true },
    { name: 'limit', type: 'number', min: 0 },
    { name: 'evidence', type: 'json', defaultValue: {} },
  ],
}

/** Published agreements are immutable snapshots. A new price or policy is a new revision. */
export const PlanRevisions: CollectionConfig = {
  ...base('plan-revisions', 'name'),
  hooks: {
    beforeValidate: [
      ({ data }) => {
        try {
          if (data) validatePlanWrite(data)
        } catch (error) {
          throw new APIError(error instanceof Error ? error.message : 'Invalid plan.', 400)
        }
        return data
      },
    ],
  },
  access: {
    create: operatorSiteCreateAccess,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    { name: 'planKey', type: 'text', required: true, index: true },
    { name: 'revision', type: 'number', required: true, min: 1 },
    { name: 'name', type: 'text', required: true },
    {
      name: 'lifecycle',
      type: 'select',
      required: true,
      defaultValue: 'published',
      options: ['published', 'retired'],
    },
    { name: 'interval', type: 'select', required: true, options: ['week', 'month', 'year'] },
    { name: 'intervalCount', type: 'number', required: true, min: 1 },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    { name: 'trialDays', type: 'number', required: true, min: 0 },
    {
      name: 'trialEligibility',
      type: 'select',
      required: true,
      options: ['once_per_customer', 'unrestricted', 'none'],
    },
    { name: 'entitlements', type: 'json', required: true, defaultValue: [] },
    { name: 'cancelPolicy', type: 'select', required: true, options: ['immediate', 'period_end'] },
    { name: 'changePolicy', type: 'select', required: true, options: ['immediate', 'period_end'] },
    {
      name: 'taxPolicy',
      type: 'select',
      required: true,
      options: ['provider', 'inclusive', 'exclusive'],
    },
    { name: 'providerMappings', type: 'json', required: true, defaultValue: {} },
    { name: 'publishedAt', type: 'date', required: true },
  ],
  indexes: [{ fields: ['planKey', 'revision'], unique: true }],
}

export const Subscriptions: CollectionConfig = {
  ...base('subscriptions', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation, context }) => {
        if (operation === 'update' && originalDoc)
          for (const field of ['site', 'supporter', 'planRevision', 'planSnapshot', 'source']) {
            if (
              context?.subscriptionLifecycleTransition === true &&
              ['planRevision', 'planSnapshot'].includes(field)
            )
              continue
            if (
              data?.[field] !== undefined &&
              JSON.stringify(data[field]) !== JSON.stringify(originalDoc[field])
            )
              throw new Error(`Subscription ${field} is an immutable agreement snapshot.`)
          }
        return data
      },
    ],
  },
  fields: [
    ...ownerFields(),
    ref('supporter', 'supporters', true),
    ref('planRevision', 'plan-revisions', true),
    { name: 'planSnapshot', type: 'json', required: true },
    { name: 'providerKey', type: 'text', required: true },
    { name: 'providerCustomerReference', type: 'text' },
    { name: 'providerSubscriptionReference', type: 'text', index: true },
    { name: 'providerStatus', type: 'text' },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'incomplete',
      options: [
        'incomplete',
        'trialing',
        'active',
        'past_due',
        'grace',
        'paused',
        'cancel_at_period_end',
        'canceled',
        'expired',
        'incomplete_expired',
      ],
      index: true,
    },
    {
      name: 'source',
      type: 'select',
      required: true,
      options: ['provider', 'complimentary', 'migration'],
    },
    { name: 'currentPeriodStart', type: 'date', required: true },
    { name: 'currentPeriodEnd', type: 'date', required: true },
    { name: 'trialEnd', type: 'date' },
    { name: 'graceEnd', type: 'date' },
    { name: 'cancelAtPeriodEnd', type: 'checkbox', defaultValue: false },
    { name: 'settings', type: 'json', defaultValue: {} },
    { name: 'version', type: 'number', required: true, defaultValue: 1 },
    { name: 'lastEventSequence', type: 'number' },
    { name: 'lastEventOccurredAt', type: 'date' },
    { name: 'lastReconciledAt', type: 'date' },
    { name: 'checkoutKey', type: 'text', unique: true, index: true },
    { name: 'failure', type: 'json' },
  ],
}

export const SubscriptionEvents: CollectionConfig = {
  ...base('subscription-events', 'eventKey'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('subscription', 'subscriptions', true),
    { name: 'eventKey', type: 'text', required: true, unique: true, index: true },
    { name: 'providerEventId', type: 'text', index: true },
    { name: 'kind', type: 'text', required: true },
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'evidence', type: 'json', defaultValue: {} },
  ],
}

export const DigitalDeliveryGrants: CollectionConfig = {
  ...base('digital-delivery-grants', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('product', 'products', true),
    { name: 'variantSku', type: 'text', required: true },
    ref('entitlement', 'entitlements', true),
    ref('member', 'members'),
    ref('mediaAsset', 'media-assets', true),
    { name: 'grantKeyHash', type: 'text', required: true, unique: true, index: true },
    { name: 'downloadLimit', type: 'number', min: 1 },
    { name: 'downloadCount', type: 'number', min: 0, defaultValue: 0, required: true },
    { name: 'expiresAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'lastDownloadedAt', type: 'date' },
  ],
}

export const DigitalDownloadEvents: CollectionConfig = {
  ...base('digital-download-events', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('grant', 'digital-delivery-grants', true),
    ref('mediaAsset', 'media-assets', true),
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'outcome', type: 'select', required: true, options: ['allowed', 'denied'] },
    { name: 'reason', type: 'text' },
    { name: 'requestFingerprint', type: 'text', required: true },
  ],
}

export const CatalogImportRuns: CollectionConfig = {
  ...base('catalog-import-runs', 'checksum'),
  fields: [
    ...ownerFields(),
    { name: 'checksum', type: 'text', required: true, index: true },
    { name: 'mode', type: 'select', required: true, options: ['dry-run', 'apply'] },
    {
      name: 'status',
      type: 'select',
      required: true,
      options: ['planned', 'applied', 'replayed', 'rejected'],
    },
    { name: 'source', type: 'text', required: true },
    { name: 'summary', type: 'json', required: true },
    { name: 'appliedAt', type: 'date' },
  ],
  indexes: [{ fields: ['site', 'checksum', 'mode'], unique: true }],
}

export const PodConnections: CollectionConfig = {
  ...base('pod-connections', 'label'),
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        const value = { ...originalDoc, ...data }
        const merchant = await req.payload.findByID({
          collection: 'merchant-connections',
          id: String(value.merchantConnection?.id ?? value.merchantConnection ?? ''),
          depth: 0,
          req,
          overrideAccess: true,
        })
        if (
          String(typeof merchant.site === 'object' ? merchant.site.id : merchant.site) !==
          String(value.site?.id ?? value.site)
        )
          throw new APIError('POD merchant must belong to the connection site.', 400)
        if (data?.encryptedApiKey) {
          try {
            decryptCredential(data.encryptedApiKey)
          } catch {
            throw new APIError('Use an encrypted POD credential envelope.', 400)
          }
        }
        return data
      },
    ],
  },
  access: {
    create: (args) =>
      ['owner', 'administrator'].includes(String(args.req.user?.role))
        ? operatorSiteCreateAccess(args)
        : false,
    update: (args) =>
      ['owner', 'administrator'].includes(String(args.req.user?.role))
        ? operatorSiteUpdateAccess(args)
        : false,
    read: operatorSiteReadAccess,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('merchantConnection', 'merchant-connections', true),
    { name: 'providerKey', type: 'text', required: true },
    { name: 'label', type: 'text', required: true },
    { name: 'remoteStoreId', type: 'text' },
    { name: 'remoteStoreName', type: 'text' },
    {
      name: 'encryptedApiKey',
      type: 'text',
      access: { read: () => false },
      required: true,
      admin: {
        description: 'Encrypted credential envelope; never display or store plaintext secrets.',
      },
    },
    { name: 'encryptedWebhookSecret', type: 'text', access: { read: () => false } },
    select('status', ['active', 'degraded', 'disabled'], 'active'),
    { name: 'capabilities', type: 'json', defaultValue: {} },
    { name: 'lastHealthCheckedAt', type: 'date' },
    { name: 'lastHealthStatus', type: 'text' },
    { name: 'lastHealthReason', type: 'text' },
    { name: 'disabledReason', type: 'text' },
  ],
}

export const PodJobs: CollectionConfig = {
  ...base('pod-jobs', 'idempotencyKey'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('order', 'orders', true),
    ref('connection', 'pod-connections'),
    { name: 'providerKey', type: 'text', required: true },
    { name: 'packageIndex', type: 'number', required: true, defaultValue: 0 },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'payloadHash', type: 'text', required: true },
    select(
      'state',
      [
        'created',
        'on_hold',
        'submitting',
        'submitted',
        'in_production',
        'partially_shipped',
        'shipped',
        'delivered',
        'cancelled',
        'failed',
        'exception',
        'returned',
      ],
      'created',
    ),
    select('addressPolicy', ['domestic', 'international', 'po-box-rejected'], 'domestic'),
    { name: 'recipientSnapshot', type: 'json', required: true },
    { name: 'itemsSnapshot', type: 'json', required: true },
    { name: 'costSnapshot', type: 'json', required: true },
    { name: 'attemptCount', type: 'number', required: true, defaultValue: 0 },
    { name: 'externalOrderId', type: 'text', index: true },
    { name: 'trackingCarrier', type: 'text' },
    { name: 'trackingNumber', type: 'text' },
    { name: 'trackingUrl', type: 'text' },
    { name: 'shippedAt', type: 'date' },
    { name: 'holdExpiresAt', type: 'date' },
    { name: 'releasedAt', type: 'date' },
    { name: 'auditTrail', type: 'json', defaultValue: [] },
    { name: 'lastError', type: 'text' },
    ref('parentJob', 'pod-jobs'),
  ],
}

export const ManualFulfillmentPackages: CollectionConfig = {
  ...base('manual-fulfillment-packages', 'id'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('order', 'orders', true),
    { name: 'packageIndex', type: 'number', required: true, defaultValue: 0 },
    { name: 'source', type: 'text', required: true },
    select(
      'status',
      ['pending_acknowledgement', 'acknowledged', 'in_production', 'shipped', 'cancelled'],
      'pending_acknowledgement',
    ),
    { name: 'approvedLines', type: 'json', required: true },
    { name: 'permissionedAddressManifest', type: 'json', required: true },
    { name: 'instructions', type: 'textarea' },
    { name: 'acknowledgement', type: 'json' },
    { name: 'externalFulfillment', type: 'json' },
    { name: 'auditTrail', type: 'json', defaultValue: [] },
  ],
}
