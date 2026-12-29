import { satisfies, valid, validRange } from 'semver'

import type { Capability, Iso8601Instant } from '../core/contracts'
import { redact } from '../core/logging'
import type {
  CapabilityKey,
  ConnectionRecord,
  ExtensionManifest,
  ProviderAdapter,
} from './contracts'
import { normalizeProviderError, ProviderVerificationDeferred } from './contracts'

const extensionLabel = (manifest: ExtensionManifest) =>
  `Extension ${JSON.stringify(manifest.key)} version ${JSON.stringify(manifest.version)}`

/**
 * The frozen ID grammar for extension keys (contract v1 §2): lowercase
 * dot-separated segments, at least two. Kept as a local pattern because
 * contract-v1.ts builds on this module, not the reverse. A01-fix
 * (mismatch-02): the grammar is enforced here, in the manifest authority
 * itself — previously a bad key was only caught indirectly, one layer up,
 * as a descriptor conflict.
 */
const EXTENSION_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/

/**
 * Validates manifest metadata without loading extension code. SemVer's default
 * prerelease policy is intentional: stable ranges exclude prereleases unless a
 * prerelease comparator is explicitly present in the requested range.
 */
export function validateExtensionManifest(manifest: ExtensionManifest): string[] {
  const label = extensionLabel(manifest)
  const issues: string[] = []

  if (typeof manifest.key !== 'string' || !EXTENSION_KEY_PATTERN.test(manifest.key)) {
    issues.push(
      `${label} has an invalid extension key ${JSON.stringify(manifest.key)}; expected lowercase dot-separated segments (the frozen ID grammar).`,
    )
  }

  if (!valid(manifest.version)) {
    issues.push(`${label} has an invalid extension version; expected a valid semantic version.`)
  }

  for (const [field, range] of [
    ['compatibleCore', manifest.compatibleCore],
    ['compatibleSchema', manifest.compatibleSchema],
  ] as const) {
    if (!validRange(range)) {
      issues.push(`${label} has an invalid ${field} range ${JSON.stringify(range)}.`)
    }
  }

  return issues
}

const compatibilityIssue = (
  manifest: ExtensionManifest,
  target: 'core' | 'schema',
  version: string,
  range: string,
) => {
  const field = target === 'core' ? 'compatibleCore' : 'compatibleSchema'
  const label = extensionLabel(manifest)

  if (!valid(version)) {
    return `${label} cannot be evaluated against ${target} version ${JSON.stringify(version)}; it is not a valid semantic version (requested ${field} range ${JSON.stringify(range)}).`
  }

  // `satisfies` deliberately excludes prereleases from normal stable ranges.
  return satisfies(version, range)
    ? null
    : `${label} is incompatible with ${target} version ${JSON.stringify(version)}; requested ${field} range ${JSON.stringify(range)} does not include it.`
}

/**
 * An installed-set entry for {@link validateEnable}. Callers that know an
 * entry's lifecycle state may carry it on the entry; see the dependency
 * rule in validateEnable (A01-fix, mismatch-03).
 */
export type InstalledExtensionEntry = ExtensionManifest & { state?: string }

export function validateEnable(
  manifest: ExtensionManifest,
  installed: readonly InstalledExtensionEntry[],
  core: string,
  schema: string,
): string[] {
  const keys = new Set(installed.map((item) => item.key))
  const manifestIssues = validateExtensionManifest(manifest)
  const issues = [
    ...manifestIssues,
    ...(manifestIssues.some((issue) => issue.includes('compatibleCore'))
      ? []
      : [compatibilityIssue(manifest, 'core', core, manifest.compatibleCore)].filter(
          (issue): issue is string => issue !== null,
        )),
    ...(manifestIssues.some((issue) => issue.includes('compatibleSchema'))
      ? []
      : [compatibilityIssue(manifest, 'schema', schema, manifest.compatibleSchema)].filter(
          (issue): issue is string => issue !== null,
        )),
    // Contract §4: a dependency must be enabled for activation. When an
    // installed entry carries its lifecycle state, only `enabled`
    // satisfies the dependency (A01-fix, mismatch-03). Entries without a
    // state are the caller's pre-filtered installed set and satisfy by
    // presence — the lifecycle service passes bare manifests and enforces
    // the enabled rule itself against derived effective state.
    ...manifest.dependencies.flatMap((key) => {
      const entry = installed.find((item) => item.key === key)
      if (!entry) return [`missing dependency: ${key}`]
      if (entry.state !== undefined && entry.state !== 'enabled')
        return [`dependency not enabled: ${key}`]
      return []
    }),
    ...manifest.conflicts.filter((key) => keys.has(key)).map((key) => `conflict: ${key}`),
  ]
  return issues
}
/** Resolves an extension/provider key to its lifecycle state, when wired. */
export type LifecycleStateResolver = (key: string) => string | undefined
export class CapabilityRegistry {
  constructor(
    private readonly adapters: readonly ProviderAdapter[],
    private readonly lifecycleState?: LifecycleStateResolver,
  ) {}
  private enabled(key: string) {
    // Without a resolver the registry keeps its historical behaviour; with
    // one, non-enabled extensions fail closed.
    return !this.lifecycleState || this.lifecycleState(key) === 'enabled'
  }
  available(connections: readonly ConnectionRecord[], now: Iso8601Instant): readonly Capability[] {
    return connections.flatMap((connection) =>
      connection.status === 'active' &&
      (!connection.expiresAt || connection.expiresAt > now) &&
      this.enabled(connection.providerKey)
        ? connection.capabilities
        : [],
    )
  }
  has(key: CapabilityKey, connections: readonly ConnectionRecord[], now: Iso8601Instant) {
    return this.available(connections, now).some(
      (item) => item.key === key && item.support === 'supported',
    )
  }
  adapter(key: string) {
    if (!this.enabled(key)) return undefined
    return this.adapters.find((adapter) => adapter.contract.key === key)
  }
}
export function redactDiagnostic(error: unknown): string {
  return redact(String(error)) as string
}
export async function testConnection(
  adapter: ProviderAdapter,
  connection: ConnectionRecord,
  now: Iso8601Instant,
): Promise<ConnectionRecord> {
  try {
    const result = await adapter.test(connection)
    return {
      ...connection,
      status: 'active',
      capabilities: result.capabilities,
      lastHealthCheckAt: now,
      lastError: null,
    }
  } catch (error) {
    if (error instanceof ProviderVerificationDeferred) throw error
    // Mirror ProviderConnectionRuntime.failure(): only a recognizable
    // credential failure is 'expired_credentials'; anything else is a
    // retryable 'unavailable'.
    const normalized = normalizeProviderError(error)
    return {
      ...connection,
      status: 'invalid',
      lastHealthCheckAt: now,
      lastError: normalized,
    }
  }
}
