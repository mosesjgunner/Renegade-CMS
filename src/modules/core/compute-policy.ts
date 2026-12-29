/**
 * CARP-01 — common execution contract, plan selection and migration boundary.
 *
 * Implements CARP-ADR-01 (ratified by the owner, Dec 29 2026; text in
 * docs/carp/evidence/CARP-00/RESULT.md §6) as a small, pure, reusable
 * selection / fingerprinting layer.
 *
 * Design constraints (from the ADR and the CARP-01 pack):
 * - PURE LEAF: no imports at all — no node builtins, no server-only modules,
 *   no Payload. Safe to import from browser bundles and from any domain.
 * - NO new queue, NO new draft format, NO schema change. WorkSpec / Decision /
 *   Receipt attach to existing domain job and provenance records (media
 *   recipes, media variant recipes, canonical v2 video projects, podcast EDL,
 *   graphic documents) by reference: ids, digests and versions only.
 * - Three separate axes, never conflated:
 *     1. deployment profile (Lean | Standard | Media | Scale) — where the
 *        install runs; changing it changes no site schema and no policy.
 *     2. module activation (module registry) — which features exist.
 *     3. execution selection (this file) — where one unit of work runs.
 * - Opt-in first: the default resolved policy is DISABLED. With the policy
 *   disabled (or a user/site not opted in) selection returns the legacy
 *   server path, so current installations behave exactly as before CARP.
 * - Browser capability hints never authorize anything. Client execution
 *   requires a server-verified authorization fact supplied by the caller.
 * - No automatic upload of private media, ever. A server decision for a
 *   local-only source requires an explicit upload consent fact.
 * - No silent quality downgrade: the recipe (including explicit quality)
 *   is fingerprinted as given and carried through the decision unchanged.
 * - No numeric throughput promises: cost heuristics are versioned
 *   (`COST_HEURISTIC_VERSION`) and unknown inputs yield unknown estimates
 *   with, at most, a bound from the recipe / budget caps.
 */

// ---------------------------------------------------------------------------
// Versioned policy settings
// ---------------------------------------------------------------------------

export const COMPUTE_POLICY_VERSION = 1 as const
export const COST_HEURISTIC_VERSION = 'carp-cost-v1' as const
export const WORK_SPEC_VERSION = 1 as const
export const DECISION_VERSION = 1 as const
export const RECEIPT_VERSION = 1 as const

export type ComputePolicyMode = 'client-preferred' | 'adaptive' | 'server-preferred'

/** Deployment profile axis (mirrors ResourceProfile in extensions/contracts
 * and DEPLOYMENT_PROFILE in core/config). Kept as a local string union so
 * this leaf stays import-free; the values are the existing ones. */
export type DeploymentProfileName = 'Lean' | 'Standard' | 'Media' | 'Scale'

export type ComputePolicySettings = {
  version: typeof COMPUTE_POLICY_VERSION
  /** Master flag. False (the default) = pre-CARP behavior, exactly. */
  enabled: boolean
  mode: ComputePolicyMode
  /** Remux/streamcopy may be selected when strictly eligible. */
  allowRemux: boolean
  /** Admitted server workers may be selected (subject to CARP-02 admission). */
  allowServerQueue: boolean
  /** Always false. Present so a stored `true` is visibly refused by the
   * resolver instead of silently honored. */
  automaticUpload: false
}

export const DEFAULT_COMPUTE_POLICY: ComputePolicySettings = Object.freeze({
  version: COMPUTE_POLICY_VERSION,
  enabled: false,
  mode: 'server-preferred',
  allowRemux: true,
  allowServerQueue: true,
  automaticUpload: false as const,
})

export type ResolvedComputePolicy = {
  settings: ComputePolicySettings
  source: 'default' | 'provided'
  warnings: readonly string[]
}

const MODES: readonly string[] = ['client-preferred', 'adaptive', 'server-preferred']

/**
 * Resolve a versioned policy value from an existing settings record (a plain
 * object from any existing JSON/config surface) or from nothing.
 * Backwards compatible: missing, partial, malformed or future-versioned
 * input resolves to the disabled default plus warnings — never to an
 * enabled policy, and never throws.
 */
export function resolveComputePolicy(raw?: unknown): ResolvedComputePolicy {
  if (raw === undefined || raw === null)
    return { settings: DEFAULT_COMPUTE_POLICY, source: 'default', warnings: [] }
  if (typeof raw !== 'object' || Array.isArray(raw))
    return {
      settings: DEFAULT_COMPUTE_POLICY,
      source: 'default',
      warnings: ['compute_policy_not_an_object'],
    }
  const record = raw as Record<string, unknown>
  const warnings: string[] = []
  if (record.version !== undefined && record.version !== COMPUTE_POLICY_VERSION) {
    warnings.push('compute_policy_version_unsupported')
    return { settings: DEFAULT_COMPUTE_POLICY, source: 'default', warnings }
  }
  const mode =
    typeof record.mode === 'string' && MODES.includes(record.mode)
      ? (record.mode as ComputePolicyMode)
      : DEFAULT_COMPUTE_POLICY.mode
  if (record.mode !== undefined && mode !== record.mode)
    warnings.push('compute_policy_mode_invalid')
  if (record.automaticUpload === true) warnings.push('compute_policy_automatic_upload_refused')
  return {
    settings: {
      version: COMPUTE_POLICY_VERSION,
      enabled: record.enabled === true,
      mode,
      allowRemux: record.allowRemux !== false,
      allowServerQueue: record.allowServerQueue !== false,
      automaticUpload: false,
    },
    source: 'provided',
    warnings,
  }
}

/** Resolve the policy from an env-like record (existing profile config
 * surface). DEPLOYMENT_PROFILE is deliberately NOT read here: deployment
 * profile and execution selection are separate axes. */
export function resolveComputePolicyFromEnv(
  env: Record<string, string | undefined>,
): ResolvedComputePolicy {
  const hasAny = env.CARP_COMPUTE_ENABLED !== undefined || env.CARP_COMPUTE_MODE !== undefined
  if (!hasAny) return { settings: DEFAULT_COMPUTE_POLICY, source: 'default', warnings: [] }
  return resolveComputePolicy({
    version: COMPUTE_POLICY_VERSION,
    enabled: env.CARP_COMPUTE_ENABLED === 'true',
    mode: env.CARP_COMPUTE_MODE,
  })
}

// ---------------------------------------------------------------------------
// Canonical fingerprinting (deterministic, order-independent)
// ---------------------------------------------------------------------------

/** Sorted-key canonical JSON. Same contract as core/canonical.ts, re-derived
 * here so this leaf stays import-free and browser-safe. */
export function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Pure-TypeScript SHA-256 (no node:crypto) so fingerprints are identical in
// server and browser bundles. Verified against the standard test vectors in
// tests/unit/carp01-compute-policy.test.ts.
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const

export function sha256Hex(input: string): string {
  const bytes: number[] = []
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i)
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i)
      code = 0x10000 + ((code - 0xd800) * 0x400 + (next - 0xdc00))
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    } else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
  }
  const bitLength = bytes.length * 8
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  // 64-bit length; inputs here are far below 2^32 bits.
  bytes.push(0, 0, 0, 0)
  bytes.push(
    (bitLength >>> 24) & 0xff,
    (bitLength >>> 16) & 0xff,
    (bitLength >>> 8) & 0xff,
    bitLength & 0xff,
  )
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a
  let h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19
  const w = new Array<number>(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let block = 0; block < bytes.length; block += 64) {
    for (let t = 0; t < 16; t++) {
      const i = block + t * 4
      w[t] =
        ((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) >>> 0
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15]!, 7) ^ rotr(w[t - 15]!, 18) ^ (w[t - 15]! >>> 3)
      const s1 = rotr(w[t - 2]!, 17) ^ rotr(w[t - 2]!, 19) ^ (w[t - 2]! >>> 10)
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) >>> 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7
    for (let t = 0; t < 64; t++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + ch + SHA256_K[t]! + w[t]!) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('')
}

// ---------------------------------------------------------------------------
// WorkSpec / Decision / Receipt (ADR §6.3)
// ---------------------------------------------------------------------------

export type ExecutionTarget =
  | 'existing-artifact'
  | 'remux'
  | 'client'
  | 'server-light'
  | 'server-queued'
  | 'none'

export type WorkSpec = {
  specVersion: typeof WORK_SPEC_VERSION
  /** Domain operation key, e.g. 'media.video-process', 'media.variant-generate',
   * 'podcast.render', 'graphics.render', 'creator-studio.export'. */
  operation: string
  siteId: string
  projectId?: string
  revision?: string
  source: {
    /** Authoritative digest from the domain record, e.g. 'sha256:…'. */
    digest: string
    bytes?: number
    durationSeconds?: number
    width?: number
    height?: number
    frames?: number
    channels?: number
    /** Source exists only on the creator's device. */
    localOnly?: boolean
  }
  recipe: {
    /** Existing recipe/document id: media recipe key, variant recipe key,
     * canonical v2 video project id, podcast EDL id, graphic document id. */
    id: string
    version: number
    /** Normalized recipe parameters, INCLUDING explicit quality. Canonical
     * key order does not matter; values do. Never mutated by selection. */
    normalized: Record<string, unknown>
    outputProfile: string
  }
  engineVersion?: string
  /** Work that is server-authoritative or autonomous: never client. */
  serverOnly?: boolean
  /** Work that must finish with the browser closed / on a schedule. */
  requiresAlwaysOn?: boolean
  explicitTarget?: 'client' | 'server' | 'remux' | 'reuse'
  /** Force a fresh execution: skips reuse and remux. */
  force?: boolean
  cancelled?: boolean
  attempt: { attemptId: string; fencingToken?: string }
  budgetHints?: {
    maxOutputBytes?: number
    maxCpuMs?: number
    maxRamBytes?: number
    maxTempBytes?: number
    /** Hard recipe caps used to bound otherwise-unknown estimates. */
    capBytes?: number
    capDurationSeconds?: number
  }
}

/** Tenant-scoped fingerprint: source digest + recipe id/version + normalized
 * recipe + output profile + engine version + site. Two sites with identical
 * inputs NEVER share a fingerprint. */
export function computeWorkFingerprint(spec: WorkSpec): string {
  return sha256Hex(
    canonicalStringify({
      specVersion: spec.specVersion,
      siteId: spec.siteId,
      sourceDigest: spec.source.digest,
      recipeId: spec.recipe.id,
      recipeVersion: spec.recipe.version,
      normalizedRecipe: spec.recipe.normalized,
      outputProfile: spec.recipe.outputProfile,
      engineVersion: spec.engineVersion ?? null,
    }),
  )
}

export type CostVector = {
  heuristicVersion: typeof COST_HEURISTIC_VERSION
  bytes: number | null
  durationSeconds: number | null
  frames: number | null
  pixels: number | null
  channels: number | null
  storageBytes: number | null
  tempBytes: number | null
  estimatedCpuMs: number | null
  estimatedRamBytes: number | null
  /** 'measured' is reserved for caller-supplied measured values; this pure
   * estimator only ever returns 'heuristic' or 'unknown'. */
  confidence: 'heuristic' | 'unknown'
  /** True when every unknown is bounded by a recipe/budget cap. */
  bounded: boolean
  upperBoundBytes: number | null
  upperBoundDurationSeconds: number | null
}

export function estimateCost(spec: WorkSpec): CostVector {
  const { source, budgetHints } = spec
  const pixels =
    source.width !== undefined && source.height !== undefined ? source.width * source.height : null
  const frames =
    source.frames ??
    (source.durationSeconds !== undefined ? Math.round(source.durationSeconds * 30) : null)
  const framesAreAssumed = source.frames === undefined && frames !== null
  // Versioned heuristic (carp-cost-v1): a full decode+encode pass is assumed
  // at ~1.5 ms of CPU per kilopixel-frame. This is a planning hint only —
  // never a throughput promise — and is unknown whenever pixels or frames
  // are unknown.
  const estimatedCpuMs =
    pixels !== null && frames !== null ? Math.round((pixels / 1000) * frames * 1.5) : null
  const known =
    source.bytes !== undefined && pixels !== null && frames !== null && !framesAreAssumed
  return {
    heuristicVersion: COST_HEURISTIC_VERSION,
    bytes: source.bytes ?? null,
    durationSeconds: source.durationSeconds ?? null,
    frames,
    pixels,
    channels: source.channels ?? null,
    storageBytes: source.bytes ?? null,
    tempBytes: source.bytes !== undefined ? source.bytes * 2 : null,
    estimatedCpuMs,
    estimatedRamBytes: pixels !== null ? pixels * 4 * 2 : null,
    confidence: known ? 'heuristic' : 'unknown',
    bounded:
      (source.bytes !== undefined || budgetHints?.capBytes !== undefined) &&
      (source.durationSeconds !== undefined || budgetHints?.capDurationSeconds !== undefined),
    upperBoundBytes: budgetHints?.capBytes ?? source.bytes ?? null,
    upperBoundDurationSeconds: budgetHints?.capDurationSeconds ?? source.durationSeconds ?? null,
  }
}

// ---------------------------------------------------------------------------
// Deterministic selection
// ---------------------------------------------------------------------------

/** Authoritative facts supplied by server/domain records. Browser-originated
 * values may appear ONLY in `client.capabilityHint`; they never authorize. */
export type SelectionContext = {
  siteId: string
  deploymentProfile: DeploymentProfileName
  /** Per-site/user opt-in fact (existing installation default: false). */
  optedIn: boolean
  existingArtifact?: {
    present: boolean
    verified: boolean
    fingerprint: string
    siteId: string
    /** False when the stored output is stale relative to its dependencies. */
    fresh: boolean
    outputValid: boolean
  }
  remux?: { eligible: boolean }
  client?: {
    present: boolean
    hasSource: boolean
    /** Untrusted browser hint. Insufficient on its own. */
    capabilityHint: boolean
    /** Server-verified compatibility for this exact recipe/profile. */
    verifiedCompatible: boolean
    /** Server-side authorization result for this actor/work. */
    authorized: boolean
  }
  serverWorker?: { present: boolean; healthy: boolean; admitted: boolean }
  serverEnabled: boolean
  offline: boolean
  /** Explicit consent to upload a local-only source. Absent = refused. */
  uploadConsent?: boolean
}

export type Decision = {
  decisionVersion: typeof DECISION_VERSION
  fingerprint: string
  executor: ExecutionTarget
  outcome: 'selected' | 'deferred' | 'rejected'
  reasonCodes: readonly string[]
  /** Useful alternatives when deferred/rejected, in preference order. */
  alternatives: readonly ExecutionTarget[]
  cost: CostVector
  /** True when this is exactly the pre-CARP path (flag off / not opted in). */
  legacy: boolean
  /** The recipe as selected — explicit quality preserved, never downgraded. */
  recipeId: string
  recipeVersion: number
  outputProfile: string
  normalizedRecipe: Record<string, unknown>
  attemptId: string
  fencingToken: string | null
  /** Human-readable, secret-free explanation. */
  explanation: string
}

export type Receipt = {
  receiptVersion: typeof RECEIPT_VERSION
  fingerprint: string
  siteId: string
  operation: string
  executor: ExecutionTarget
  outcome: 'selected' | 'deferred' | 'rejected'
  reasonCodes: readonly string[]
  attemptId: string
  fencingToken: string | null
  verification: {
    status: 'verified' | 'unverified' | 'not-applicable'
    provenance: string | null
  }
  failure: { code: string; reason: string } | null
  cost: CostVector
}

export function makeReceipt(
  spec: WorkSpec,
  decision: Decision,
  verification: Receipt['verification'] = { status: 'not-applicable', provenance: null },
  failure: Receipt['failure'] = null,
): Receipt {
  return {
    receiptVersion: RECEIPT_VERSION,
    fingerprint: decision.fingerprint,
    siteId: spec.siteId,
    operation: spec.operation,
    executor: decision.executor,
    outcome: decision.outcome,
    reasonCodes: decision.reasonCodes,
    attemptId: decision.attemptId,
    fencingToken: decision.fencingToken,
    verification,
    failure,
    cost: decision.cost,
  }
}

export function selectExecution(
  spec: WorkSpec,
  policy: ResolvedComputePolicy,
  context: SelectionContext,
): Decision {
  const fingerprint = computeWorkFingerprint(spec)
  const cost = estimateCost(spec)
  const reasons: string[] = []
  const base = {
    decisionVersion: DECISION_VERSION,
    fingerprint,
    cost,
    recipeId: spec.recipe.id,
    recipeVersion: spec.recipe.version,
    outputProfile: spec.recipe.outputProfile,
    normalizedRecipe: spec.recipe.normalized,
    attemptId: spec.attempt.attemptId,
    fencingToken: spec.attempt.fencingToken ?? null,
  } as const
  const decide = (
    executor: ExecutionTarget,
    outcome: Decision['outcome'],
    alternatives: readonly ExecutionTarget[],
    legacy: boolean,
    explanation: string,
  ): Decision => ({
    ...base,
    executor,
    outcome,
    reasonCodes: [...reasons],
    alternatives,
    legacy,
    explanation,
  })

  // Cancellation wins over everything, including reuse.
  if (spec.cancelled) {
    reasons.push('cancelled')
    return decide('none', 'rejected', [], false, 'Work was cancelled before selection.')
  }

  // Scope invariant: a spec may only be decided inside its own site.
  if (spec.siteId !== context.siteId) {
    reasons.push('site_mismatch')
    return decide('none', 'rejected', [], false, 'WorkSpec site does not match the decision site.')
  }

  const serverOnly = spec.serverOnly === true || spec.requiresAlwaysOn === true
  if (serverOnly) reasons.push('server_only_work')

  const serverAvailable =
    policy.settings.allowServerQueue &&
    context.serverEnabled &&
    context.serverWorker?.present === true &&
    context.serverWorker.healthy &&
    context.serverWorker.admitted &&
    !context.offline
  const serverAlternatives: ExecutionTarget[] = serverAvailable ? ['server-queued'] : []

  // 1. Existing verified matching artifact (already today's dedupe behavior
  //    in the media variant / video workflows, so it precedes the flag gate).
  const artifact = context.existingArtifact
  if (artifact && !spec.force) {
    if (
      artifact.present &&
      artifact.verified &&
      artifact.fresh &&
      artifact.outputValid &&
      artifact.siteId === spec.siteId &&
      artifact.fingerprint === fingerprint
    ) {
      reasons.push('existing_verified_artifact')
      return decide(
        'existing-artifact',
        'selected',
        [],
        false,
        'A verified matching artifact already exists.',
      )
    }
    if (artifact.present && artifact.siteId !== spec.siteId) reasons.push('artifact_site_mismatch')
    else if (artifact.present && !artifact.fresh) reasons.push('stale_artifact')
    else if (artifact.present && artifact.fingerprint !== fingerprint)
      reasons.push('source_or_profile_mismatch')
    else if (artifact.present && !artifact.outputValid) reasons.push('artifact_output_invalid')
    else if (artifact.present && !artifact.verified) reasons.push('artifact_unverified')
  }
  if (spec.force) reasons.push('forced_fresh_execution')

  // Flag gate: policy disabled or not opted in restores current behavior —
  // the legacy server path — regardless of mode, profile or hints.
  if (!policy.settings.enabled || !context.optedIn) {
    reasons.push(policy.settings.enabled ? 'not_opted_in' : 'policy_disabled')
    if (context.serverEnabled && !context.offline && context.serverWorker?.present) {
      return decide(
        'server-queued',
        'selected',
        [],
        true,
        'Compute policy is off for this installation; using the pre-CARP server path.',
      )
    }
    reasons.push('no_server_worker')
    return decide(
      'none',
      'deferred',
      [],
      true,
      'Compute policy is off and no server worker is available; work is deferred on the pre-CARP path.',
    )
  }

  // Explicit target choice is respected; a restricted explicit target is
  // refused with alternatives, never silently rerouted.
  const clientEligible = (): { ok: boolean; why?: string } => {
    if (serverOnly) return { ok: false, why: 'server_only_never_client' }
    if (!context.client?.present) return { ok: false, why: 'no_client_present' }
    if (!context.client.hasSource) return { ok: false, why: 'client_lacks_source' }
    if (!context.client.authorized) return { ok: false, why: 'client_not_authorized' }
    if (!context.client.verifiedCompatible) {
      return {
        ok: false,
        why: context.client.capabilityHint
          ? 'client_capability_unverified_hint_only'
          : 'client_unsupported',
      }
    }
    return { ok: true }
  }
  const remuxEligible = (): boolean =>
    policy.settings.allowRemux && context.remux?.eligible === true && !spec.force

  if (spec.explicitTarget) {
    if (spec.explicitTarget === 'reuse') {
      reasons.push('explicit_target_restricted')
      return decide(
        'none',
        'deferred',
        ['remux', 'client', ...serverAlternatives],
        false,
        'Reuse was requested but no verified matching artifact exists.',
      )
    }
    if (spec.explicitTarget === 'remux') {
      if (remuxEligible() && serverAvailable) {
        reasons.push('explicit_target_remux', 'remux_eligible')
        return decide('remux', 'selected', [], false, 'Explicit remux target is eligible.')
      }
      reasons.push('explicit_target_restricted')
      return decide(
        'none',
        'deferred',
        [...serverAlternatives, 'client'],
        false,
        'Explicit remux target is not eligible or no admitted server worker is available.',
      )
    }
    if (spec.explicitTarget === 'client') {
      const check = clientEligible()
      if (check.ok) {
        reasons.push('explicit_target_client')
        return decide(
          'client',
          'selected',
          [],
          false,
          'Explicit client target is present, authorized and verified compatible.',
        )
      }
      reasons.push('explicit_target_restricted', check.why!)
      return decide(
        'none',
        'deferred',
        serverAlternatives,
        false,
        'Explicit client target is restricted; no silent reroute was made.',
      )
    }
    // explicitTarget === 'server'
    if (spec.source.localOnly && context.uploadConsent !== true) {
      reasons.push('upload_not_authorized')
      return decide(
        'none',
        'deferred',
        ['client'],
        false,
        'Server target for a local-only source requires explicit upload consent, which was not given.',
      )
    }
    if (serverAvailable) {
      reasons.push('explicit_target_server')
      return decide('server-queued', 'selected', [], false, 'Explicit server target selected.')
    }
    reasons.push('no_server_worker')
    return decide(
      'none',
      'deferred',
      ['client'],
      false,
      'Explicit server target is unavailable (worker missing, unhealthy, not admitted, disabled or offline).',
    )
  }

  // 2. Strict remux eligibility (a server-worker technique; needs admission).
  if (remuxEligible()) {
    if (serverAvailable) {
      reasons.push('remux_eligible')
      return decide(
        'remux',
        'selected',
        [],
        false,
        'Source is strictly eligible for streamcopy/remux.',
      )
    }
    reasons.push('remux_eligible_no_server_worker')
  } else if (context.remux?.eligible && spec.force) {
    // forced execution already recorded above
  } else if (policy.settings.allowRemux && context.remux && !context.remux.eligible) {
    reasons.push('remux_ineligible')
  }

  // 3. Compatible present creator (client), when the mode prefers or allows it.
  const modeAllowsClient =
    policy.settings.mode === 'client-preferred' || policy.settings.mode === 'adaptive'
  if (modeAllowsClient) {
    const check = clientEligible()
    if (check.ok) {
      reasons.push('client_preferred_and_capable')
      return decide(
        'client',
        'selected',
        serverAlternatives,
        false,
        'A present, authorized, verified-compatible client is preferred under the active policy mode.',
      )
    }
    reasons.push(check.why!)
  } else {
    reasons.push('mode_server_preferred')
  }

  // 4. Healthy admitted server worker, when allowed.
  if (spec.source.localOnly && context.uploadConsent !== true) {
    reasons.push('upload_not_authorized')
    return decide(
      'none',
      'deferred',
      ['client'],
      false,
      'Source is local-only and no upload consent was given; server execution would require an upload.',
    )
  }
  if (serverAvailable) {
    reasons.push('server_worker_admitted')
    return decide(
      'server-queued',
      'selected',
      [],
      false,
      'A healthy, admitted server worker is available.',
    )
  }
  if (!context.serverEnabled || !policy.settings.allowServerQueue) reasons.push('server_disabled')
  else if (context.offline) reasons.push('offline')
  else if (!context.serverWorker?.present) reasons.push('no_server_worker')
  else if (!context.serverWorker.healthy) reasons.push('server_worker_unhealthy')
  else if (!context.serverWorker.admitted) reasons.push('server_worker_not_admitted')

  // 5. Deferred, with useful alternatives.
  const alternatives: ExecutionTarget[] = []
  if (context.client?.present && !serverOnly) alternatives.push('client')
  if (!context.offline) alternatives.push('server-queued')
  reasons.push('deferred_no_executor')
  return decide(
    'none',
    'deferred',
    alternatives,
    false,
    'No executor is currently available; work is deferred with alternatives.',
  )
}
