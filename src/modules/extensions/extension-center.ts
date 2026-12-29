import type { ModuleStateReport } from '../module-adapter'
import type { ExtensionManifest, ResourceBudget } from './contracts'
import {
  extensionManifestDigest,
  type ExtensionHealth,
  type ExtensionLifecycleState,
  type ExtensionRecord,
  type ExtensionSource,
} from './lifecycle'

/**
 * EXTENSION-PRO A06 — Extension Center read/policy layer.
 *
 * The Center is a view over the real registries and stores built by
 * A02 (lifecycle records + recorded review), A04 (package runtime
 * pointers) and A05 (the native-module adapter). Nothing in this module
 * invents state: every field is derived from a record, a manifest, a
 * plan or a stored document passed in by the caller, and every blocked
 * action is expressed as a structured denial carrying a reason and a
 * recovery path (the workbook's acceptance shape), never a bare error.
 */

/* ------------------------------------------------------------------ */
/* Blocked actions                                                     */
/* ------------------------------------------------------------------ */

export type BlockedAction = { error: string; reason: string; recovery: string }

export function blockedAction(error: string, reason: string, recovery: string): BlockedAction {
  return { error, reason, recovery }
}

/* ------------------------------------------------------------------ */
/* Grant diff                                                          */
/* ------------------------------------------------------------------ */

export type GrantDiffEntryState =
  | 'granted'
  | 'reviewed-not-granted'
  | 'not-reviewed'
  | 'outside-policy'
  | 'outside-catalogue'

export type GrantDiffEntry = {
  permission: string
  inCatalogue: boolean
  inPolicy: boolean
  reviewed: boolean
  granted: boolean
  state: GrantDiffEntryState
}

export type GrantDiff = {
  entries: GrantDiffEntry[]
  requested: readonly string[]
  reviewed: readonly string[]
  granted: readonly string[]
  /** True when the recorded review still binds to the manifest bytes on record. */
  digestBound: boolean
  allGranted: boolean
}

/**
 * The grant diff the Center shows for one record: for every permission
 * the manifest requests, where it stands in the A02 intersection —
 * frozen catalogue ∩ deployment policy ∩ recorded review — and whether
 * the recorded review still covers the exact manifest on record.
 */
export function grantDiffFor(
  record: ExtensionRecord,
  input: { deploymentPolicy: readonly string[]; catalogue?: readonly string[] },
): GrantDiff {
  const digest = extensionManifestDigest(record.manifest)
  const digestBound =
    record.manifest.permissions.length === 0 ||
    (record.approvedDigest !== null && record.approvedDigest === digest)
  const entries: GrantDiffEntry[] = record.manifest.permissions.map((permission) => {
    const inCatalogue = input.catalogue ? input.catalogue.includes(permission) : true
    const inPolicy = input.deploymentPolicy.includes(permission)
    const reviewed = record.permissionsReviewed.includes(permission)
    const granted = record.grantedPermissions.includes(permission)
    const state: GrantDiffEntryState = granted
      ? 'granted'
      : !inCatalogue
        ? 'outside-catalogue'
        : !inPolicy
          ? 'outside-policy'
          : !reviewed
            ? 'not-reviewed'
            : 'reviewed-not-granted'
    return { permission, inCatalogue, inPolicy, reviewed, granted, state }
  })
  return {
    entries,
    requested: record.manifest.permissions,
    reviewed: record.permissionsReviewed,
    granted: record.grantedPermissions,
    digestBound,
    allGranted: entries.every((entry) => entry.state === 'granted'),
  }
}

/* ------------------------------------------------------------------ */
/* Configure: JSON-schema subset validation                            */
/* ------------------------------------------------------------------ */

const typeMatches = (type: string, value: unknown): boolean => {
  switch (type) {
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return true
  }
}

function validateValue(schema: Record<string, unknown>, value: unknown, path: string): string[] {
  const issues: string[] = []
  const label = path || 'config'
  const type = typeof schema.type === 'string' ? schema.type : undefined
  if (type && !typeMatches(type, value)) {
    issues.push(`${label} must be of type ${type}.`)
    return issues
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => option === value)) {
    issues.push(`${label} must be one of: ${schema.enum.map(String).join(', ')}.`)
    return issues
  }
  if (type === 'array' && Array.isArray(value)) {
    const items = schema.items as Record<string, unknown> | undefined
    if (items) {
      value.forEach((item, index) => {
        issues.push(...validateValue(items, item, `${label}[${index}]`))
      })
    }
    return issues
  }
  if (type === 'object' || (type === undefined && typeof value === 'object' && value !== null)) {
    const record = value as Record<string, unknown>
    const properties =
      schema.properties && typeof schema.properties === 'object'
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : {}
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !(key in record))
          issues.push(`${label}.${key} is required by the config schema.`)
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in record)
        issues.push(...validateValue(propertySchema, record[key], `${label}.${key}`))
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties))
          issues.push(`${label}.${key} is not declared in the config schema.`)
      }
    }
  }
  return issues
}

/**
 * Validates an operator-supplied configuration against the manifest's
 * declared configSchema (the JSON-schema subset manifests use: type,
 * properties, required, additionalProperties, enum, items). Returns a
 * list of human-readable issues; an empty list means the config may be
 * stored. The schema is the manifest's own — the Center never invents
 * configuration fields.
 */
export function validateExtensionConfig(
  configSchema: ExtensionManifest['configSchema'],
  value: unknown,
): string[] {
  const schema = (configSchema?.jsonSchema ?? {}) as Record<string, unknown>
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return ['config must be a JSON object.']
  return validateValue(schema, value, '')
}

/* ------------------------------------------------------------------ */
/* Uninstall choices                                                   */
/* ------------------------------------------------------------------ */

export type UninstallMode = 'retain' | 'archive' | 'export' | 'delete'
export type UninstallCheck = { ok: true; mode: UninstallMode } | ({ ok: false } & BlockedAction)

const MODE_FOR_POLICY: Record<ExtensionManifest['uninstall'], UninstallMode> = {
  retain: 'retain',
  archive: 'archive',
  export: 'export',
  'delete-confirmed': 'delete',
}

/**
 * Validates an uninstall request against the manifest's declared
 * uninstall policy. The mode defaults to the policy's own mode — except
 * delete, which is never a default: it must be chosen explicitly AND
 * confirmed separately. An export-policy uninstall requires a completed
 * export on record. Every refusal carries a reason and a recovery.
 */
export function checkUninstallRequest(
  policy: ExtensionManifest['uninstall'],
  input: { mode?: string; confirmDelete?: boolean; exported?: boolean },
): UninstallCheck {
  const expected = MODE_FOR_POLICY[policy]
  if (input.mode !== undefined && input.mode !== expected) {
    return {
      ok: false,
      ...blockedAction(
        'Uninstall mode does not match this extension’s uninstall policy.',
        `This extension declares the "${policy}" uninstall policy, so only the "${expected}" choice is available; "${input.mode}" would contradict the manifest the operator reviewed.`,
        `Use the "${expected}" uninstall choice for this extension, or have the extension author change its declared uninstall policy in a new release.`,
      ),
    }
  }
  if (policy === 'delete-confirmed') {
    if (input.mode !== 'delete') {
      return {
        ok: false,
        ...blockedAction(
          'Delete must be chosen explicitly.',
          'This extension declares the "delete-confirmed" uninstall policy: uninstalling deletes its data, so delete is never the default choice.',
          'Choose the delete option explicitly, then confirm the deletion separately.',
        ),
      }
    }
    if (input.confirmDelete !== true) {
      return {
        ok: false,
        ...blockedAction(
          'Delete requires a separate confirmation.',
          'Choosing delete is not enough: this extension’s policy requires a separate confirmation before its data is deleted.',
          'Confirm the deletion in the separate confirmation step, or pick a different action.',
        ),
      }
    }
  }
  if (policy === 'export' && input.exported !== true) {
    return {
      ok: false,
      ...blockedAction(
        'An export is required before uninstall.',
        'This extension declares the "export" uninstall policy: its data must be exported before the extension is removed, and no completed export is on record.',
        'Run the export action for this extension first; the uninstall will then be available.',
      ),
    }
  }
  return { ok: true, mode: expected }
}

/* ------------------------------------------------------------------ */
/* Unified center items                                                */
/* ------------------------------------------------------------------ */

export type ExtensionCenterAuditEntry = {
  id: string
  action: string
  outcome: string
  occurredAt: string
  subject?: unknown
}

export type ExtensionCenterPointer = {
  release: string
  digest: string
  activatedAt: string
}

export type ExtensionCenterExtensionItem = {
  kind: 'extension'
  key: string
  label: string
  family: ExtensionManifest['family']
  source: ExtensionSource
  state: ExtensionLifecycleState
  diagnostics: readonly string[]
  currentVersion: string | null
  candidateVersion: string
  updateAvailable: boolean
  provides: readonly string[]
  requires: readonly string[]
  permissions: readonly string[]
  grantDiff: GrantDiff
  dependencies: readonly string[]
  conflicts: readonly string[]
  budget: ResourceBudget
  health: ExtensionHealth | null
  restartRequired: boolean
  generation: number
  reviewedBy: string | null
  reviewedAt: string | null
  approvedDigest: string | null
  candidateDigest: string | null
  installedAt: string | null
  appliedMigrationVersions: readonly string[]
  uninstallPolicy: ExtensionManifest['uninstall']
  config: Record<string, unknown>
  configSchema: ExtensionManifest['configSchema']
  lastExportAt: string | null
  capabilities: readonly string[]
  canRollback: boolean
  packagePointer: ExtensionCenterPointer | null
  packagePrevious: ExtensionCenterPointer | null
  audit: ExtensionCenterAuditEntry[]
}

export function extensionCenterItem(input: {
  record: ExtensionRecord
  capabilities: readonly string[]
  deploymentPolicy: readonly string[]
  catalogue?: readonly string[]
  audit?: ExtensionCenterAuditEntry[]
  packagePointer?: ExtensionCenterPointer | null
  packagePrevious?: ExtensionCenterPointer | null
  /**
   * The staged successor's manifest when one is pending (A06-fix):
   * the candidate version is then the successor's — before this, the
   * item could only ever name the installed release as its own
   * candidate, which is how the Center hid F-07's unreachable upgrade.
   */
  candidateManifest?: ExtensionManifest | null
}): ExtensionCenterExtensionItem {
  const { record } = input
  return {
    kind: 'extension',
    key: record.manifest.key,
    label: record.manifest.key,
    family: record.manifest.family,
    source: record.source,
    state: record.state,
    diagnostics: record.diagnostics,
    currentVersion: record.installedVersion,
    candidateVersion: input.candidateManifest?.version ?? record.manifest.version,
    updateAvailable: record.updatedVersion !== null,
    provides: record.manifest.provides,
    requires: record.manifest.requires,
    permissions: record.manifest.permissions,
    grantDiff: grantDiffFor(record, {
      deploymentPolicy: input.deploymentPolicy,
      catalogue: input.catalogue,
    }),
    dependencies: record.manifest.dependencies,
    conflicts: record.manifest.conflicts,
    budget: record.manifest.budget,
    health: record.health,
    restartRequired: record.restartRequired,
    generation: record.generation,
    reviewedBy: record.reviewedBy,
    reviewedAt: record.reviewedAt,
    approvedDigest: record.approvedDigest,
    candidateDigest: record.candidateDigest,
    installedAt: record.installedAt,
    appliedMigrationVersions: record.appliedMigrationVersions,
    uninstallPolicy: record.manifest.uninstall,
    config: record.config,
    configSchema: record.manifest.configSchema,
    lastExportAt: record.lastExportAt,
    capabilities: input.capabilities,
    canRollback: record.source === 'trusted-package' && (input.packagePrevious ?? null) !== null,
    packagePointer: input.packagePointer ?? null,
    packagePrevious: input.packagePrevious ?? null,
    audit: input.audit ?? [],
  }
}

export type ExtensionCenterModuleItem = {
  kind: 'module'
  key: string
  label: string
  requestedState: 'enabled' | 'disabled'
  registeredState: 'registered' | 'unregistered' | 'partial'
  effectiveState: 'registered' | 'unregistered' | 'drift'
  drift: boolean
  dependencies: readonly string[]
  dependencyClosure: readonly string[]
  missingDependencies: readonly string[]
  prunedFields: ModuleStateReport['prunedFields']
  counts: { collections: number; globals: number; tasks: number }
}

export function moduleCenterItem(report: ModuleStateReport): ExtensionCenterModuleItem {
  return {
    kind: 'module',
    key: report.id,
    label: report.title,
    requestedState: report.requestedState,
    registeredState: report.registeredState,
    effectiveState: report.effectiveState,
    drift: report.effectiveState === 'drift',
    dependencies: report.dependencies,
    dependencyClosure: report.dependencyClosure,
    missingDependencies: report.missingDependencies,
    prunedFields: report.prunedFields,
    counts: { collections: report.collections, globals: report.globals, tasks: report.tasks },
  }
}

export type ExtensionCenterThemeItem = {
  kind: 'theme'
  key: string
  label: string
  source: string
  version: string | null
  renderer: string | null
  compatible: boolean
  digest: string | null
  error: string | null
}

export function themeCenterItem(input: {
  key: string
  label: string
  source: string
  version?: string | null
  renderer?: string | null
  compatible: boolean
  digest?: string | null
  error?: string | null
}): ExtensionCenterThemeItem {
  return {
    kind: 'theme',
    key: input.key,
    label: input.label,
    source: input.source,
    version: input.version ?? null,
    renderer: input.renderer ?? null,
    compatible: input.compatible,
    digest: input.digest ?? null,
    error: input.error ?? null,
  }
}

export type ExtensionCenterConnectorItem = {
  kind: 'connector'
  key: string
  collection: string
  group: string
  providerKey: string
  label: string
  siteId: string | null
  state: string
  health: string
  scopes: readonly string[]
  /** Presence only — the reference itself never crosses into the Center payload. */
  hasVaultReference: boolean
}

/**
 * Compact connector row for the Center, derived from the stored
 * connection document with the same status/health rules the
 * connections view applies. Only the PRESENCE of a vault/credential
 * reference is reported — never the reference or any secret material.
 */
export function connectorCenterItem(
  collection: string,
  doc: Record<string, unknown>,
): ExtensionCenterConnectorItem {
  const base = {
    kind: 'connector' as const,
    key: String(doc.id ?? ''),
    collection,
    siteId: doc.site != null ? String(doc.site as string) : null,
  }
  switch (collection) {
    case 'merchant-connections': {
      const state =
        doc.status === 'active' ? 'active' : doc.status === 'degraded' ? 'degraded' : 'disabled'
      return {
        ...base,
        group: 'Payments & Support',
        providerKey: String(doc.providerKey || 'merchant'),
        label: String(doc.label || doc.providerKey || 'Merchant Gateway'),
        state,
        health: state === 'active' ? 'unknown' : 'warning',
        scopes: ['payments.checkout.one_time', 'payments.subscription.recurring'],
        hasVaultReference: Boolean(doc.credentialReference),
      }
    }
    case 'social-accounts': {
      const health = doc.credentialHealth
      const state =
        health === 'healthy'
          ? 'active'
          : health === 'expired'
            ? 'expired'
            : health === 'revoked'
              ? 'revoked'
              : 'unconfigured'
      const postTypes = (doc.capabilities as { postTypes?: unknown } | undefined)?.postTypes
      return {
        ...base,
        group: 'Social',
        providerKey: String(doc.network || 'social'),
        label: String(doc.displayName || doc.network || 'Social Account'),
        state,
        health: state === 'active' ? 'healthy' : 'warning',
        scopes: Array.isArray(postTypes)
          ? postTypes.map((postType) => `social.publish.${String(postType)}`)
          : ['social.publish.text'],
        hasVaultReference: Boolean(doc.connectionReference),
      }
    }
    case 'pod-connections': {
      const state =
        doc.status === 'active' ? 'active' : doc.status === 'degraded' ? 'degraded' : 'disabled'
      return {
        ...base,
        group: 'Fulfillment',
        providerKey: String(doc.providerKey || 'pod'),
        label: String(doc.label || 'Print On Demand'),
        state,
        health: state === 'active' ? 'healthy' : 'warning',
        scopes: ['commerce.orders', 'fulfillment.sync'],
        hasVaultReference: Boolean(doc.encryptedApiKey),
      }
    }
    case 'ai-connections': {
      const state = ['active', 'degraded', 'disconnected'].includes(String(doc.status))
        ? String(doc.status)
        : 'disabled'
      return {
        ...base,
        group: 'AI',
        providerKey: String(doc.providerKey || 'ai'),
        label: String(doc.label || 'AI Model Gateway'),
        state,
        health: state === 'active' ? 'healthy' : state === 'disconnected' ? 'critical' : 'warning',
        scopes: Array.isArray(doc.capabilities) ? doc.capabilities.map(String) : [],
        hasVaultReference: Boolean(doc.credential),
      }
    }
    case 'api-clients': {
      const revoked = Boolean(doc.revokedAt)
      const expired = doc.expiresAt ? new Date(String(doc.expiresAt)) <= new Date() : false
      const state = revoked ? 'revoked' : expired ? 'expired' : 'active'
      return {
        ...base,
        group: 'Security',
        providerKey: 'api-client',
        label: String(doc.name || 'API Client'),
        state,
        health: state === 'active' ? 'healthy' : 'warning',
        scopes: Array.isArray(doc.scopes) ? doc.scopes.map(String) : [],
        hasVaultReference: false,
      }
    }
    case 'webhook-subscriptions': {
      const failureCount = Number(doc.failureCount ?? 0)
      const state =
        doc.status === 'disabled' ? 'disabled' : failureCount >= 5 ? 'degraded' : 'active'
      return {
        ...base,
        group: 'Webhooks',
        providerKey: 'webhook',
        label: 'Webhook subscription',
        state,
        health: state === 'active' ? 'healthy' : state === 'degraded' ? 'warning' : 'critical',
        scopes: Array.isArray(doc.events) ? doc.events.map(String) : [],
        hasVaultReference: Boolean(doc.secretRef),
      }
    }
    default:
      return {
        ...base,
        group: 'Security',
        providerKey: String(doc.providerKey || 'unknown'),
        label: String(doc.label || doc.id || 'Connection'),
        state: String(doc.status || 'unknown'),
        health: 'unknown',
        scopes: [],
        hasVaultReference: false,
      }
  }
}

export type ExtensionCenterItem =
  | ExtensionCenterExtensionItem
  | ExtensionCenterModuleItem
  | ExtensionCenterConnectorItem
  | ExtensionCenterThemeItem
