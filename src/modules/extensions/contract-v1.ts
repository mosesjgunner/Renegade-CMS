import { satisfies, valid, validRange } from 'semver'

import type { CapabilityKey, ExtensionFamily, ExtensionManifest } from './contracts'
import { CAPABILITY_KEYS, EXTENSION_CONTRACT_VERSION } from './contracts'
import type { ExtensionLifecycleState } from './lifecycle'
import { validateExtensionManifest } from './registry'

/**
 * EXTENSION-PRO A01 — the frozen public contract, v1.
 *
 * This module freezes the wire-facing contract that independent packages
 * (Agent B's consumers, A03's authoring kit, A04's process boundary) build
 * against. The authority for manifest shape and lifecycle validation stays
 * where the workbook puts it: `ExtensionManifest` / `defineExtension`
 * (contracts.ts, sdk.ts) and `validateExtensionManifest` / `validateEnable`
 * (registry.ts). Everything here is additive: descriptor structure, coded
 * errors, the grant catalogue, dependency semantics, budgets, the frozen
 * lifecycle transition table, and the stored-intent vs effective-state
 * derivation whose repair lands in A02.
 *
 * Version axes are deliberately distinct (workbook contract):
 * - product/core version — the CMS release a deployment runs;
 * - SDK compatibility — the authoring SDK range a descriptor was built for;
 * - protocol major — the IPC envelope major in this file;
 * - plugin release — the descriptor's own SemVer;
 * - data revision — the descriptor's config/data schema revision.
 */

export const EXTENSION_PROTOCOL_MAJOR_V1 = 1
export const DESCRIPTOR_KIND_V1 = 'renegade.extension-descriptor'
export const DESCRIPTOR_SET_KIND_V1 = 'renegade.extension-descriptor-set'
/** Version of the published @renegade/extension-sdk package (packages/extension-sdk/package.json). */
export const HOST_SDK_VERSION_V1 = '0.1.0'

export const PROTOCOL_BUDGETS_V1 = {
  /** Workbook protocol budget: a private interactive read answers within 1s. */
  interactiveReadMs: 1000,
  /** Workbook protocol budget: a durable command is acknowledged within 2s. */
  durableCommandAckMs: 2000,
  maxDescriptorBytes: 65_536,
  maxMessageBytes: 262_144,
  maxViewDepth: 8,
  maxContributions: 128,
  maxCommands: 128,
  /** A08-fix amendment: caps for the additive descriptor declarations below. */
  maxWorkflowBindings: 32,
  maxAgentTools: 32,
  /** A07-fix amendment: cap for the additive record-definition declarations. */
  maxRecordDefinitions: 32,
  maxIdLength: 128,
  maxLabelLength: 200,
} as const

/* ------------------------------------------------------------------ */
/* Error codes                                                         */
/* ------------------------------------------------------------------ */

export type ProtocolStatusV1 =
  | 'accepted'
  | 'forbidden'
  | 'invalid'
  | 'conflict'
  | 'unavailable'
  | 'retry_later'

export const EXTENSION_ERROR_CODES_V1 = {
  'descriptor.malformed': {
    status: 'invalid',
    retryable: false,
    description:
      'The descriptor or message is structurally invalid: missing fields, wrong types, invalid SemVer or ranges, or a digest that is not a sha256 digest.',
  },
  'descriptor.oversized': {
    status: 'invalid',
    retryable: false,
    description:
      'The descriptor, message, view tree or collection exceeds a frozen size/depth/count limit in PROTOCOL_BUDGETS_V1.',
  },
  'descriptor.unsupported_protocol_major': {
    status: 'invalid',
    retryable: false,
    description: 'The protocol major is not 1. There is no negotiation across majors in v1.',
  },
  'descriptor.unsupported_contract_version': {
    status: 'invalid',
    retryable: false,
    description: 'The manifest contract version is not EXTENSION_CONTRACT_VERSION (1).',
  },
  'descriptor.unsupported_sdk_range': {
    status: 'invalid',
    retryable: false,
    description: 'The declared SDK compatibility range does not include the host SDK version.',
  },
  'descriptor.invalid_id': {
    status: 'invalid',
    retryable: false,
    description:
      'A plugin key, contribution ID, command ID or grant key violates the frozen ID grammar (lowercase dot-separated segments).',
  },
  'descriptor.invalid_manifest': {
    status: 'invalid',
    retryable: false,
    description:
      'The embedded manifest fails validateExtensionManifest, the existing SDK authority.',
  },
  'descriptor.unknown_capability': {
    status: 'invalid',
    retryable: false,
    description:
      'provides/requires names a capability key outside the frozen CAPABILITY_KEYS catalogue.',
  },
  'descriptor.unauthorized_grant': {
    status: 'forbidden',
    retryable: false,
    description:
      'The manifest requests a host permission that is neither in GRANT_CATALOGUE_V1 nor declared as one of the descriptor\u2019s own command grants.',
  },
  'descriptor.undeclared_grant': {
    status: 'invalid',
    retryable: false,
    description:
      'A contribution requires a grant that the descriptor declares nowhere (no command grants it, the manifest does not request it, the catalogue does not define it).',
  },
  'descriptor.undeclared_command': {
    status: 'invalid',
    retryable: false,
    description:
      'A view action, form submit action or invoke names a command the descriptor does not declare. Unknown privileged commands are rejected, never dispatched.',
  },
  'descriptor.conflicting': {
    status: 'conflict',
    retryable: false,
    description:
      'The descriptor disagrees with itself (versions block vs manifest), with a co-submitted descriptor for the same plugin key, with a declared conflict, or re-declares a contribution ID.',
  },
  'descriptor.duplicate_key': {
    status: 'conflict',
    retryable: false,
    description: 'The same descriptor (identical canonical form) was submitted twice in one set.',
  },
  'descriptor.cyclic_dependency': {
    status: 'invalid',
    retryable: false,
    description: 'The dependency graph of a descriptor set contains a cycle.',
  },
  'descriptor.missing_dependency': {
    status: 'invalid',
    retryable: false,
    description: 'A declared dependency is absent from the descriptor set.',
  },
  'descriptor.incompatible_core': {
    status: 'invalid',
    retryable: false,
    description: 'The manifest compatibleCore range does not include the host core version.',
  },
  'descriptor.incompatible_schema': {
    status: 'invalid',
    retryable: false,
    description: 'The manifest compatibleSchema range does not include the host schema version.',
  },
  'protocol.forbidden': {
    status: 'forbidden',
    retryable: false,
    description:
      'The host resolved the actor server-side and the actor does not hold every grant the command requires. Existence across tenants is hidden.',
  },
  'protocol.invalid': {
    status: 'invalid',
    retryable: false,
    description: 'The protocol message is malformed or names an undeclared plugin/action.',
  },
  'protocol.conflict': {
    status: 'conflict',
    retryable: false,
    description:
      'Same idempotency key with a changed intent, or an expected-revision mismatch on an existing object.',
  },
  'protocol.unavailable': {
    status: 'unavailable',
    retryable: true,
    description: 'The plugin is disabled, missing or its circuit breaker is open.',
  },
  'protocol.retry_later': {
    status: 'retry_later',
    retryable: true,
    description: 'The host or plugin is busy; retry after the supplied guidance.',
  },
  'contribution.missing': {
    status: 'unavailable',
    retryable: false,
    description:
      'A surface references a contribution the plugin does not declare (or the plugin is absent). The host renders the frozen fallback representation and keeps the stable ID.',
  },
  'contribution.props_unmigratable': {
    status: 'invalid',
    retryable: false,
    description:
      'Stored props exist at a version with no declared migration chain to the contribution\u2019s current propsVersion. The host renders the fallback instead of guessing.',
  },
} as const satisfies Record<
  string,
  { status: ProtocolStatusV1; retryable: boolean; description: string }
>
export type ExtensionErrorCodeV1 = keyof typeof EXTENSION_ERROR_CODES_V1
export type ContractIssueV1 = { code: ExtensionErrorCodeV1; path: string; message: string }
export type ValidationResultV1 = { ok: boolean; issues: readonly ContractIssueV1[] }

const issue = (code: ExtensionErrorCodeV1, path: string, message: string): ContractIssueV1 => ({
  code,
  path,
  message,
})
const result = (issues: readonly ContractIssueV1[]): ValidationResultV1 => ({
  ok: issues.length === 0,
  issues,
})

/* ------------------------------------------------------------------ */
/* Grant catalogue                                                     */
/* ------------------------------------------------------------------ */

export type GrantCatalogueEntryV1 = {
  key: string
  scope: 'operator' | 'site' | 'deployment'
  sensitivity: 'member' | 'staff' | 'restricted'
  /** `in-tree`: requested by manifests that ship in this repository today.
   *  `contract-v1`: defined by this freeze for the passes that consume it. */
  source: 'in-tree' | 'contract-v1'
  description: string
}

/**
 * The frozen host grant catalogue. A manifest's `permissions` are REQUESTS;
 * grants are a separate, operator-side act (workbook contract: keep grants
 * separate from requests). A request is well-formed only when its key is in
 * this catalogue or is one of the descriptor's own declared command grants
 * (plugin-local grants, scoped to that plugin's commands by construction —
 * e.g. the workbook sample's `booking.reserve`).
 */
export const GRANT_CATALOGUE_V1: readonly GrantCatalogueEntryV1[] = [
  {
    key: 'connections.manage',
    scope: 'operator',
    sensitivity: 'restricted',
    source: 'in-tree',
    description:
      'Manage provider connections (create, rotate, revoke) in the integrations operator plane. Requested by the in-tree reference adapters.',
  },
  {
    key: 'content.read',
    scope: 'site',
    sensitivity: 'member',
    source: 'in-tree',
    description:
      'Read site content through machine API tools (PUBLIC_MANIFESTS in extensions/api.ts).',
  },
  {
    key: 'forms.submission.read',
    scope: 'site',
    sensitivity: 'staff',
    source: 'in-tree',
    description:
      'Read form submissions through machine API tools (PUBLIC_MANIFESTS in extensions/api.ts).',
  },
  {
    key: 'extensions.review',
    scope: 'operator',
    sensitivity: 'restricted',
    source: 'contract-v1',
    description:
      'Approve or deny extension permission reviews (the recorded review A02 makes authoritative).',
  },
  {
    key: 'extensions.lifecycle',
    scope: 'operator',
    sensitivity: 'restricted',
    source: 'contract-v1',
    description:
      'Install, enable, disable, upgrade and uninstall extensions through the operator plane.',
  },
  {
    key: 'data.export',
    scope: 'operator',
    sensitivity: 'staff',
    source: 'contract-v1',
    description:
      'Export extension-owned data; required before an export-policy uninstall completes.',
  },
  {
    key: 'data.delete',
    scope: 'operator',
    sensitivity: 'restricted',
    source: 'contract-v1',
    description: 'Delete extension-owned data; required for a delete-confirmed uninstall.',
  },
  {
    key: 'vault.reference',
    scope: 'operator',
    sensitivity: 'restricted',
    source: 'contract-v1',
    description:
      'Hold vault references for connector secrets (the ConnectionRecord.encryptedSecretRef pattern). Never secret material itself.',
  },
  {
    key: 'network.egress',
    scope: 'deployment',
    sensitivity: 'staff',
    source: 'contract-v1',
    description:
      'Call external provider endpoints from a package worker. Only meaningful when the manifest budget declares externalProvider.',
  },
]
const catalogueKeys = new Set(GRANT_CATALOGUE_V1.map((entry) => entry.key))
export const isCatalogueGrantV1 = (key: string): boolean => catalogueKeys.has(key)

/* ------------------------------------------------------------------ */
/* IDs                                                                 */
/* ------------------------------------------------------------------ */

const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const isPluginKeyV1 = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= PROTOCOL_BUDGETS_V1.maxIdLength &&
  value.split('.').length >= 2 &&
  value.split('.').every((segment) => SEGMENT.test(segment))
/** Plugin-local dot name: command IDs and plugin-local grant keys (`booking.reserve`). */
export const isLocalNameV1 = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= PROTOCOL_BUDGETS_V1.maxIdLength &&
  value.split('.').every((segment) => SEGMENT.test(segment))
export const isContributionIdV1 = (plugin: string, value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith(`${plugin}.`) &&
  isLocalNameV1(value.slice(plugin.length + 1))

/* ------------------------------------------------------------------ */
/* Descriptor types                                                    */
/* ------------------------------------------------------------------ */

export type ExtensionCommandV1 = {
  id: string
  kind: 'read' | 'command'
  /** Grants an actor must hold for this command: catalogue keys or plugin-local names. */
  grants: readonly string[]
  idempotency: 'required' | 'supported' | 'none'
  /** A privileged command mutates durable state or exercises a restricted grant. */
  privileged?: boolean
}

export const UI_PRIMITIVES_V1 = [
  'heading',
  'table',
  'progress',
  'form',
  'price',
  'action',
  'link',
  'error',
] as const
export type UiPrimitiveV1 = (typeof UI_PRIMITIVES_V1)[number]
/** Required props per primitive; renderers are built into the host (workbook: describe). */
export const UI_PRIMITIVE_REQUIRED_PROPS_V1: Record<UiPrimitiveV1, readonly string[]> = {
  heading: ['text'],
  table: ['columns', 'rows'],
  progress: ['value', 'max'],
  form: ['fields'],
  price: ['amount', 'currency'],
  action: ['action', 'label'],
  link: ['href', 'label'],
  error: ['code', 'message'],
}
export type ViewNodeV1 = {
  primitive: UiPrimitiveV1
  props: Record<string, unknown>
  children?: readonly ViewNodeV1[]
}
export type ContributionSurfaceV1 = 'admin' | 'account' | 'public'
export type ExtensionContributionV1 = {
  /** Stable plugin-qualified ID: `<plugin>.<name>`. Never reused for a different view. */
  id: string
  surface: ContributionSurfaceV1
  label: string
  requiredGrants: readonly string[]
  propsVersion: number
  view: ViewNodeV1
}
/**
 * Prop migrations are declarative data, never code: a descriptor cannot ship
 * functions across the process boundary. Steps apply in order; unknown props
 * pass through untouched (A07 proves preservation against real content).
 */
export type PropMigrationStepV1 =
  | { op: 'rename'; from: string; to: string }
  | { op: 'default'; key: string; value: unknown }
  | { op: 'drop'; key: string }
export type PropMigrationV1 = {
  viewId: string
  /** Each entry advances exactly one props version: to === from + 1. */
  from: number
  to: number
  steps: readonly PropMigrationStepV1[]
}

/**
 * A08-fix amendment (B06-rerun, B04 mounting gaps): workflow bindings
 * and agent tools become *descriptor declarations*. In A08/A04 as
 * shipped, a binding could only be code-registered in the host and a
 * package's agent tools lived only as entry exports, so no package
 * could ever surface either. The declarations below are additive
 * optional descriptor fields in exactly the host's own shapes
 * (workflows.ts `WorkflowBinding` minus the plugin key, which the
 * descriptor itself supplies; contracts.ts `ToolManifest` plus the
 * descriptor command that implements the tool in the worker). They
 * are reviewed data — digest-bound with the rest of the descriptor —
 * never wire input: operators persist subscriptions and approvals,
 * never binding or tool definitions.
 */
export type WorkflowTriggerDeclarationV1 =
  | { kind: 'event'; event: string }
  | { kind: 'schedule'; cron: string }
  | { kind: 'manual' }

export type WorkflowActionDeclarationV1 =
  | { kind: 'tool'; tool: string }
  | { kind: 'command'; command: string }
  | { kind: 'notification' }

export type WorkflowInputFieldDeclarationV1 = {
  name: string
  type: 'text' | 'number' | 'boolean' | 'json'
  required?: boolean
  /** Text fields only; defaults to 2,000 characters (the A08 rule). */
  maxLength?: number
}

export type WorkflowBindingDeclarationV1 = {
  /** Stable plugin-qualified ID: `<plugin>.<name>`; must carry this descriptor's plugin prefix. */
  id: string
  label: string
  trigger: WorkflowTriggerDeclarationV1
  action: WorkflowActionDeclarationV1
  /** Grants the action requires. Requests, not grants: coverage is intersected at dispatch. */
  grants: readonly string[]
  /** Declared sensitive regardless of grants/tool metadata: runs need a recorded approval. */
  sensitive?: boolean
  inputFields: readonly WorkflowInputFieldDeclarationV1[]
  quotaPerMinute: number
  timeoutMs: number
  retry: { maxAttempts: number; backoffMs: number }
  /** Emit a local notification when a run completes (always true for notification actions). */
  notifyOnComplete: boolean
}

export type ExtensionToolDeclarationV1 = {
  /** ToolManifest (contracts.ts) fields, frozen shape. */
  name: string
  version: number
  input: Readonly<Record<string, string>>
  output: Readonly<Record<string, string>>
  permission: string
  dataSensitivity: 'public' | 'member' | 'staff' | 'restricted'
  rateLimit: string
  idempotency: 'required' | 'supported' | 'none'
  approval: 'never' | 'always'
  timeoutMs: number
  audit: 'required'
  rollback: 'none' | 'compensating-action'
  capability?: CapabilityKey
  /**
   * The descriptor command that implements this tool in the worker.
   * Agent-runtime dispatch goes through the A04 gateway under this
   * command, so the gateway's host gate, approval intersection,
   * journal and commit fence all apply to tool calls too. The tool's
   * `permission` must be one of the command's declared grants.
   */
  command: string
}

export type ExtensionDescriptorV1 = {
  kind: typeof DESCRIPTOR_KIND_V1
  protocol: typeof EXTENSION_PROTOCOL_MAJOR_V1
  plugin: string
  versions: {
    release: string
    contract: number
    sdkRange: string
    coreRange: string
    schemaRange: string
    dataRevision: number
  }
  family: ExtensionFamily
  /**
   * Publisher identity bound at operator staging; the digest is the
   * immutable artifact digest. `signature` is an additive optional field
   * (A01-fix amendment for B00 gap-01): publisher signature material over
   * the artifact, keyed by `keyId`, so a signed descriptor is expressible
   * in v1. It is carried, not verified, by the v1 validators — the trust
   * model is unchanged (digest-bound at staging); signature verification
   * remains a staging-time act with maintained libraries.
   */
  publisher: { keyId: string; digest: string; signature?: string }
  manifest: ExtensionManifest
  commands: readonly ExtensionCommandV1[]
  contributions: readonly ExtensionContributionV1[]
  propMigrations: readonly PropMigrationV1[]
  /** A08-fix amendment: declared workflow bindings (see WorkflowBindingDeclarationV1). */
  workflows?: readonly WorkflowBindingDeclarationV1[]
  /** A08-fix amendment: declared agent tools (see ExtensionToolDeclarationV1). */
  tools?: readonly ExtensionToolDeclarationV1[]
  /** A07-fix amendment: declared record definitions (see RecordDefinitionDeclarationV1). */
  records?: readonly RecordDefinitionDeclarationV1[]
}

/**
 * A07-fix amendment (B05-fix-3, RG record survival): record definitions
 * become *descriptor declarations*. In A07 as shipped, definitions
 * were code-registered host-side only — the descriptor had no
 * record-definition section — and the A04 wire protocol had no
 * records channel, so a package worker had no path to the host's
 * scoped plugin storage and any record it kept lived in worker
 * memory, dying with the process. The declaration below is the A07
 * `CustomRecordDefinition` shape (surfaces.ts) restated as reviewed,
 * digest-bound descriptor data: the host registers declared
 * definitions into the same generic collections A07 built, scoped to
 * the declaring plugin, and the worker reaches them only through the
 * records channel (see the records frame family below). A definition
 * a descriptor does not declare is unreachable by that plugin, full
 * stop.
 */
export type RecordFieldDeclarationV1 = {
  name: string
  type: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'json'
  required?: boolean
  /** Select fields only; a select field must declare its options. */
  options?: readonly string[]
}

export type RecordDefinitionDeclarationV1 = {
  /** Plugin-local definition name (the A07 record-name grammar: dot-separated segments). */
  name: string
  /** Definition version. A name may be declared at several versions; writes pin one. */
  version: number
  fields: readonly RecordFieldDeclarationV1[]
  /**
   * Grants a write (put / remove) through the records channel
   * requires. Requests, not grants: coverage is intersected at
   * dispatch with the record's granted permissions (for catalogue
   * grants) and the calling actor's grants, exactly as workflow
   * binding grants are.
   */
  grants: readonly string[]
  /**
   * Grants a read (get / list) requires, under the same intersection.
   * When omitted, reads require the write `grants`.
   */
  readGrants?: readonly string[]
}

/* ------------------------------------------------------------------ */
/* Lifecycle model                                                     */
/* ------------------------------------------------------------------ */

export const LIFECYCLE_STATES_V1: readonly ExtensionLifecycleState[] = [
  'discovered',
  'compatible',
  'incompatible',
  'installed',
  'disabled',
  'enabled',
  'degraded',
  'update-available',
  'failed',
]
export type LifecycleTransitionV1 = {
  from: ExtensionLifecycleState | 'none' | 'removed'
  to: ExtensionLifecycleState | 'none' | 'removed'
  via: string
}
/** Frozen from the ExtensionLifecycleService methods on this HEAD. */
export const LIFECYCLE_TRANSITIONS_V1: readonly LifecycleTransitionV1[] = [
  { from: 'none', to: 'compatible', via: 'discover: manifest valid and compatible' },
  { from: 'none', to: 'incompatible', via: 'discover: manifest or compatibility diagnostics' },
  { from: 'compatible', to: 'installed', via: 'install: trusted, no activation issues' },
  { from: 'compatible', to: 'incompatible', via: 'install: untrusted or activation issues' },
  { from: 'installed', to: 'enabled', via: 'enable' },
  { from: 'disabled', to: 'enabled', via: 'enable' },
  { from: 'degraded', to: 'enabled', via: 'enable' },
  { from: 'update-available', to: 'enabled', via: 'enable' },
  { from: 'compatible', to: 'failed', via: 'enable before install' },
  { from: 'installed', to: 'disabled', via: 'enable: activation issues fail closed' },
  { from: 'enabled', to: 'failed', via: 'enable: migrate/onEnable hook threw' },
  { from: 'enabled', to: 'disabled', via: 'disable' },
  { from: 'degraded', to: 'disabled', via: 'disable' },
  { from: 'enabled', to: 'degraded', via: 'disable: onDisable hook threw' },
  { from: 'enabled', to: 'enabled', via: 'checkHealth: healthy' },
  { from: 'enabled', to: 'degraded', via: 'checkHealth: degraded or failed' },
  { from: 'degraded', to: 'enabled', via: 'checkHealth: healthy' },
  { from: 'degraded', to: 'degraded', via: 'checkHealth: degraded or failed' },
  { from: 'installed', to: 'update-available', via: 'markUpdateAvailable' },
  { from: 'enabled', to: 'update-available', via: 'markUpdateAvailable' },
  { from: 'disabled', to: 'update-available', via: 'markUpdateAvailable' },
  {
    from: 'update-available',
    to: 'enabled',
    via: 'upgrade: candidate validated, migrations applied',
  },
  { from: 'installed', to: 'installed', via: 'upgrade: version swap preserves state' },
  { from: 'enabled', to: 'enabled', via: 'upgrade: version swap preserves state' },
  { from: 'enabled', to: 'removed', via: 'uninstall: disables first, then removes per policy' },
  { from: 'installed', to: 'removed', via: 'uninstall' },
  { from: 'disabled', to: 'removed', via: 'uninstall' },
]

/**
 * The frozen derivation from stored intent to effective state. A00 §8.5
 * proved the current hydrate path does NOT re-derive: a record persisted
 * as `enabled` survives a compatibility change. This pure function is the
 * contract A02 wires into hydration, reconnect, worker pickup and dispatch:
 * effective state is always derived from (stored intent, current manifest
 * validity, current compatibility, current grant satisfaction, last health
 * observation) — never read back raw.
 */
export function deriveEffectiveStateV1(input: {
  storedState: ExtensionLifecycleState
  manifestValid: boolean
  compatible: boolean
  permissionsSatisfied: boolean
  health: 'healthy' | 'degraded' | 'failed' | null
}): { state: ExtensionLifecycleState; diagnostics: readonly string[] } {
  if (!input.manifestValid)
    return {
      state: 'failed',
      diagnostics: ['effective state: stored manifest no longer validates'],
    }
  if (!input.compatible)
    return {
      state: 'incompatible',
      diagnostics: ['effective state: compatibility revalidation failed for the current host'],
    }
  if (
    (input.storedState === 'enabled' || input.storedState === 'degraded') &&
    !input.permissionsSatisfied
  )
    return {
      state: 'disabled',
      diagnostics: ['effective state: requested permissions are no longer granted and reviewed'],
    }
  if (input.storedState === 'enabled' && input.health && input.health !== 'healthy')
    return { state: 'degraded', diagnostics: [`effective state: last health was ${input.health}`] }
  if (input.storedState === 'degraded' && input.health === 'healthy')
    return { state: 'enabled', diagnostics: [] }
  return { state: input.storedState, diagnostics: [] }
}

/* ------------------------------------------------------------------ */
/* Canonical form                                                      */
/* ------------------------------------------------------------------ */

/** Deterministic JSON: object keys sorted recursively, array order preserved. */
export function canonicalJsonV1(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJsonV1(entry)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJsonV1(entry)}`).join(',')}}`
}

/* ------------------------------------------------------------------ */
/* Descriptor validation                                               */
/* ------------------------------------------------------------------ */

/**
 * A01-fix (B00 gap-03): the canonical validator result shape for contract
 * v1 is {@link ValidationResultV1} — `{ ok, issues }` with coded issues.
 * `validateExtensionManifest` predates the contract and returns a bare
 * string array; that legacy shape is frozen for its existing consumers
 * and is NOT changed. This adapter is its canonical v1 form: the same
 * authority, the same issue strings, wrapped as coded issues
 * (`descriptor.invalid_manifest` — the code the descriptor validator
 * already maps them to). The invoke gate keeps its gate shape
 * `{ status, ok, issues }`: `status` is the verdict, `ok` is
 * `status === 'accepted'`, and `issues` are the same coded issues.
 */
export function validateExtensionManifestV1(manifest: ExtensionManifest): ValidationResultV1 {
  return result(
    validateExtensionManifest(manifest).map((message) =>
      issue('descriptor.invalid_manifest', '$', message),
    ),
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A08-fix-2 (B07 F-09): a plugin answers a denial inside its result
 * payload — the result object carries a protocol `status` of
 * `forbidden`, `invalid` or `conflict` (usually with its own `code`).
 * That is a denial of the operation, not a committed result: the
 * envelope's `accepted` only means the invoke executed. Every host
 * layer that journals outcomes (the gateway operation journal, the
 * workflow run record) reads the result through this helper so a
 * denial is never recorded as a committed success. Transient
 * statuses (`unavailable`, `retry_later`) are not denials — they say
 * nothing about whether the operation was refused — and a result
 * with no protocol `status` is an ordinary payload.
 */
export type ProtocolDenialV1 = {
  status: 'forbidden' | 'invalid' | 'conflict'
  code: string
}

const PROTOCOL_DENIAL_DEFAULT_CODES: Record<ProtocolDenialV1['status'], string> = {
  forbidden: 'protocol.forbidden',
  invalid: 'protocol.invalid',
  conflict: 'protocol.conflict',
}

export function protocolDenialFromResultV1(result: unknown): ProtocolDenialV1 | null {
  if (!isRecord(result)) return null
  const status = result.status
  if (status !== 'forbidden' && status !== 'invalid' && status !== 'conflict') return null
  const code =
    typeof result.code === 'string' && result.code.length > 0
      ? result.code
      : PROTOCOL_DENIAL_DEFAULT_CODES[status]
  return { status, code }
}

/**
 * A01-fix (mismatch-01): the released schemas set `additionalProperties:
 * false` on the descriptor, hello, describe, invoke and event envelopes,
 * but the validators ignored unknown fields, so the two layers of the
 * same contract disagreed. The schema layer is authoritative (the
 * compatibility policy already said additive change there needs a
 * contract revision); the validators now reject unknown fields at every
 * level the schemas close. Response envelopes stay open by design.
 */
function rejectUnknownFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issues: ContractIssueV1[],
): void {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(record))
    if (!allowedSet.has(key))
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.${key}`,
          `unknown field ${JSON.stringify(key)}; the v1 envelope is closed (additionalProperties: false)`,
        ),
      )
}
const FAMILIES: readonly string[] = ['module', 'theme', 'provider', 'trusted-plugin']
const SURFACES: readonly string[] = ['admin', 'account', 'public']
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

function validateViewNode(
  node: unknown,
  path: string,
  depth: number,
  declaredCommands: ReadonlySet<string> | null,
  issues: ContractIssueV1[],
): void {
  if (depth > PROTOCOL_BUDGETS_V1.maxViewDepth) {
    issues.push(
      issue(
        'descriptor.oversized',
        path,
        `view tree exceeds depth ${PROTOCOL_BUDGETS_V1.maxViewDepth}`,
      ),
    )
    return
  }
  if (!isRecord(node) || typeof node.primitive !== 'string' || !isRecord(node.props)) {
    issues.push(
      issue('descriptor.malformed', path, 'a view node needs a primitive and a props object'),
    )
    return
  }
  rejectUnknownFields(node, ['primitive', 'props', 'children'], path, issues)
  if (!(UI_PRIMITIVES_V1 as readonly string[]).includes(node.primitive)) {
    issues.push(
      issue(
        'descriptor.malformed',
        path,
        `unknown UI primitive ${JSON.stringify(node.primitive)}; allowed: ${UI_PRIMITIVES_V1.join(', ')}`,
      ),
    )
    return
  }
  const primitive = node.primitive as UiPrimitiveV1
  for (const prop of UI_PRIMITIVE_REQUIRED_PROPS_V1[primitive]) {
    if (!(prop in node.props))
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.props`,
          `${primitive} view requires prop ${JSON.stringify(prop)}`,
        ),
      )
  }
  if (declaredCommands) {
    const referenced =
      primitive === 'action'
        ? node.props.action
        : primitive === 'form'
          ? node.props.submitAction
          : undefined
    if (typeof referenced === 'string' && !declaredCommands.has(referenced))
      issues.push(
        issue(
          'descriptor.undeclared_command',
          `${path}.props`,
          `view references undeclared command ${JSON.stringify(referenced)}`,
        ),
      )
  }
  if (node.children !== undefined) {
    if (!Array.isArray(node.children))
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.children`,
          'children must be an array of view nodes',
        ),
      )
    else
      node.children.forEach((child, index) =>
        validateViewNode(child, `${path}.children[${index}]`, depth + 1, declaredCommands, issues),
      )
  }
}

function validateContribution(
  contribution: unknown,
  path: string,
  plugin: string,
  declaredCommands: ReadonlySet<string> | null,
  declaredGrants: ReadonlySet<string> | null,
  issues: ContractIssueV1[],
): void {
  if (!isRecord(contribution)) {
    issues.push(issue('descriptor.malformed', path, 'a contribution must be an object'))
    return
  }
  rejectUnknownFields(
    contribution,
    ['id', 'surface', 'label', 'requiredGrants', 'propsVersion', 'view'],
    path,
    issues,
  )
  if (!isContributionIdV1(plugin, contribution.id))
    issues.push(
      issue(
        'descriptor.invalid_id',
        `${path}.id`,
        `contribution ID must be plugin-qualified: ${plugin}.<name>`,
      ),
    )
  if (typeof contribution.surface !== 'string' || !SURFACES.includes(contribution.surface))
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.surface`,
        `surface must be one of ${SURFACES.join(', ')}`,
      ),
    )
  if (
    typeof contribution.label !== 'string' ||
    contribution.label.length === 0 ||
    contribution.label.length > PROTOCOL_BUDGETS_V1.maxLabelLength
  )
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.label`,
        'label must be a non-empty string within the label limit',
      ),
    )
  if (!Number.isInteger(contribution.propsVersion) || (contribution.propsVersion as number) < 1)
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.propsVersion`,
        'propsVersion must be a positive integer',
      ),
    )
  if (!Array.isArray(contribution.requiredGrants))
    issues.push(
      issue('descriptor.malformed', `${path}.requiredGrants`, 'requiredGrants must be an array'),
    )
  else if (declaredGrants)
    for (const grant of contribution.requiredGrants)
      if (typeof grant !== 'string' || !declaredGrants.has(grant))
        issues.push(
          issue(
            'descriptor.undeclared_grant',
            `${path}.requiredGrants`,
            `contribution requires undeclared grant ${JSON.stringify(grant)}`,
          ),
        )
  validateViewNode(contribution.view, `${path}.view`, 1, declaredCommands, issues)
}

/* A08-fix: grammar mirrors workflows.ts (the binding authority). The
 * descriptor validator cannot import workflows.ts (it imports this
 * module), so the two small patterns are restated here; materialization
 * re-validates every declaration with the real validateWorkflowBinding
 * before anything registers, so a divergence fails closed there. */
const BINDING_SEGMENT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const NAMESPACED_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/
const WORKFLOW_FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/
const RATE_LIMIT_PATTERN = /^\d+\/min$/

function validateWorkflowDeclaration(
  binding: unknown,
  path: string,
  plugin: string,
  declaredCommands: ReadonlySet<string>,
  declaredGrants: ReadonlySet<string>,
  issues: ContractIssueV1[],
): void {
  if (!isRecord(binding)) {
    issues.push(issue('descriptor.malformed', path, 'a workflow binding must be an object'))
    return
  }
  rejectUnknownFields(
    binding,
    [
      'id',
      'label',
      'trigger',
      'action',
      'grants',
      'sensitive',
      'inputFields',
      'quotaPerMinute',
      'timeoutMs',
      'retry',
      'notifyOnComplete',
    ],
    path,
    issues,
  )
  if (typeof binding.id !== 'string' || !binding.id.startsWith(`${plugin}.`))
    issues.push(
      issue(
        'descriptor.invalid_id',
        `${path}.id`,
        `workflow binding ID must be plugin-qualified: ${plugin}.<name>`,
      ),
    )
  else {
    const name = binding.id.slice(plugin.length + 1)
    if (!BINDING_SEGMENT_PATTERN.test(name))
      issues.push(
        issue(
          'descriptor.invalid_id',
          `${path}.id`,
          'workflow binding name must be a single lowercase segment (the A08 binding grammar)',
        ),
      )
  }
  if (
    typeof binding.label !== 'string' ||
    binding.label.length === 0 ||
    binding.label.length > PROTOCOL_BUDGETS_V1.maxLabelLength
  )
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.label`,
        'label must be a non-empty string within the label limit',
      ),
    )
  const trigger = isRecord(binding.trigger) ? binding.trigger : null
  if (!trigger)
    issues.push(issue('descriptor.malformed', `${path}.trigger`, 'trigger must be an object'))
  else if (trigger.kind === 'event') {
    rejectUnknownFields(trigger, ['kind', 'event'], `${path}.trigger`, issues)
    if (typeof trigger.event !== 'string' || !NAMESPACED_NAME_PATTERN.test(trigger.event))
      issues.push(
        issue(
          'descriptor.invalid_id',
          `${path}.trigger.event`,
          'trigger event must be a namespaced dot name',
        ),
      )
  } else if (trigger.kind === 'schedule') {
    rejectUnknownFields(trigger, ['kind', 'cron'], `${path}.trigger`, issues)
    if (typeof trigger.cron !== 'string' || trigger.cron.trim().split(/\s+/).length !== 5)
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.trigger.cron`,
          'schedule trigger needs a standard 5-field cron expression (full grammar is enforced when the binding registers)',
        ),
      )
  } else if (trigger.kind === 'manual') {
    rejectUnknownFields(trigger, ['kind'], `${path}.trigger`, issues)
  } else
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.trigger.kind`,
        'trigger kind must be event, schedule or manual',
      ),
    )
  const action = isRecord(binding.action) ? binding.action : null
  if (!action)
    issues.push(issue('descriptor.malformed', `${path}.action`, 'action must be an object'))
  else if (action.kind === 'tool') {
    rejectUnknownFields(action, ['kind', 'tool'], `${path}.action`, issues)
    if (typeof action.tool !== 'string' || !NAMESPACED_NAME_PATTERN.test(action.tool))
      issues.push(
        issue(
          'descriptor.invalid_id',
          `${path}.action.tool`,
          'tool action must name a namespaced tool',
        ),
      )
  } else if (action.kind === 'command') {
    rejectUnknownFields(action, ['kind', 'command'], `${path}.action`, issues)
    if (typeof action.command !== 'string' || !declaredCommands.has(action.command))
      issues.push(
        issue(
          'descriptor.undeclared_command',
          `${path}.action.command`,
          `workflow action references undeclared command ${JSON.stringify(action.command)}`,
        ),
      )
  } else if (action.kind === 'notification') {
    rejectUnknownFields(action, ['kind'], `${path}.action`, issues)
  } else
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.action.kind`,
        'action kind must be tool, command or notification',
      ),
    )
  if (!Array.isArray(binding.grants))
    issues.push(issue('descriptor.malformed', `${path}.grants`, 'grants must be an array'))
  else
    for (const grant of binding.grants)
      if (typeof grant !== 'string' || !declaredGrants.has(grant))
        issues.push(
          issue(
            'descriptor.undeclared_grant',
            `${path}.grants`,
            `workflow binding requires undeclared grant ${JSON.stringify(grant)}`,
          ),
        )
  if (binding.sensitive !== undefined && typeof binding.sensitive !== 'boolean')
    issues.push(issue('descriptor.malformed', `${path}.sensitive`, 'sensitive must be a boolean'))
  if (!Array.isArray(binding.inputFields))
    issues.push(
      issue('descriptor.malformed', `${path}.inputFields`, 'inputFields must be an array'),
    )
  else {
    const fieldNames = new Set<string>()
    binding.inputFields.forEach((field, index) => {
      const fieldPath = `${path}.inputFields[${index}]`
      if (!isRecord(field)) {
        issues.push(issue('descriptor.malformed', fieldPath, 'an input field must be an object'))
        return
      }
      rejectUnknownFields(field, ['name', 'type', 'required', 'maxLength'], fieldPath, issues)
      if (typeof field.name !== 'string' || !WORKFLOW_FIELD_NAME_PATTERN.test(field.name))
        issues.push(
          issue('descriptor.invalid_id', `${fieldPath}.name`, 'input field name is not valid'),
        )
      else if (fieldNames.has(field.name))
        issues.push(
          issue(
            'descriptor.conflicting',
            fieldPath,
            `duplicate input field ${JSON.stringify(field.name)}`,
          ),
        )
      else fieldNames.add(field.name)
      if (!['text', 'number', 'boolean', 'json'].includes(field.type as string))
        issues.push(
          issue(
            'descriptor.malformed',
            `${fieldPath}.type`,
            'input field type must be text, number, boolean or json',
          ),
        )
      if (field.required !== undefined && typeof field.required !== 'boolean')
        issues.push(
          issue('descriptor.malformed', `${fieldPath}.required`, 'required must be a boolean'),
        )
      if (
        field.maxLength !== undefined &&
        (!Number.isInteger(field.maxLength) || (field.maxLength as number) < 1)
      )
        issues.push(
          issue(
            'descriptor.malformed',
            `${fieldPath}.maxLength`,
            'maxLength must be a positive integer',
          ),
        )
    })
  }
  for (const field of ['quotaPerMinute', 'timeoutMs'] as const)
    if (!Number.isInteger(binding[field]) || (binding[field] as number) < 1)
      issues.push(
        issue('descriptor.malformed', `${path}.${field}`, `${field} must be a positive integer`),
      )
  const retry = isRecord(binding.retry) ? binding.retry : null
  if (!retry) issues.push(issue('descriptor.malformed', `${path}.retry`, 'retry must be an object'))
  else {
    rejectUnknownFields(retry, ['maxAttempts', 'backoffMs'], `${path}.retry`, issues)
    if (!Number.isInteger(retry.maxAttempts) || (retry.maxAttempts as number) < 1)
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.retry.maxAttempts`,
          'retry.maxAttempts must be a positive integer',
        ),
      )
    if (!Number.isInteger(retry.backoffMs) || (retry.backoffMs as number) < 0)
      issues.push(
        issue(
          'descriptor.malformed',
          `${path}.retry.backoffMs`,
          'retry.backoffMs must be a non-negative integer',
        ),
      )
  }
  if (typeof binding.notifyOnComplete !== 'boolean')
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.notifyOnComplete`,
        'notifyOnComplete must be a boolean',
      ),
    )
}

function validateToolDeclaration(
  tool: unknown,
  path: string,
  commandsById: ReadonlyMap<string, { grants: readonly string[] }>,
  declaredGrants: ReadonlySet<string>,
  issues: ContractIssueV1[],
): void {
  if (!isRecord(tool)) {
    issues.push(issue('descriptor.malformed', path, 'an agent tool declaration must be an object'))
    return
  }
  rejectUnknownFields(
    tool,
    [
      'name',
      'version',
      'input',
      'output',
      'permission',
      'dataSensitivity',
      'rateLimit',
      'idempotency',
      'approval',
      'timeoutMs',
      'audit',
      'rollback',
      'capability',
      'command',
    ],
    path,
    issues,
  )
  if (typeof tool.name !== 'string' || !NAMESPACED_NAME_PATTERN.test(tool.name))
    issues.push(
      issue(
        'descriptor.invalid_id',
        `${path}.name`,
        'tool name must be a namespaced dot name (at least two segments)',
      ),
    )
  if (!Number.isInteger(tool.version) || (tool.version as number) < 1)
    issues.push(
      issue('descriptor.malformed', `${path}.version`, 'tool version must be a positive integer'),
    )
  for (const field of ['input', 'output'] as const) {
    const map = tool[field]
    if (!isRecord(map))
      issues.push(
        issue('descriptor.malformed', `${path}.${field}`, `${field} must be a type map object`),
      )
    else
      for (const [key, value] of Object.entries(map))
        if (typeof value !== 'string' || value.length === 0)
          issues.push(
            issue(
              'descriptor.malformed',
              `${path}.${field}.${key}`,
              `${field} entries must name a type as a non-empty string`,
            ),
          )
  }
  if (typeof tool.permission !== 'string' || !declaredGrants.has(tool.permission))
    issues.push(
      issue(
        'descriptor.undeclared_grant',
        `${path}.permission`,
        `tool permission ${JSON.stringify(tool.permission)} is not in the grant catalogue and is not a declared command grant`,
      ),
    )
  if (!['public', 'member', 'staff', 'restricted'].includes(tool.dataSensitivity as string))
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.dataSensitivity`,
        'dataSensitivity must be public, member, staff or restricted',
      ),
    )
  if (typeof tool.rateLimit !== 'string' || !RATE_LIMIT_PATTERN.test(tool.rateLimit))
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.rateLimit`,
        'rateLimit must be declared as "<count>/min"',
      ),
    )
  if (!['required', 'supported', 'none'].includes(tool.idempotency as string))
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.idempotency`,
        'idempotency must be required, supported or none',
      ),
    )
  if (!['never', 'always'].includes(tool.approval as string))
    issues.push(
      issue('descriptor.malformed', `${path}.approval`, 'approval must be never or always'),
    )
  if (!Number.isInteger(tool.timeoutMs) || (tool.timeoutMs as number) < 1)
    issues.push(
      issue('descriptor.malformed', `${path}.timeoutMs`, 'timeoutMs must be a positive integer'),
    )
  if (tool.audit !== 'required')
    issues.push(issue('descriptor.malformed', `${path}.audit`, 'audit must be "required"'))
  if (!['none', 'compensating-action'].includes(tool.rollback as string))
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.rollback`,
        'rollback must be none or compensating-action',
      ),
    )
  if (
    tool.capability !== undefined &&
    !(CAPABILITY_KEYS as readonly string[]).includes(tool.capability as string)
  )
    issues.push(
      issue(
        'descriptor.unknown_capability',
        `${path}.capability`,
        `unknown capability key ${JSON.stringify(tool.capability)}`,
      ),
    )
  const command = typeof tool.command === 'string' ? commandsById.get(tool.command) : undefined
  if (typeof tool.command !== 'string' || !command)
    issues.push(
      issue(
        'descriptor.undeclared_command',
        `${path}.command`,
        `tool dispatches through undeclared command ${JSON.stringify(tool.command)}`,
      ),
    )
  else if (typeof tool.permission === 'string' && !command.grants.includes(tool.permission))
    issues.push(
      issue(
        'descriptor.undeclared_grant',
        `${path}.permission`,
        `tool permission ${JSON.stringify(tool.permission)} is not among the grants of its dispatch command ${JSON.stringify(tool.command)}`,
      ),
    )
}

/* A07-fix: grammar mirrors surfaces.ts (the record-definition
 * authority). The descriptor validator cannot import surfaces.ts (it
 * is a host-service module outside the contract graph), so the two
 * small patterns are restated here; materialization re-validates
 * every declaration with the real registerRecordDefinition before
 * anything registers, so a divergence fails closed there. */
const RECORD_NAME_PATTERN_V1 = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*$/
const RECORD_FIELD_NAME_PATTERN_V1 = /^[a-zA-Z][a-zA-Z0-9_-]*$/
const RECORD_FIELD_TYPES_V1: readonly string[] = [
  'text',
  'number',
  'boolean',
  'date',
  'select',
  'json',
]

function validateRecordDefinitionDeclaration(
  declaration: unknown,
  path: string,
  declaredGrants: ReadonlySet<string>,
  issues: ContractIssueV1[],
): void {
  if (!isRecord(declaration)) {
    issues.push(issue('descriptor.malformed', path, 'a record definition must be an object'))
    return
  }
  rejectUnknownFields(
    declaration,
    ['name', 'version', 'fields', 'grants', 'readGrants'],
    path,
    issues,
  )
  if (typeof declaration.name !== 'string' || !RECORD_NAME_PATTERN_V1.test(declaration.name))
    issues.push(
      issue(
        'descriptor.invalid_id',
        `${path}.name`,
        'record definition name must be lowercase dot-separated segments',
      ),
    )
  if (!Number.isInteger(declaration.version) || (declaration.version as number) < 1)
    issues.push(
      issue(
        'descriptor.malformed',
        `${path}.version`,
        'record definition version must be a positive integer',
      ),
    )
  if (!Array.isArray(declaration.fields))
    issues.push(issue('descriptor.malformed', `${path}.fields`, 'fields must be an array'))
  else {
    if (declaration.fields.length > 64)
      issues.push(
        issue(
          'descriptor.oversized',
          `${path}.fields`,
          'record definitions carry at most 64 fields (the A07 registry bound)',
        ),
      )
    const seen = new Set<string>()
    declaration.fields.forEach((field, index) => {
      const fieldPath = `${path}.fields[${index}]`
      if (!isRecord(field)) {
        issues.push(issue('descriptor.malformed', fieldPath, 'a record field must be an object'))
        return
      }
      rejectUnknownFields(field, ['name', 'type', 'required', 'options'], fieldPath, issues)
      if (typeof field.name !== 'string' || !RECORD_FIELD_NAME_PATTERN_V1.test(field.name))
        issues.push(
          issue('descriptor.invalid_id', `${fieldPath}.name`, 'record field name is not valid'),
        )
      else if (seen.has(field.name))
        issues.push(
          issue(
            'descriptor.conflicting',
            fieldPath,
            `duplicate record field ${JSON.stringify(field.name)}`,
          ),
        )
      else seen.add(field.name)
      if (!RECORD_FIELD_TYPES_V1.includes(field.type as string))
        issues.push(
          issue(
            'descriptor.malformed',
            `${fieldPath}.type`,
            `record field type must be one of ${RECORD_FIELD_TYPES_V1.join(', ')}`,
          ),
        )
      if (field.required !== undefined && typeof field.required !== 'boolean')
        issues.push(
          issue('descriptor.malformed', `${fieldPath}.required`, 'required must be a boolean'),
        )
      if (field.options !== undefined) {
        if (
          !Array.isArray(field.options) ||
          field.options.some((option) => typeof option !== 'string' || option.length === 0)
        )
          issues.push(
            issue(
              'descriptor.malformed',
              `${fieldPath}.options`,
              'field options must be non-empty strings',
            ),
          )
      }
      if (field.type === 'select' && (!Array.isArray(field.options) || field.options.length === 0))
        issues.push(
          issue(
            'descriptor.malformed',
            `${fieldPath}.options`,
            'a select field requires options (the A07 registry rule)',
          ),
        )
    })
  }
  for (const grantField of ['grants', 'readGrants'] as const) {
    const grants = declaration[grantField]
    if (grants === undefined) {
      if (grantField === 'grants')
        issues.push(issue('descriptor.malformed', `${path}.grants`, 'grants must be an array'))
      continue
    }
    if (!Array.isArray(grants))
      issues.push(
        issue('descriptor.malformed', `${path}.${grantField}`, `${grantField} must be an array`),
      )
    else
      for (const grant of grants)
        if (typeof grant !== 'string' || !declaredGrants.has(grant))
          issues.push(
            issue(
              'descriptor.undeclared_grant',
              `${path}.${grantField}`,
              `record definition requires undeclared grant ${JSON.stringify(grant)}`,
            ),
          )
  }
}

export function validateExtensionDescriptorV1(
  input: unknown,
  options: { hostSdkVersion?: string } = {},
): ValidationResultV1 {
  const issues: ContractIssueV1[] = []
  if (!isRecord(input))
    return result([issue('descriptor.malformed', '$', 'a descriptor must be a JSON object')])
  rejectUnknownFields(
    input,
    [
      'kind',
      'protocol',
      'plugin',
      'versions',
      'family',
      'publisher',
      'manifest',
      'commands',
      'contributions',
      'propMigrations',
      'workflows',
      'tools',
      'records',
    ],
    '$',
    issues,
  )

  let serialized: string
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return result([issue('descriptor.malformed', '$', 'descriptor is not JSON-serializable')])
  }
  if (new TextEncoder().encode(serialized).length > PROTOCOL_BUDGETS_V1.maxDescriptorBytes)
    issues.push(
      issue(
        'descriptor.oversized',
        '$',
        `descriptor exceeds ${PROTOCOL_BUDGETS_V1.maxDescriptorBytes} bytes`,
      ),
    )

  if (input.kind !== DESCRIPTOR_KIND_V1)
    issues.push(
      issue('descriptor.malformed', '$.kind', `kind must be ${JSON.stringify(DESCRIPTOR_KIND_V1)}`),
    )
  if (typeof input.protocol !== 'number')
    issues.push(
      issue('descriptor.malformed', '$.protocol', 'protocol must be the protocol major number'),
    )
  else if (input.protocol !== EXTENSION_PROTOCOL_MAJOR_V1)
    issues.push(
      issue(
        'descriptor.unsupported_protocol_major',
        '$.protocol',
        `protocol major ${input.protocol} is not supported; v1 hosts speak major 1`,
      ),
    )

  const plugin = typeof input.plugin === 'string' ? input.plugin : ''
  if (!isPluginKeyV1(input.plugin))
    issues.push(
      issue(
        'descriptor.invalid_id',
        '$.plugin',
        'plugin key must be lowercase dot-separated segments, at least two',
      ),
    )

  if (typeof input.family !== 'string' || !FAMILIES.includes(input.family))
    issues.push(
      issue('descriptor.malformed', '$.family', `family must be one of ${FAMILIES.join(', ')}`),
    )

  const publisher = isRecord(input.publisher) ? input.publisher : null
  if (!publisher || typeof publisher.keyId !== 'string' || publisher.keyId.length === 0)
    issues.push(
      issue(
        'descriptor.malformed',
        '$.publisher.keyId',
        'publisher.keyId must be a non-empty string',
      ),
    )
  if (!publisher || typeof publisher.digest !== 'string' || !DIGEST_PATTERN.test(publisher.digest))
    issues.push(
      issue(
        'descriptor.malformed',
        '$.publisher.digest',
        'publisher.digest must be a sha256:<64 hex> artifact digest',
      ),
    )
  if (publisher) {
    rejectUnknownFields(publisher, ['keyId', 'digest', 'signature'], '$.publisher', issues)
    if (
      publisher.signature !== undefined &&
      (typeof publisher.signature !== 'string' ||
        publisher.signature.length === 0 ||
        publisher.signature.length > 512)
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.publisher.signature',
          'publisher.signature, when present, must be non-empty signature material of at most 512 characters',
        ),
      )
  }

  const versions = isRecord(input.versions) ? input.versions : null
  if (!versions)
    issues.push(issue('descriptor.malformed', '$.versions', 'versions block is required'))
  else {
    rejectUnknownFields(
      versions,
      ['release', 'contract', 'sdkRange', 'coreRange', 'schemaRange', 'dataRevision'],
      '$.versions',
      issues,
    )
    if (typeof versions.release !== 'string' || !valid(versions.release))
      issues.push(
        issue('descriptor.malformed', '$.versions.release', 'release must be a valid SemVer'),
      )
    if (typeof versions.contract !== 'number')
      issues.push(issue('descriptor.malformed', '$.versions.contract', 'contract must be a number'))
    else if (versions.contract !== EXTENSION_CONTRACT_VERSION)
      issues.push(
        issue(
          'descriptor.unsupported_contract_version',
          '$.versions.contract',
          `manifest contract version ${versions.contract} is not supported; expected ${EXTENSION_CONTRACT_VERSION}`,
        ),
      )
    if (typeof versions.sdkRange !== 'string' || !validRange(versions.sdkRange))
      issues.push(
        issue(
          'descriptor.malformed',
          '$.versions.sdkRange',
          'sdkRange must be a valid SemVer range',
        ),
      )
    else if (!satisfies(options.hostSdkVersion ?? HOST_SDK_VERSION_V1, versions.sdkRange))
      issues.push(
        issue(
          'descriptor.unsupported_sdk_range',
          '$.versions.sdkRange',
          `sdkRange ${JSON.stringify(versions.sdkRange)} does not include host SDK ${options.hostSdkVersion ?? HOST_SDK_VERSION_V1}`,
        ),
      )
    for (const field of ['coreRange', 'schemaRange'] as const)
      if (typeof versions[field] !== 'string' || !validRange(versions[field] as string))
        issues.push(
          issue(
            'descriptor.malformed',
            `$.versions.${field}`,
            `${field} must be a valid SemVer range`,
          ),
        )
    if (!Number.isInteger(versions.dataRevision) || (versions.dataRevision as number) < 1)
      issues.push(
        issue(
          'descriptor.malformed',
          '$.versions.dataRevision',
          'dataRevision must be a positive integer',
        ),
      )
  }

  /* Commands first: manifest permissions and contributions are checked
   * against the grants and commands the descriptor itself declares. */
  const declaredCommands = new Set<string>()
  const commandGrants = new Set<string>()
  if (!Array.isArray(input.commands))
    issues.push(issue('descriptor.malformed', '$.commands', 'commands must be an array'))
  else {
    if (input.commands.length > PROTOCOL_BUDGETS_V1.maxCommands)
      issues.push(
        issue(
          'descriptor.oversized',
          '$.commands',
          `more than ${PROTOCOL_BUDGETS_V1.maxCommands} commands`,
        ),
      )
    input.commands.forEach((command, index) => {
      const path = `$.commands[${index}]`
      if (!isRecord(command)) {
        issues.push(issue('descriptor.malformed', path, 'a command must be an object'))
        return
      }
      rejectUnknownFields(
        command,
        ['id', 'kind', 'grants', 'idempotency', 'privileged'],
        path,
        issues,
      )
      if (!isLocalNameV1(command.id))
        issues.push(
          issue(
            'descriptor.invalid_id',
            `${path}.id`,
            'command ID must be a plugin-local dot name',
          ),
        )
      else if (declaredCommands.has(command.id as string))
        issues.push(
          issue(
            'descriptor.conflicting',
            `${path}.id`,
            `duplicate command ID ${JSON.stringify(command.id)}`,
          ),
        )
      else declaredCommands.add(command.id as string)
      if (command.kind !== 'read' && command.kind !== 'command')
        issues.push(
          issue('descriptor.malformed', `${path}.kind`, 'command kind must be read or command'),
        )
      if (!['required', 'supported', 'none'].includes(command.idempotency as string))
        issues.push(
          issue(
            'descriptor.malformed',
            `${path}.idempotency`,
            'idempotency must be required, supported or none',
          ),
        )
      if (!Array.isArray(command.grants))
        issues.push(
          issue('descriptor.malformed', `${path}.grants`, 'command grants must be an array'),
        )
      else
        for (const grant of command.grants) {
          if (!isLocalNameV1(grant) && !isPluginKeyV1(grant))
            issues.push(
              issue(
                'descriptor.invalid_id',
                `${path}.grants`,
                `invalid grant key ${JSON.stringify(grant)}`,
              ),
            )
          else commandGrants.add(grant)
        }
    })
  }

  const manifest = isRecord(input.manifest)
    ? (input.manifest as unknown as ExtensionManifest)
    : null
  if (!manifest) issues.push(issue('descriptor.malformed', '$.manifest', 'manifest is required'))
  else {
    for (const manifestIssue of validateExtensionManifest(manifest))
      issues.push(issue('descriptor.invalid_manifest', '$.manifest', manifestIssue))
    if (versions) {
      if (manifest.key !== plugin)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.manifest.key',
            'manifest.key must equal the descriptor plugin key',
          ),
        )
      if (manifest.version !== versions.release)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.versions.release',
            'versions.release must equal manifest.version',
          ),
        )
      if (manifest.compatibleCore !== versions.coreRange)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.versions.coreRange',
            'versions.coreRange must equal manifest.compatibleCore',
          ),
        )
      if (manifest.compatibleSchema !== versions.schemaRange)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.versions.schemaRange',
            'versions.schemaRange must equal manifest.compatibleSchema',
          ),
        )
      if (manifest.contractVersion !== undefined && manifest.contractVersion !== versions.contract)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.manifest.contractVersion',
            'manifest.contractVersion must equal versions.contract',
          ),
        )
      // A01-fix (mismatch-04): a manifest contract version the host does
      // not speak is unsupported in its own right, not merely in conflict
      // with the versions block — the same code the versions-block check
      // produces for versions.contract.
      if (
        manifest.contractVersion !== undefined &&
        manifest.contractVersion !== EXTENSION_CONTRACT_VERSION
      )
        issues.push(
          issue(
            'descriptor.unsupported_contract_version',
            '$.manifest.contractVersion',
            `manifest contract version ${manifest.contractVersion} is not supported; expected ${EXTENSION_CONTRACT_VERSION}`,
          ),
        )
      if (manifest.configSchema?.version !== versions.dataRevision)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.versions.dataRevision',
            'versions.dataRevision must equal manifest.configSchema.version',
          ),
        )
    }
    if (typeof input.family === 'string' && manifest.family !== input.family)
      issues.push(issue('descriptor.conflicting', '$.family', 'family must equal manifest.family'))
    for (const field of ['provides', 'requires'] as const) {
      const entries = (manifest as Record<string, unknown>)[field]
      if (!Array.isArray(entries))
        issues.push(
          issue('descriptor.malformed', `$.manifest.${field}`, `${field} must be an array`),
        )
      else
        for (const entry of entries)
          if (!(CAPABILITY_KEYS as readonly string[]).includes(entry as string))
            issues.push(
              issue(
                'descriptor.unknown_capability',
                `$.manifest.${field}`,
                `unknown capability key ${JSON.stringify(entry)}`,
              ),
            )
    }
    const budget = (manifest as Record<string, unknown>).budget as
      | Record<string, unknown>
      | undefined
    if (!isRecord(budget))
      issues.push(issue('descriptor.malformed', '$.manifest.budget', 'manifest.budget is required'))
    else {
      if (
        !Number.isInteger(budget.concurrency) ||
        (budget.concurrency as number) < 1 ||
        (budget.concurrency as number) > 64
      )
        issues.push(
          issue(
            'descriptor.malformed',
            '$.manifest.budget.concurrency',
            'budget.concurrency must be an integer between 1 and 64',
          ),
        )
      for (const field of ['baseline', 'peak', 'degradedMode'] as const)
        if (
          typeof budget[field] !== 'string' ||
          (budget[field] as string).length === 0 ||
          (budget[field] as string).length > 200
        )
          issues.push(
            issue(
              'descriptor.malformed',
              `$.manifest.budget.${field}`,
              `budget.${field} must be a non-empty string of at most 200 characters`,
            ),
          )
    }
    if (!Array.isArray(manifest.permissions))
      issues.push(
        issue(
          'descriptor.malformed',
          '$.manifest.permissions',
          'manifest.permissions must be an array',
        ),
      )
    else
      for (const permission of manifest.permissions)
        if (!isCatalogueGrantV1(permission) && !commandGrants.has(permission))
          issues.push(
            issue(
              'descriptor.unauthorized_grant',
              '$.manifest.permissions',
              `permission ${JSON.stringify(permission)} is not in the grant catalogue and is not a declared command grant`,
            ),
          )
  }

  const declaredGrants = new Set<string>([...catalogueKeys, ...commandGrants])
  if (!Array.isArray(input.contributions))
    issues.push(issue('descriptor.malformed', '$.contributions', 'contributions must be an array'))
  else {
    if (input.contributions.length > PROTOCOL_BUDGETS_V1.maxContributions)
      issues.push(
        issue(
          'descriptor.oversized',
          '$.contributions',
          `more than ${PROTOCOL_BUDGETS_V1.maxContributions} contributions`,
        ),
      )
    const seen = new Set<string>()
    input.contributions.forEach((contribution, index) => {
      if (isRecord(contribution) && typeof contribution.id === 'string') {
        if (seen.has(contribution.id))
          issues.push(
            issue(
              'descriptor.conflicting',
              `$.contributions[${index}].id`,
              `duplicate contribution ID ${JSON.stringify(contribution.id)}`,
            ),
          )
        seen.add(contribution.id)
      }
      validateContribution(
        contribution,
        `$.contributions[${index}]`,
        plugin,
        declaredCommands,
        declaredGrants,
        issues,
      )
    })
  }

  if (!Array.isArray(input.propMigrations))
    issues.push(
      issue('descriptor.malformed', '$.propMigrations', 'propMigrations must be an array'),
    )
  else {
    const contributionIds = new Set(
      Array.isArray(input.contributions)
        ? input.contributions.filter(isRecord).map((c) => c.id as string)
        : [],
    )
    const seen = new Set<string>()
    input.propMigrations.forEach((migration, index) => {
      const path = `$.propMigrations[${index}]`
      if (!isRecord(migration)) {
        issues.push(issue('descriptor.malformed', path, 'a prop migration must be an object'))
        return
      }
      rejectUnknownFields(migration, ['viewId', 'from', 'to', 'steps'], path, issues)
      if (typeof migration.viewId !== 'string' || !contributionIds.has(migration.viewId))
        issues.push(
          issue(
            'descriptor.malformed',
            `${path}.viewId`,
            'prop migration must name a declared contribution',
          ),
        )
      if (
        !Number.isInteger(migration.from) ||
        !Number.isInteger(migration.to) ||
        (migration.to as number) !== (migration.from as number) + 1
      )
        issues.push(
          issue(
            'descriptor.malformed',
            path,
            'each prop migration advances exactly one version (to === from + 1)',
          ),
        )
      const chainKey = `${migration.viewId}@${migration.from}`
      if (seen.has(chainKey))
        issues.push(
          issue('descriptor.conflicting', path, `duplicate prop migration for ${chainKey}`),
        )
      seen.add(chainKey)
      if (!Array.isArray(migration.steps))
        issues.push(issue('descriptor.malformed', `${path}.steps`, 'steps must be an array'))
      else
        for (const step of migration.steps) {
          if (!isRecord(step) || !['rename', 'default', 'drop'].includes(step.op as string))
            issues.push(
              issue(
                'descriptor.malformed',
                `${path}.steps`,
                'step op must be rename, default or drop',
              ),
            )
          else if (
            step.op === 'rename' &&
            (typeof step.from !== 'string' || typeof step.to !== 'string')
          )
            issues.push(
              issue('descriptor.malformed', `${path}.steps`, 'rename steps need string from/to'),
            )
          else if (step.op === 'default' && typeof step.key !== 'string')
            issues.push(
              issue('descriptor.malformed', `${path}.steps`, 'default steps need a string key'),
            )
          else if (step.op === 'drop' && typeof step.key !== 'string')
            issues.push(
              issue('descriptor.malformed', `${path}.steps`, 'drop steps need a string key'),
            )
        }
    })
  }

  /* A08-fix amendment: the additive workflow-binding and agent-tool
   * declarations. Both are optional; when present they are validated
   * against the descriptor's own declared commands and grants, so a
   * declaration can never point at surface the descriptor does not
   * itself carry. */
  const commandsById = new Map<string, { grants: readonly string[] }>()
  if (Array.isArray(input.commands))
    for (const command of input.commands)
      if (isRecord(command) && typeof command.id === 'string')
        commandsById.set(command.id, {
          grants: Array.isArray(command.grants)
            ? command.grants.filter((grant): grant is string => typeof grant === 'string')
            : [],
        })

  if (input.workflows !== undefined) {
    if (!Array.isArray(input.workflows))
      issues.push(issue('descriptor.malformed', '$.workflows', 'workflows must be an array'))
    else {
      if (input.workflows.length > PROTOCOL_BUDGETS_V1.maxWorkflowBindings)
        issues.push(
          issue(
            'descriptor.oversized',
            '$.workflows',
            `more than ${PROTOCOL_BUDGETS_V1.maxWorkflowBindings} workflow bindings`,
          ),
        )
      const seen = new Set<string>()
      input.workflows.forEach((binding, index) => {
        if (isRecord(binding) && typeof binding.id === 'string') {
          if (seen.has(binding.id))
            issues.push(
              issue(
                'descriptor.conflicting',
                `$.workflows[${index}].id`,
                `duplicate workflow binding ID ${JSON.stringify(binding.id)}`,
              ),
            )
          seen.add(binding.id)
        }
        validateWorkflowDeclaration(
          binding,
          `$.workflows[${index}]`,
          plugin,
          declaredCommands,
          declaredGrants,
          issues,
        )
      })
    }
  }

  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools))
      issues.push(issue('descriptor.malformed', '$.tools', 'tools must be an array'))
    else {
      if (input.tools.length > PROTOCOL_BUDGETS_V1.maxAgentTools)
        issues.push(
          issue(
            'descriptor.oversized',
            '$.tools',
            `more than ${PROTOCOL_BUDGETS_V1.maxAgentTools} agent tools`,
          ),
        )
      const seen = new Set<string>()
      input.tools.forEach((tool, index) => {
        if (isRecord(tool) && typeof tool.name === 'string') {
          if (seen.has(tool.name))
            issues.push(
              issue(
                'descriptor.conflicting',
                `$.tools[${index}].name`,
                `duplicate agent tool name ${JSON.stringify(tool.name)}`,
              ),
            )
          seen.add(tool.name)
        }
        validateToolDeclaration(tool, `$.tools[${index}]`, commandsById, declaredGrants, issues)
      })
    }
  }

  /* A07-fix amendment: the additive record-definition declarations.
   * Optional; when present they are validated against the A07
   * registry's own rules plus the descriptor's declared grants, so a
   * declaration can never name a kind the host would refuse to
   * register or a grant the descriptor does not itself carry. */
  if (input.records !== undefined) {
    if (!Array.isArray(input.records))
      issues.push(issue('descriptor.malformed', '$.records', 'records must be an array'))
    else {
      if (input.records.length > PROTOCOL_BUDGETS_V1.maxRecordDefinitions)
        issues.push(
          issue(
            'descriptor.oversized',
            '$.records',
            `more than ${PROTOCOL_BUDGETS_V1.maxRecordDefinitions} record definitions`,
          ),
        )
      const seen = new Set<string>()
      input.records.forEach((declaration, index) => {
        if (
          isRecord(declaration) &&
          typeof declaration.name === 'string' &&
          Number.isInteger(declaration.version)
        ) {
          const key = `${declaration.name}\n${declaration.version}`
          if (seen.has(key))
            issues.push(
              issue(
                'descriptor.conflicting',
                `$.records[${index}]`,
                `duplicate record definition ${declaration.name} v${declaration.version}`,
              ),
            )
          seen.add(key)
        }
        validateRecordDefinitionDeclaration(
          declaration,
          `$.records[${index}]`,
          declaredGrants,
          issues,
        )
      })
    }
  }

  return result(issues)
}

/**
 * Set-level dependency semantics (frozen):
 * - dependencies are plugin-qualified keys; every dependency must be present
 *   in the set (a set is staged atomically; already-installed dependencies
 *   are the host's concern at enable time, where validateEnable applies);
 * - conflicts are symmetric in effect: a declared conflict with a co-present
 *   descriptor rejects the set regardless of which side declares it;
 * - the dependency graph must be acyclic;
 * - two descriptors for one plugin key are a duplicate (identical canonical
 *   form) or a conflict (anything else) — never a silent pick.
 */
export function validateDescriptorSetV1(
  inputs: readonly unknown[],
  options: { hostSdkVersion?: string } = {},
): ValidationResultV1 {
  const issues: ContractIssueV1[] = []
  const descriptors: ExtensionDescriptorV1[] = []
  inputs.forEach((input, index) => {
    const single = validateExtensionDescriptorV1(input, options)
    for (const found of single.issues)
      issues.push(issue(found.code, `$.descriptors[${index}]${found.path.slice(1)}`, found.message))
    if (isRecord(input) && typeof input.plugin === 'string')
      descriptors.push(input as unknown as ExtensionDescriptorV1)
  })

  const byPlugin = new Map<string, ExtensionDescriptorV1[]>()
  for (const descriptor of descriptors) {
    const group = byPlugin.get(descriptor.plugin) ?? []
    group.push(descriptor)
    byPlugin.set(descriptor.plugin, group)
  }
  for (const [plugin, group] of byPlugin) {
    if (group.length < 2) continue
    const canonical = canonicalJsonV1(group[0])
    if (group.every((entry) => canonicalJsonV1(entry) === canonical))
      issues.push(
        issue(
          'descriptor.duplicate_key',
          '$.descriptors',
          `descriptor for ${plugin} submitted more than once, identically`,
        ),
      )
    else
      issues.push(
        issue('descriptor.conflicting', '$.descriptors', `conflicting descriptors for ${plugin}`),
      )
  }

  const present = new Set(byPlugin.keys())
  for (const descriptor of descriptors) {
    for (const conflict of descriptor.manifest?.conflicts ?? [])
      if (present.has(conflict))
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.descriptors',
            `${descriptor.plugin} declares a conflict with co-present ${conflict}`,
          ),
        )
    for (const dependency of descriptor.manifest?.dependencies ?? [])
      if (!present.has(dependency))
        issues.push(
          issue(
            'descriptor.missing_dependency',
            '$.descriptors',
            `${descriptor.plugin} depends on absent ${dependency}`,
          ),
        )
  }

  const contributionOwners = new Map<string, string>()
  for (const descriptor of descriptors)
    for (const contribution of descriptor.contributions ?? []) {
      const owner = contributionOwners.get(contribution.id)
      if (owner && owner !== descriptor.plugin)
        issues.push(
          issue(
            'descriptor.conflicting',
            '$.descriptors',
            `contribution ${contribution.id} declared by both ${owner} and ${descriptor.plugin}`,
          ),
        )
      contributionOwners.set(contribution.id, descriptor.plugin)
    }

  /* Cycle detection over the dependency graph (iterative DFS, three-color). */
  const graph = new Map<string, readonly string[]>()
  for (const descriptor of descriptors)
    graph.set(
      descriptor.plugin,
      (descriptor.manifest?.dependencies ?? []).filter((dependency) => present.has(dependency)),
    )
  const color = new Map<string, 'white' | 'gray' | 'black'>()
  for (const key of graph.keys()) color.set(key, 'white')
  const visit = (node: string, trail: readonly string[]): void => {
    color.set(node, 'gray')
    for (const next of graph.get(node) ?? []) {
      if (color.get(next) === 'gray')
        issues.push(
          issue(
            'descriptor.cyclic_dependency',
            '$.descriptors',
            `dependency cycle: ${[...trail, node, next].join(' -> ')}`,
          ),
        )
      else if (color.get(next) === 'white') visit(next, [...trail, node])
    }
    color.set(node, 'black')
  }
  for (const key of graph.keys()) if (color.get(key) === 'white') visit(key, [])

  return result(issues)
}

/* ------------------------------------------------------------------ */
/* Contributions: resolution, fallback, prop migration                 */
/* ------------------------------------------------------------------ */

export type ContributionResolutionV1 =
  | { found: true; contribution: ExtensionContributionV1 }
  | { found: false; fallback: ViewNodeV1 }

/**
 * Missing contributions are a frozen behaviour, not an error path: the host
 * keeps the stable ID and renders this fallback (admin/account surfaces);
 * public surfaces omit the node and log the same code.
 */
export function resolveContributionV1(
  descriptor: ExtensionDescriptorV1 | null,
  contributionId: string,
): ContributionResolutionV1 {
  const contribution = descriptor?.contributions.find(
    (candidate) => candidate.id === contributionId,
  )
  if (contribution) return { found: true, contribution }
  return {
    found: false,
    fallback: {
      primitive: 'error',
      props: {
        code: 'contribution.missing',
        contributionId,
        message: `Contribution ${contributionId} is not provided by an enabled extension.`,
      },
    },
  }
}

export function applyPropMigrationsV1(
  descriptor: ExtensionDescriptorV1,
  viewId: string,
  fromVersion: number,
  props: Record<string, unknown>,
):
  | { ok: true; props: Record<string, unknown>; toVersion: number }
  | { ok: false; code: ExtensionErrorCodeV1 } {
  const contribution = descriptor.contributions.find((candidate) => candidate.id === viewId)
  if (!contribution) return { ok: false, code: 'contribution.missing' }
  let current = fromVersion
  let migrated: Record<string, unknown> = { ...props }
  let guard = 0
  while (current !== contribution.propsVersion) {
    if (++guard > 64) return { ok: false, code: 'contribution.props_unmigratable' }
    const step = descriptor.propMigrations.find(
      (migration) => migration.viewId === viewId && migration.from === current,
    )
    if (!step) return { ok: false, code: 'contribution.props_unmigratable' }
    for (const operation of step.steps) {
      if (operation.op === 'rename') {
        if (operation.from in migrated) {
          migrated = { ...migrated, [operation.to]: migrated[operation.from] }
          delete migrated[operation.from]
        }
      } else if (operation.op === 'default') {
        if (!(operation.key in migrated))
          migrated = { ...migrated, [operation.key]: operation.value }
      } else if (operation.op === 'drop') {
        if (operation.key in migrated) {
          migrated = { ...migrated }
          delete migrated[operation.key]
        }
      }
    }
    current = step.to
  }
  return { ok: true, props: migrated, toVersion: current }
}

/* ------------------------------------------------------------------ */
/* Protocol v1 messages                                                */
/* ------------------------------------------------------------------ */

export type HelloMessageV1 = {
  v: 1
  type: 'hello'
  plugin: string
  protocolMajors: readonly number[]
  keyId: string
  digest: string
  release: string
  schemaRange: string
  health: 'healthy' | 'degraded' | 'failed'
  contributions: readonly string[]
}
export type DescribeMessageV1 = {
  v: 1
  type: 'describe'
  plugin: string
  contributions: readonly ExtensionContributionV1[]
}
export type InvokeMessageV1 = {
  v: 1
  id: string
  plugin: string
  site: string
  actor: { id: string; grants: readonly string[] }
  action: string
  key: string
  body: Record<string, unknown>
  expectedRevision?: number
}
export type InvokeResponseV1 = {
  v: 1
  id: string
  status: ProtocolStatusV1
  operation?: string
  revision?: number
  correlationId?: string
  retryAfterSeconds?: number
  [key: string]: unknown
}
export type EventMessageV1 = {
  v: 1
  event: string
  site: string
  kind: string
  aggregate: string
  revision: number
  /**
   * The durable outbox's global monotonic sequence for this event —
   * the consumer's cursor axis (A01-fix-2, B03 gap-02). Optional in
   * the envelope so hand-authored and pre-amendment envelopes remain
   * valid; every CMS-emitted delivery and replay-feed event carries
   * it. A consumer maintains its durable cursor from this field and
   * recovers missed events by replaying after it.
   */
  sequence?: number
  body: Record<string, unknown>
}
export type ProtocolMessageV1 =
  | HelloMessageV1
  | DescribeMessageV1
  | InvokeMessageV1
  | InvokeResponseV1
  | EventMessageV1

export function validateProtocolMessageV1(input: unknown): ValidationResultV1 {
  const issues: ContractIssueV1[] = []
  if (!isRecord(input))
    return result([issue('descriptor.malformed', '$', 'a protocol message must be a JSON object')])
  if (typeof input.v !== 'number')
    issues.push(issue('descriptor.malformed', '$.v', 'v must be the protocol major number'))
  else if (input.v !== EXTENSION_PROTOCOL_MAJOR_V1)
    issues.push(
      issue(
        'descriptor.unsupported_protocol_major',
        '$.v',
        `protocol major ${input.v} is not supported`,
      ),
    )
  let serialized = ''
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return result([issue('descriptor.malformed', '$', 'message is not JSON-serializable')])
  }
  if (new TextEncoder().encode(serialized).length > PROTOCOL_BUDGETS_V1.maxMessageBytes)
    issues.push(
      issue(
        'descriptor.oversized',
        '$',
        `message exceeds ${PROTOCOL_BUDGETS_V1.maxMessageBytes} bytes`,
      ),
    )

  if (input.type === 'hello') {
    rejectUnknownFields(
      input,
      [
        'v',
        'type',
        'plugin',
        'protocolMajors',
        'keyId',
        'digest',
        'release',
        'schemaRange',
        'health',
        'contributions',
      ],
      '$',
      issues,
    )
    if (!isPluginKeyV1(input.plugin))
      issues.push(issue('descriptor.invalid_id', '$.plugin', 'hello.plugin must be a plugin key'))
    if (
      !Array.isArray(input.protocolMajors) ||
      input.protocolMajors.some((major) => !Number.isInteger(major))
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.protocolMajors',
          'protocolMajors must be an array of integers',
        ),
      )
    else if (!input.protocolMajors.includes(EXTENSION_PROTOCOL_MAJOR_V1))
      issues.push(
        issue(
          'descriptor.unsupported_protocol_major',
          '$.protocolMajors',
          'peer does not offer protocol major 1',
        ),
      )
    if (typeof input.keyId !== 'string' || input.keyId.length === 0)
      issues.push(issue('descriptor.malformed', '$.keyId', 'hello.keyId is required'))
    if (typeof input.digest !== 'string' || !DIGEST_PATTERN.test(input.digest))
      issues.push(issue('descriptor.malformed', '$.digest', 'hello.digest must be a sha256 digest'))
    if (typeof input.release !== 'string' || !valid(input.release))
      issues.push(
        issue('descriptor.malformed', '$.release', 'hello.release must be a valid SemVer'),
      )
    if (typeof input.schemaRange !== 'string' || !validRange(input.schemaRange))
      issues.push(
        issue(
          'descriptor.malformed',
          '$.schemaRange',
          'hello.schemaRange must be a valid SemVer range',
        ),
      )
    if (!['healthy', 'degraded', 'failed'].includes(input.health as string))
      issues.push(
        issue(
          'descriptor.malformed',
          '$.health',
          'hello.health must be healthy, degraded or failed',
        ),
      )
    if (
      !Array.isArray(input.contributions) ||
      input.contributions.some((entry) => typeof entry !== 'string')
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.contributions',
          'hello.contributions must be an array of contribution IDs',
        ),
      )
    return result(issues)
  }
  if (input.type === 'describe') {
    rejectUnknownFields(input, ['v', 'type', 'plugin', 'contributions'], '$', issues)
    if (!isPluginKeyV1(input.plugin))
      issues.push(
        issue('descriptor.invalid_id', '$.plugin', 'describe.plugin must be a plugin key'),
      )
    if (!Array.isArray(input.contributions))
      issues.push(
        issue('descriptor.malformed', '$.contributions', 'describe.contributions must be an array'),
      )
    else
      input.contributions.forEach((contribution, index) =>
        validateContribution(
          contribution,
          `$.contributions[${index}]`,
          String(input.plugin ?? ''),
          null,
          null,
          issues,
        ),
      )
    return result(issues)
  }
  if ('action' in input) {
    validateInvokeShape(input, issues)
    return result(issues)
  }
  if ('status' in input) {
    if (typeof input.id !== 'string' || input.id.length === 0)
      issues.push(issue('descriptor.malformed', '$.id', 'response.id must echo the request ID'))
    if (
      !['accepted', 'forbidden', 'invalid', 'conflict', 'unavailable', 'retry_later'].includes(
        input.status as string,
      )
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.status',
          'response.status must be a frozen protocol status',
        ),
      )
    if (
      input.revision !== undefined &&
      (!Number.isInteger(input.revision) || (input.revision as number) < 0)
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.revision',
          'response.revision must be a non-negative integer',
        ),
      )
    return result(issues)
  }
  if ('event' in input) {
    rejectUnknownFields(
      input,
      ['v', 'event', 'site', 'kind', 'aggregate', 'revision', 'sequence', 'body'],
      '$',
      issues,
    )
    if (typeof input.event !== 'string' || input.event.length === 0)
      issues.push(issue('descriptor.malformed', '$.event', 'event.event is the durable event ID'))
    if (typeof input.site !== 'string' || input.site.length === 0)
      issues.push(issue('descriptor.malformed', '$.site', 'event.site is required'))
    if (!isLocalNameV1(input.kind))
      issues.push(issue('descriptor.invalid_id', '$.kind', 'event.kind must be a dot name'))
    if (typeof input.aggregate !== 'string' || input.aggregate.length === 0)
      issues.push(issue('descriptor.malformed', '$.aggregate', 'event.aggregate is required'))
    if (!Number.isInteger(input.revision) || (input.revision as number) < 1)
      issues.push(
        issue('descriptor.malformed', '$.revision', 'event.revision must be a positive integer'),
      )
    // A01-fix-2 (B03 gap-02): sequence is a declared optional field —
    // the outbox position. When present it must be a positive integer;
    // the envelope stays closed to everything else.
    if (
      input.sequence !== undefined &&
      (!Number.isInteger(input.sequence) || (input.sequence as number) < 1)
    )
      issues.push(
        issue('descriptor.malformed', '$.sequence', 'event.sequence must be a positive integer'),
      )
    if (!isRecord(input.body))
      issues.push(issue('descriptor.malformed', '$.body', 'event.body must be an object'))
    return result(issues)
  }
  return result([
    ...issues,
    issue(
      'descriptor.malformed',
      '$',
      'unrecognized protocol message: expected hello, describe, invoke, response or event',
    ),
  ])
}

function validateInvokeShape(input: Record<string, unknown>, issues: ContractIssueV1[]): void {
  rejectUnknownFields(
    input,
    ['v', 'id', 'plugin', 'site', 'actor', 'action', 'key', 'body', 'expectedRevision'],
    '$',
    issues,
  )
  if (typeof input.id !== 'string' || input.id.length === 0)
    issues.push(issue('descriptor.malformed', '$.id', 'invoke.id is the request ID'))
  // A01-fix (mismatch-05): a missing or non-string plugin is structural
  // (descriptor.malformed — "missing fields, wrong types"); only a present
  // string that violates the ID grammar is descriptor.invalid_id.
  if (typeof input.plugin !== 'string')
    issues.push(issue('descriptor.malformed', '$.plugin', 'invoke.plugin is required'))
  else if (!isPluginKeyV1(input.plugin))
    issues.push(issue('descriptor.invalid_id', '$.plugin', 'invoke.plugin must be a plugin key'))
  if (isRecord(input.actor)) rejectUnknownFields(input.actor, ['id', 'grants'], '$.actor', issues)
  if (typeof input.site !== 'string' || input.site.length === 0)
    issues.push(
      issue(
        'descriptor.malformed',
        '$.site',
        'invoke.site is resolved by the host, never trusted from a browser',
      ),
    )
  if (
    !isRecord(input.actor) ||
    typeof input.actor.id !== 'string' ||
    !Array.isArray(input.actor.grants)
  )
    issues.push(
      issue('descriptor.malformed', '$.actor', 'invoke.actor needs an id and a grants array'),
    )
  if (!isLocalNameV1(input.action))
    issues.push(
      issue('descriptor.invalid_id', '$.action', 'invoke.action must be a plugin-local dot name'),
    )
  if (typeof input.key !== 'string' || input.key.length === 0)
    issues.push(
      issue(
        'descriptor.malformed',
        '$.key',
        'invoke.key is the durable idempotency key; mutations require it',
      ),
    )
  if (!isRecord(input.body))
    issues.push(issue('descriptor.malformed', '$.body', 'invoke.body must be an object'))
}

/**
 * Host-side invoke gate, frozen semantics: the host resolves the actor and
 * site server-side, then checks the message against the reviewed descriptor.
 * An undeclared action is `invalid`; a declared action whose grants the
 * actor does not hold is `forbidden`. Nothing is dispatched on either path.
 */
export function validateInvokeAgainstDescriptorV1(
  input: unknown,
  descriptor: ExtensionDescriptorV1,
): { status: ProtocolStatusV1; ok: boolean; issues: readonly ContractIssueV1[] } {
  const shape = validateProtocolMessageV1(input)
  if (!shape.ok) return { status: 'invalid', ok: false, issues: shape.issues }
  const message = input as InvokeMessageV1
  if (message.plugin !== descriptor.plugin)
    return {
      status: 'invalid',
      ok: false,
      issues: [
        issue(
          'protocol.invalid',
          '$.plugin',
          `message is for ${message.plugin}, descriptor is ${descriptor.plugin}`,
        ),
      ],
    }
  const command = descriptor.commands.find((candidate) => candidate.id === message.action)
  if (!command)
    return {
      status: 'invalid',
      ok: false,
      issues: [
        issue(
          'descriptor.undeclared_command',
          '$.action',
          `action ${JSON.stringify(message.action)} is not declared by ${descriptor.plugin}`,
        ),
      ],
    }
  const missing = command.grants.filter((grant) => !message.actor.grants.includes(grant))
  if (missing.length)
    return {
      status: 'forbidden',
      ok: false,
      issues: [
        issue(
          'protocol.forbidden',
          '$.actor.grants',
          `actor lacks grant(s) required by ${command.id}: ${missing.join(', ')}`,
        ),
      ],
    }
  return { status: 'accepted', ok: true, issues: [] }
}

/* ------------------------------------------------------------------ */
/* Records channel frames (A07-fix)                                    */
/* ------------------------------------------------------------------ */

/**
 * A07-fix amendment: the worker records channel. A package worker
 * reaches its plugin's host-stored custom records through a request /
 * result frame family on the same authenticated channel the A04
 * bootstrap already speaks (alongside the transport frames — auth,
 * ping, event-ack — not the five frozen protocol messages, whose
 * validator above is unchanged).
 *
 * Scope discipline is the point of the design:
 *
 * - The frame names NO plugin and the result trusts none: the host
 *   resolves the plugin from the authenticated worker session, so a
 *   worker can only ever reach its own plugin's records.
 * - The site and actor are bound by the host-owned bootstrap from
 *   the invoke (or event) the worker is currently serving — the
 *   host-resolved execution context — and are carried in `context`
 *   as bootstrap-asserted values. Plugin code supplies only the
 *   operation, the definition name, the key and the data; it cannot
 *   name a site, an actor or another plugin.
 * - The host re-checks authority for every operation (effectively
 *   enabled, declared definition, grant intersection) and journals
 *   the outcome before answering; a refusal is a result with
 *   `ok: false` and a coded reason, never a silent empty read.
 */
export type RecordsOperationV1 = 'get' | 'list' | 'put' | 'remove'

export type RecordsFrameContextV1 = {
  /** The host-resolved site of the operation being served. Never worker-supplied. */
  site: string
  /**
   * The host-resolved actor of the invoke being served, or null on
   * the event path, where the operation runs under the plugin's own
   * reviewed authority (the recorded-review intersection still
   * applies; there is no actor grant set to intersect).
   */
  actor: { id: string; grants: readonly string[] } | null
  /** The invoke / event ID this operation belongs to (journal correlation). */
  requestId?: string
}

export type RecordsRequestFrameV1 = {
  v: 1
  type: 'records'
  id: string
  op: RecordsOperationV1
  /** A definition name the worker's own descriptor declares. */
  definition: string
  version?: number
  key?: string
  data?: Record<string, unknown>
  expectedRevision?: number
  context: RecordsFrameContextV1
}

/** A custom record as it crosses the channel: scope fields never cross. */
export type RecordsWireRecordV1 = {
  key: string
  data: Record<string, unknown>
  revision: number
  definitionVersion: number
  createdAt: string
  updatedAt: string
}

export type RecordsResultFrameV1 = {
  v: 1
  type: 'records-result'
  id: string
  ok: boolean
  /** Frozen protocol code or A07 `records.*` code when `ok` is false. */
  code?: string
  message?: string
  /** get / put outcome: the record, or null when get found nothing in scope. */
  record?: RecordsWireRecordV1 | null
  /** list outcome. */
  records?: readonly RecordsWireRecordV1[]
  /** remove outcome: whether a record was removed. */
  removed?: boolean
}

export function validateRecordsFrameV1(input: unknown): ValidationResultV1 {
  const issues: ContractIssueV1[] = []
  if (!isRecord(input))
    return result([issue('descriptor.malformed', '$', 'a records frame must be a JSON object')])
  let serialized = ''
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return result([issue('descriptor.malformed', '$', 'records frame is not JSON-serializable')])
  }
  if (new TextEncoder().encode(serialized).length > PROTOCOL_BUDGETS_V1.maxMessageBytes)
    issues.push(
      issue(
        'descriptor.oversized',
        '$',
        `records frame exceeds ${PROTOCOL_BUDGETS_V1.maxMessageBytes} bytes`,
      ),
    )
  rejectUnknownFields(
    input,
    [
      'v',
      'type',
      'id',
      'op',
      'definition',
      'version',
      'key',
      'data',
      'expectedRevision',
      'context',
    ],
    '$',
    issues,
  )
  if (input.v !== EXTENSION_PROTOCOL_MAJOR_V1)
    issues.push(
      issue('descriptor.malformed', '$.v', 'records frame v must be the protocol major number'),
    )
  if (input.type !== 'records')
    issues.push(issue('descriptor.malformed', '$.type', 'records frame type must be "records"'))
  if (typeof input.id !== 'string' || input.id.length === 0)
    issues.push(issue('descriptor.malformed', '$.id', 'records frame id is the request ID'))
  const op = input.op
  if (op !== 'get' && op !== 'list' && op !== 'put' && op !== 'remove')
    issues.push(
      issue('descriptor.malformed', '$.op', 'records op must be get, list, put or remove'),
    )
  if (typeof input.definition !== 'string' || !RECORD_NAME_PATTERN_V1.test(input.definition))
    issues.push(
      issue(
        'descriptor.invalid_id',
        '$.definition',
        'records definition must be a record-definition name',
      ),
    )
  if (
    input.version !== undefined &&
    (!Number.isInteger(input.version) || (input.version as number) < 1)
  )
    issues.push(
      issue('descriptor.malformed', '$.version', 'records version must be a positive integer'),
    )
  if (op === 'get' || op === 'put' || op === 'remove') {
    if (typeof input.key !== 'string' || input.key.length === 0 || input.key.length > 512)
      issues.push(
        issue(
          'descriptor.malformed',
          '$.key',
          `records ${op} requires a record key of at most 512 characters`,
        ),
      )
  } else if (op === 'list' && input.key !== undefined)
    issues.push(issue('descriptor.malformed', '$.key', 'records list takes no key'))
  if (op === 'put') {
    if (!isRecord(input.data))
      issues.push(issue('descriptor.malformed', '$.data', 'records put requires a data object'))
    if (
      input.expectedRevision !== undefined &&
      (!Number.isInteger(input.expectedRevision) || (input.expectedRevision as number) < 0)
    )
      issues.push(
        issue(
          'descriptor.malformed',
          '$.expectedRevision',
          'expectedRevision must be a non-negative integer',
        ),
      )
  } else {
    if (input.data !== undefined)
      issues.push(issue('descriptor.malformed', '$.data', `records ${String(op)} takes no data`))
    if (input.expectedRevision !== undefined)
      issues.push(
        issue(
          'descriptor.malformed',
          '$.expectedRevision',
          'expectedRevision is a put option only',
        ),
      )
  }
  const context = isRecord(input.context) ? input.context : null
  if (!context)
    issues.push(
      issue('descriptor.malformed', '$.context', 'records frame requires a bound context'),
    )
  else {
    rejectUnknownFields(context, ['site', 'actor', 'requestId'], '$.context', issues)
    if (typeof context.site !== 'string' || context.site.length === 0)
      issues.push(
        issue(
          'descriptor.malformed',
          '$.context.site',
          'context.site is bound by the host bootstrap from the operation being served',
        ),
      )
    if (!('actor' in context))
      issues.push(
        issue(
          'descriptor.malformed',
          '$.context.actor',
          'context.actor is required (null on the event path)',
        ),
      )
    else if (context.actor !== null) {
      if (!isRecord(context.actor))
        issues.push(
          issue('descriptor.malformed', '$.context.actor', 'context.actor must be an object'),
        )
      else {
        rejectUnknownFields(context.actor, ['id', 'grants'], '$.context.actor', issues)
        if (typeof context.actor.id !== 'string' || context.actor.id.length === 0)
          issues.push(
            issue('descriptor.malformed', '$.context.actor.id', 'context.actor.id is required'),
          )
        if (
          !Array.isArray(context.actor.grants) ||
          context.actor.grants.some((grant) => typeof grant !== 'string')
        )
          issues.push(
            issue(
              'descriptor.malformed',
              '$.context.actor.grants',
              'context.actor.grants must be an array of grant keys',
            ),
          )
      }
    }
    if (context.requestId !== undefined && typeof context.requestId !== 'string')
      issues.push(
        issue('descriptor.malformed', '$.context.requestId', 'requestId must be a string'),
      )
  }
  return result(issues)
}

/**
 * The records client a worker's tools receive on their execution
 * context (bound by the bootstrap to the operation being served).
 * Every method rejects with a {@link RecordsChannelErrorV1} carrying
 * the result's code when the host refuses or cannot serve the
 * operation — a refusal is never an empty success.
 */
export type ExtensionRecordsClientV1 = {
  get(
    definition: string,
    key: string,
    options?: { version?: number },
  ): Promise<RecordsWireRecordV1 | null>
  list(definition: string, options?: { version?: number }): Promise<readonly RecordsWireRecordV1[]>
  put(
    definition: string,
    key: string,
    data: Record<string, unknown>,
    options?: { version?: number; expectedRevision?: number },
  ): Promise<RecordsWireRecordV1>
  remove(definition: string, key: string, options?: { version?: number }): Promise<boolean>
}

export class RecordsChannelErrorV1 extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'RecordsChannelErrorV1'
  }
}
