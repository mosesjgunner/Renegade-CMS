import type { ExtensionRecordStore, ExtensionLifecycleService } from './lifecycle'
import { ExtensionLifecycleService as LifecycleService } from './lifecycle'
import type { DiscoveredExtension } from './lifecycle'
import { exampleExtension } from './example-extension'
import { developmentEmailAdapter, localFilesystemAdapter } from './reference-adapters'

/**
 * The server-deployed discovery set: the only manifests the admin route may
 * act on. Callers name a key from this set — arbitrary manifests or code are
 * never accepted over the wire.
 */
export const DISCOVERED_EXTENSIONS: readonly DiscoveredExtension[] = [
  {
    manifest: exampleExtension.manifest,
    source: 'local-deployment',
    trusted: true,
    hooks: exampleExtension.hooks,
  },
  {
    manifest: developmentEmailAdapter.contract,
    source: 'local-deployment',
    trusted: true,
  },
  {
    manifest: localFilesystemAdapter.contract,
    source: 'local-deployment',
    trusted: true,
  },
]

export const discoveredExtension = (key: string) =>
  DISCOVERED_EXTENSIONS.find((candidate) => candidate.manifest.key === key)

/** Permissions the operator plane grants to the in-tree discovery set. */
export const DISCOVERY_GRANTED_PERMISSIONS: readonly string[] = [
  ...new Set(DISCOVERED_EXTENSIONS.flatMap((candidate) => candidate.manifest.permissions)),
]

export function createExtensionLifecycleService(
  store?: ExtensionRecordStore,
): ExtensionLifecycleService {
  const service = new LifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: DISCOVERY_GRANTED_PERMISSIONS,
    },
    store,
  )
  for (const candidate of DISCOVERED_EXTENSIONS) service.discover(candidate)
  return service
}
