import type { CollectionConfig } from 'payload'

// Renegade ID trust records are operated through server-side identity
// code and tests only. Payload's generic REST and admin collection
// endpoints must not expose cross-install trust configuration (same
// posture as EnterpriseIdp.ts).
const denied = () => false

/**
 * RC4-12 #63 cross-install seam: an install trusts a remote Renegade ID
 * issuer only when a record here names it. `audience` is THIS install's
 * origin — assertions from the issuer must be addressed to us — and
 * `allowedScopes` must stay a subset of RENEGADE_ID_ALLOWED_SCOPES.
 */
export const RenegadeIdTrustedIssuers: CollectionConfig = {
  slug: 'renegade-id-trusted-issuers',
  // Trust configuration is operator data, not collaborative content: it
  // stays out of Payload's locked-documents relation (the pattern
  // Marketplace.ts and the other machine-data collections use), which
  // also keeps pre-migration upgrade states usable.
  lockDocuments: false,
  admin: { useAsTitle: 'issuer', group: 'Community', hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    { name: 'issuer', type: 'text', required: true, unique: true, index: true },
    { name: 'audience', type: 'text', required: true },
    { name: 'allowedScopes', type: 'json', required: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'disabled'],
    },
  ],
}
