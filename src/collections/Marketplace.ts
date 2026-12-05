import type { CollectionConfig, Field } from 'payload'
import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
} from '../modules/operations/operator-grants'
import { ownerFields } from './canonical-shared'

/**
 * RC4-10 Marketplace collections (#52). A seller is a site enrolled in
 * the Market; listings are either mirrors of the seller's own published
 * products or items accepted from the seller's signed catalog
 * submission; fees are the server-computed Market charge recorded
 * against the seller (a receivable — never a withholding, because
 * checkout is seller-owned and Renegade holds no seller funds).
 */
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

export const MarketSellers: CollectionConfig = {
  ...base('market-sellers', 'displayName'),
  fields: [
    ...ownerFields(),
    { name: 'displayName', type: 'text', required: true },
    select('status', ['pending', 'active', 'suspended'], 'pending'),
    select('hostingMode', ['hosted', 'self-hosted'], 'hosted'),
    {
      name: 'stockingModes',
      type: 'select',
      hasMany: true,
      required: true,
      options: ['own-inventory', 'affiliate', 'dropship'],
      admin: {
        description:
          'How this shop stocks: its own inventory, an affiliate storefront, or a dropshipping supplier. One storefront and one checkout either way.',
      },
    },
    { name: 'city', type: 'text' },
    { name: 'region', type: 'text' },
    { name: 'country', type: 'text' },
    {
      name: 'latitude',
      type: 'number',
      admin: { description: 'Shop location for local-centric discovery (nearest shops first).' },
    },
    { name: 'longitude', type: 'number' },
    {
      name: 'catalogKeyId',
      type: 'text',
      index: true,
      admin: {
        description: 'Key id of the seller catalog signing key (RSA-SHA256).',
      },
    },
    {
      name: 'catalogPublicKeyPem',
      type: 'textarea',
      admin: {
        description:
          'Public key that verifies this seller’s signed catalog submissions. Public material only — never a private key.',
      },
    },
    { name: 'enrolledAt', type: 'date' },
    { name: 'suspensionReason', type: 'text' },
  ],
}

export const MarketListings: CollectionConfig = {
  ...base('market-listings', 'title'),
  fields: [
    ...ownerFields(),
    ref('seller', 'market-sellers', true),
    ref('sourceProduct', 'products'),
    {
      name: 'externalRef',
      type: 'text',
      index: true,
      admin: {
        description: 'The seller’s own reference for items accepted from a signed catalog.',
      },
    },
    { name: 'title', type: 'text', required: true },
    { name: 'priceAmountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select('stockingMode', ['own-inventory', 'affiliate', 'dropship'], 'own-inventory'),
    select('status', ['listed', 'delisted', 'taken-down'], 'listed'),
    { name: 'takedownReason', type: 'text' },
    { name: 'catalogChecksum', type: 'text', index: true },
  ],
}

export const MarketFees: CollectionConfig = {
  ...base('market-fees', 'id'),
  access: {
    // Fee records are written only by the marketplace service (via the
    // orders hook / reconcile path) and are never edited by hand: the
    // ledger of what the Market charged must not be rewritable.
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('seller', 'market-sellers', true),
    ref('order', 'orders', true),
    { name: 'orderNumber', type: 'text', required: true },
    { name: 'grossAmountMinor', type: 'text', required: true },
    { name: 'feeAmountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    select('basis', ['hosted-free', 'flat-plus-percent'], 'hosted-free'),
    select('status', ['accrued', 'reversed'], 'accrued'),
    { name: 'explanation', type: 'textarea', required: true },
    { name: 'reversedAt', type: 'date' },
    { name: 'reversalReason', type: 'text' },
  ],
}

export const MarketCatalogSubmissions: CollectionConfig = {
  ...base('market-catalog-submissions', 'checksum'),
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...ownerFields(),
    ref('seller', 'market-sellers', true),
    { name: 'checksum', type: 'text', required: true, index: true },
    { name: 'keyId', type: 'text', required: true },
    select('status', ['accepted', 'rejected'], 'rejected'),
    { name: 'rejectionReason', type: 'text' },
    { name: 'itemCount', type: 'number', required: true, defaultValue: 0 },
    { name: 'submittedAt', type: 'date', required: true },
  ],
}
