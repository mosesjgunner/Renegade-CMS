import type { Capability, Iso8601Instant, SemVer, SemVerRange } from '../core/contracts'
import { redact } from '../core/logging'

/** Stable, independently versioned boundaries used before an extension is loaded. */
export const EXTENSION_CONTRACT_VERSION = 1
export const CORE_COMPATIBILITY_CONTRACT_VERSION = 1
export const SCHEMA_COMPATIBILITY_CONTRACT_VERSION = 1

export const CAPABILITY_KEYS = [
  'social.publish.text',
  'email.transactional',
  'ai.text.rewrite',
  'ai.text.structured',
  'ai.image.assist',
  'ai.agent.tool_call',
  'grammar.local.check',
  'grammar.ai.suggest',
  'identity.oauth',
  'wallet.connect.evm',
  'wallet.connect.solana',
  'identity.wallet.siwx',
  'messaging.realtime',
  'messaging.external_delivery',
  'federation.activitypub.actor',
  'federation.atproto.publish',
  'graph.project.events',
  'graph.timeline.suggest',
  'scraper.events.import',
  'payments.method.list_eligible',
  'payments.checkout.one_time',
  'payments.subscription.recurring',
  'payments.refund',
  'patron.members.sync',
  'crypto.payment.verify',
  'content.hash.anchor',
  'storage.object',
  'media.stock.search',
  'location.map.embed',
  'location.profile.read',
  'commerce.orders',
  'hosting.instance.provision',
  'hosting.instance.lifecycle',
] as const satisfies readonly Capability['key'][]
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number]
export type ExtensionFamily = 'module' | 'theme' | 'provider' | 'trusted-plugin'
export type ConnectionGroup =
  | 'Social'
  | 'Media'
  | 'AI'
  | 'Payments & Support'
  | 'Commerce'
  | 'Fulfillment'
  | 'Email'
  | 'Analytics'
  | 'Identity'
  | 'Messaging'
  | 'Security'
  | 'Webhooks'
  | 'Hosting'
export type ConnectionScope = {
  siteId: string
  publicationId?: string
  spaceId?: string
  memberId?: string
}

export type ResourceBudget = {
  baseline: string
  peak: string
  separateWorker: boolean
  externalProvider: boolean
  concurrency: number
  degradedMode: string
}
export type ExtensionManifest = {
  /** Omitted only by legacy in-tree manifests; new extensions should declare 1. */
  contractVersion?: number
  key: `${string}.${string}`
  version: SemVer
  family: ExtensionFamily
  compatibleCore: SemVerRange
  compatibleSchema: SemVerRange
  dependencies: readonly `${string}.${string}`[]
  conflicts: readonly `${string}.${string}`[]
  /**
   * Capabilities this extension EXPOSES to the host and other
   * extensions. Exposure lives here and only here: readiness gates
   * (A09 commerce checkout) read `provides` through
   * `lifecycle.capabilities()`, which publishes this list for an
   * effectively-enabled extension and nothing otherwise.
   */
  provides: readonly CapabilityKey[]
  /**
   * Capabilities this extension CONSUMES — host or peer capabilities
   * it depends on being provided. Declaring a capability here does
   * not expose it: a checkout capability named only in `requires`
   * leaves the plugin's offers not-ready (A08-fix ruling, B06-rerun
   * F-03).
   */
  requires: readonly CapabilityKey[]
  permissions: readonly string[]
  configSchema: { version: number; jsonSchema: Record<string, unknown> }
  migrations: { owner: string; versions: readonly string[] }
  failureMode: 'fail-closed' | 'degraded' | 'disabled'
  dataOwner: string
  exportOwner: string
  retention: 'shared-policy-required' | 'module-owned'
  uninstall: 'retain' | 'archive' | 'export' | 'delete-confirmed'
  budget: ResourceBudget
}
export type ProviderContract = ExtensionManifest & {
  family: 'provider'
  group: ConnectionGroup
  contractVersion: number
  authorization: { modes: readonly string[]; minimumScopes: readonly string[] }
  rateLimits: {
    requestsPerMinute?: number
    retryAfterHeader?: string
    idempotency: 'required' | 'supported' | 'none'
  }
  ownership: { canonicalData: 'renegade'; remoteData: 'provider'; portability: string }
  disconnect: { revokeRemote: boolean; preserveCanonicalData: boolean; callbackOwner: string }
}
export type ConnectionRecord = ConnectionScope & {
  id: string
  providerKey: string
  externalAccountId: string
  label: string
  status:
    | 'configured'
    | 'authorizing'
    | 'active'
    | 'expired'
    | 'revoked'
    | 'invalid'
    | 'degraded'
    | 'disabled'
    | 'disconnected'
  encryptedSecretRef: string | null
  scopes: readonly string[]
  expiresAt: Iso8601Instant | null
  refreshMetadata: Record<string, unknown> | null
  capabilities: readonly Capability[]
  lastHealthCheckAt: Iso8601Instant | null
  lastError: NormalizedProviderError | null
  auditEventIds: readonly string[]
}
export type NormalizedProviderError = {
  code:
    | 'unauthorized'
    | 'expired_credentials'
    | 'rate_limited'
    | 'transient'
    | 'invalid_request'
    | 'unavailable'
    | 'revoked'
  message: string
  retryable: boolean
  retryAfterSeconds?: number
}
/** Typed outcome of a provider execute() call: a receipt, never an echo of caller payload. */
export type ProviderReceipt = {
  providerRef: string
  status: string
  observedAt: Iso8601Instant
  rawStatus?: string
}
/** A trusted adapter could not make a fresh observation without violating its
 * cache policy. This is neither provider failure nor a new health receipt. */
export class ProviderVerificationDeferred extends Error {
  constructor() {
    super('Fresh provider verification is unavailable during the cache window.')
    this.name = 'ProviderVerificationDeferred'
  }
}

export type ProviderAdapter = {
  contract: ProviderContract
  test(connection: ConnectionRecord): Promise<{ capabilities: readonly Capability[] }>
  execute(
    input: { capability: CapabilityKey; payload: Record<string, unknown>; idempotencyKey: string },
    connection: ConnectionRecord,
  ): Promise<ProviderReceipt>
  revoke?(connection: ConnectionRecord): Promise<void>
}

const CREDENTIAL_ERROR_PATTERN =
  /(credential|unauthori[sz]ed|invalid[_ ]?(api[_ ]?key|token)|api[_ ]?key|expired|revoked|\b401\b|\b403\b)/i
export function isCredentialProviderError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code ?? '')
    if (code === 'expired_credentials' || code === 'unauthorized' || code === 'revoked') return true
  }
  return CREDENTIAL_ERROR_PATTERN.test(error instanceof Error ? error.message : String(error))
}
/**
 * Maps any raw adapter throw onto the canonical provider error shape.
 * Only recognizable credential failures keep a credential code; every other
 * failure is a retryable 'unavailable' — an outage is not an expired login.
 */
export function normalizeProviderError(error: unknown): NormalizedProviderError {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    'message' in error &&
    'retryable' in error
  ) {
    const candidate = error as NormalizedProviderError
    if (
      typeof candidate.message === 'string' &&
      typeof candidate.retryable === 'boolean' &&
      [
        'unauthorized',
        'expired_credentials',
        'rate_limited',
        'transient',
        'invalid_request',
        'unavailable',
        'revoked',
      ].includes(candidate.code)
    )
      return candidate
  }
  const message = (redact(error instanceof Error ? error.message : String(error)) as string).slice(
    0,
    300,
  )
  if (isCredentialProviderError(error))
    return { code: 'expired_credentials', message, retryable: false }
  return { code: 'unavailable', message, retryable: true }
}

export type ToolManifest = {
  name: string
  version: number
  input: Record<string, unknown>
  output: Record<string, unknown>
  permission: string
  dataSensitivity: 'public' | 'member' | 'staff' | 'restricted'
  rateLimit: string
  idempotency: 'required' | 'supported' | 'none'
  approval: 'never' | 'always'
  timeoutMs: number
  audit: 'required'
  rollback: 'none' | 'compensating-action'
  capability?: CapabilityKey
}
export type AgentRun = {
  id: string
  agentId: string
  status: 'running' | 'awaiting-approval' | 'completed' | 'denied' | 'failed' | 'cancelled'
  toolCalls: ToolCall[]
}
export type ToolCall = {
  id: string
  tool: string
  input: Record<string, unknown>
  output?: Record<string, unknown>
  status:
    | 'proposed'
    | 'approved'
    | 'denied'
    | 'completed'
    | 'rate-limited'
    | 'timed-out'
    | 'failed'
    | 'cancelled'
  auditId: string
  idempotencyKey?: string
  /** True when the deadline/abort fired after dispatch: the tool may have
   * acted, so the outcome is unknown and must not be retried blindly. */
  outcomeUnknown?: boolean
}
export type ApprovalRequest = {
  id: string
  toolCallId: string
  reason: string
  status: 'pending' | 'approved' | 'denied'
}
export type ResourceProfile = 'Lean' | 'Standard' | 'Media' | 'Scale'
