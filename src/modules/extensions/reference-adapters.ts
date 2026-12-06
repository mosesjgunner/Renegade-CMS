import type { ProviderAdapter, ProviderContract } from './contracts'
const base = (
  key: `${string}.${string}`,
  group: ProviderContract['group'],
  provides: ProviderContract['provides'],
): ProviderContract => ({
  key,
  version: '1.0.0',
  family: 'provider',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides,
  requires: [],
  permissions: ['connections.manage'],
  configSchema: { version: 1, jsonSchema: { type: 'object' } },
  migrations: { owner: key, versions: [] },
  failureMode: 'degraded',
  dataOwner: 'renegade',
  exportOwner: 'renegade',
  retention: 'shared-policy-required',
  uninstall: 'retain',
  budget: {
    baseline: 'negligible',
    peak: 'one request',
    separateWorker: false,
    externalProvider: false,
    concurrency: 2,
    degradedMode: 'capability unavailable; canonical records remain readable',
  },
  group,
  contractVersion: 1,
  authorization: { modes: ['configuration'], minimumScopes: [] },
  rateLimits: { idempotency: 'supported' },
  ownership: {
    canonicalData: 'renegade',
    remoteData: 'provider',
    portability: 'export canonical references; never remote secrets',
  },
  disconnect: { revokeRemote: false, preserveCanonicalData: true, callbackOwner: key },
})
/**
 * Reference storage adapter backed by a real (in-memory) object store owned
 * by this adapter instance: execute() persists the bytes, and readObject()
 * observes them afterwards. It does the work; it does not echo the caller.
 */
export const localFilesystemObjects = new Map<string, string>()
export const localFilesystemAdapter: ProviderAdapter & {
  readObject(objectKey: string): string | null
} = {
  contract: base('storage.local-filesystem', 'Media', ['storage.object']),
  async test(connection) {
    if (connection.providerKey !== 'storage.local-filesystem')
      throw new Error(
        `connection providerKey ${connection.providerKey} does not match storage.local-filesystem`,
      )
    return {
      capabilities: [
        { key: 'storage.object', support: 'supported', observedAt: new Date().toISOString() },
      ],
    }
  },
  async execute({ capability, payload, idempotencyKey }) {
    if (capability !== 'storage.object') throw new Error('unsupported capability')
    const objectKey = typeof payload.objectKey === 'string' ? payload.objectKey : ''
    if (!objectKey) throw new Error('storage.object execute requires payload.objectKey')
    const contents = typeof payload.contents === 'string' ? payload.contents : ''
    localFilesystemObjects.set(objectKey, contents)
    return {
      providerRef: `local-filesystem:${objectKey}:${idempotencyKey}`,
      status: 'stored',
      rawStatus: 'stored',
      observedAt: new Date().toISOString(),
    }
  },
  readObject(objectKey: string) {
    return localFilesystemObjects.get(objectKey) ?? null
  },
}
export const developmentEmailAdapter: ProviderAdapter = {
  contract: base('email.development', 'Email', ['email.transactional']),
  async test(connection) {
    if (connection.providerKey !== 'email.development')
      throw new Error(
        `connection providerKey ${connection.providerKey} does not match email.development`,
      )
    return {
      capabilities: [
        { key: 'email.transactional', support: 'supported', observedAt: new Date().toISOString() },
      ],
    }
  },
  async execute({ capability, idempotencyKey }) {
    if (capability !== 'email.transactional') throw new Error('unsupported capability')
    // Development sink: nothing leaves the process. The receipt is keyed by
    // the idempotencyKey ARGUMENT (not a payload field) and its status names
    // the sink honestly instead of claiming a real delivery.
    return {
      providerRef: `development-sink:${idempotencyKey}`,
      status: 'development-sink',
      rawStatus: 'development-sink',
      observedAt: new Date().toISOString(),
    }
  },
}
