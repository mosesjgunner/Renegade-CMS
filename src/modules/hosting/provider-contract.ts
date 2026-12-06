import type { ProviderContract } from '../extensions/contracts'
import { EXTENSION_CONTRACT_VERSION } from '../extensions/contracts'

/**
 * RC4-13 (#78): the provider contract for the hosting provisioning plane.
 *
 * Supplier selection is CONFIGURATION, per the governing plan: NODED is the
 * primary supplier and UpCloud is the AUTOMATIC fallback when one of the
 * recorded fallback triggers fires. Provider accounts, the reseller
 * application and any purchase are OWNER-ONLY and HELD — no live adapter is
 * implemented here, nothing is submitted anywhere, and an unconfigured live
 * supplier connection reports disabled/unverified (see LIVE_HOSTING_SUPPLIERS).
 * The only implemented adapter is the local sink (local-sink-adapter.ts),
 * which proves the seam end to end without a supplier.
 */

export const HOSTING_PROVIDER_KEY = 'hosting.local-sink' as const

export type HostingSupplierId = 'noded' | 'upcloud'

export type HostingFallbackTrigger =
  | 'reseller-application-declined'
  | 'post-application-prices-fail'
  | 'trial-deploy-fails'

export type HostingSupplierSelection = {
  primary: HostingSupplierId
  fallback: HostingSupplierId
  /** The fallback engages automatically when any of these triggers fires. */
  fallbackTriggers: readonly HostingFallbackTrigger[]
}

export const HOSTING_SUPPLIER_SELECTION: HostingSupplierSelection = {
  primary: 'noded',
  fallback: 'upcloud',
  fallbackTriggers: [
    'reseller-application-declined',
    'post-application-prices-fail',
    'trial-deploy-fails',
  ],
}

export type LiveHostingSupplier = {
  id: HostingSupplierId
  role: 'primary' | 'fallback'
  /** No live adapter exists until the owner completes the supplier leg. */
  adapterImplemented: false
  /** Honest status for any connection attempt before that leg lands. */
  unconfiguredStatus: 'disabled' | 'unverified'
  blockedOn: string
}

export const LIVE_HOSTING_SUPPLIERS: readonly LiveHostingSupplier[] = [
  {
    id: 'noded',
    role: 'primary',
    adapterImplemented: false,
    unconfiguredStatus: 'disabled',
    blockedOn:
      'Owner-only and held: the NODED reseller application and account are the owner’s to submit personally; no adapter is faked before that leg lands.',
  },
  {
    id: 'upcloud',
    role: 'fallback',
    adapterImplemented: false,
    unconfiguredStatus: 'disabled',
    blockedOn:
      'Owner-only and held: engages automatically only when a NODED fallback trigger fires; no account exists and no adapter is faked before then.',
  },
]

export const liveHostingSupplier = (id: HostingSupplierId): LiveHostingSupplier => {
  const supplier = LIVE_HOSTING_SUPPLIERS.find((candidate) => candidate.id === id)
  if (!supplier) throw new Error(`unknown hosting supplier: ${id}`)
  return supplier
}

/**
 * What a hosting connection reports before a live supplier leg exists:
 * never 'active', never 'configured' — disabled when nothing is configured,
 * unverified when something claims to be configured but no live adapter can
 * prove it.
 */
export const hostingSupplierConnectionStatus = (
  supplier: HostingSupplierId,
  configured: boolean,
): 'disabled' | 'unverified' => {
  const record = liveHostingSupplier(supplier)
  return configured ? 'unverified' : record.unconfiguredStatus
}

export const HOSTING_MINIMUM_SCOPES = ['hosting:provision', 'hosting:lifecycle'] as const

export const hostingProviderContract: ProviderContract = {
  key: HOSTING_PROVIDER_KEY,
  version: '1.0.0',
  family: 'provider',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides: ['hosting.instance.provision', 'hosting.instance.lifecycle'],
  requires: [],
  permissions: ['connections.manage'],
  configSchema: {
    version: 1,
    jsonSchema: {
      type: 'object',
      properties: {
        supplier: {
          type: 'string',
          enum: ['local-sink', 'noded', 'upcloud'],
          description:
            'Supplier selection. local-sink is the implemented local proof adapter; noded is the primary live supplier and upcloud the automatic fallback — both live legs are owner-held and unimplemented.',
        },
        primarySupplier: { type: 'string', enum: ['noded'], default: 'noded' },
        fallbackSupplier: { type: 'string', enum: ['upcloud'], default: 'upcloud' },
        fallbackTriggers: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'reseller-application-declined',
              'post-application-prices-fail',
              'trial-deploy-fails',
            ],
          },
          default: [
            'reseller-application-declined',
            'post-application-prices-fail',
            'trial-deploy-fails',
          ],
        },
        targetDir: {
          type: 'string',
          description: 'Local-sink only: directory the rendered standard instances are written to.',
        },
      },
      required: ['supplier'],
    },
  },
  migrations: { owner: HOSTING_PROVIDER_KEY, versions: [] },
  failureMode: 'fail-closed',
  dataOwner: 'renegade',
  exportOwner: 'renegade',
  retention: 'shared-policy-required',
  uninstall: 'delete-confirmed',
  budget: {
    baseline: 'negligible',
    peak: 'one provisioning render',
    separateWorker: false,
    externalProvider: false,
    concurrency: 1,
    degradedMode: 'provisioning unavailable; already-provisioned instances keep running',
  },
  group: 'Hosting',
  contractVersion: EXTENSION_CONTRACT_VERSION,
  authorization: { modes: ['configuration'], minimumScopes: [...HOSTING_MINIMUM_SCOPES] },
  rateLimits: { idempotency: 'required' },
  ownership: {
    canonicalData: 'renegade',
    remoteData: 'provider',
    portability: 'export the rendered instance configuration; never supplier secrets',
  },
  // The local sink's revoke is real: disconnect deletes the rendered local
  // instances this connection provisioned. Live suppliers inherit the same
  // contract shape when their owner-held legs land.
  disconnect: {
    revokeRemote: true,
    preserveCanonicalData: true,
    callbackOwner: HOSTING_PROVIDER_KEY,
  },
}
