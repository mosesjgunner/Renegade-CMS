import { GRANT_CATALOGUE_V1 } from './contract-v1'
import type { ExtensionRecordStore, ExtensionLifecycleService } from './lifecycle'
import { ExtensionLifecycleService as LifecycleService } from './lifecycle'
import type { DiscoveredExtension } from './lifecycle'
import { exampleExtension } from './example-extension'
import { nativeWorkflowTools } from './native-workflows'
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
    // A08: the example's deterministic workflow tool, published into
    // the agent tool runtime while the extension is enabled.
    tools: nativeWorkflowTools(),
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

/**
 * Deployment grant policy for the in-tree discovery set: the explicit,
 * operator-side list of catalogue permissions this deployment may grant
 * at all. It is deliberately NOT derived from the manifests' requests —
 * a manifest that starts requesting a new permission gains nothing until
 * this policy and a recorded review both allow it (A02, replacing the
 * wholesale auto-grant). Every key is a GRANT_CATALOGUE_V1 key: the three
 * permissions the in-tree manifests and machine-API tools use today.
 */
export const DEPLOYMENT_GRANT_POLICY: readonly string[] = [
  'connections.manage',
  'content.read',
  'forms.submission.read',
]

/**
 * @deprecated A02 replaced the request-derived auto-grant with
 * DEPLOYMENT_GRANT_POLICY; this alias remains for older imports only.
 */
export const DISCOVERY_GRANTED_PERMISSIONS: readonly string[] = DEPLOYMENT_GRANT_POLICY

export function createExtensionLifecycleService(
  store?: ExtensionRecordStore,
): ExtensionLifecycleService {
  const service = new LifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: DEPLOYMENT_GRANT_POLICY,
      grantCatalogue: GRANT_CATALOGUE_V1.map((entry) => entry.key),
    },
    store,
  )
  for (const candidate of DISCOVERED_EXTENSIONS) service.discover(candidate)
  return service
}
