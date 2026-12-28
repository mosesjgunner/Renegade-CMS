import { z } from 'zod'

/** APP-PRO v1 wire contract, deliberately independent of Payload, SDKs and jobs. */
export const APP_PROTOCOL = { major: 1, minor: 0 } as const
export const APP_MAX_WIRE_BYTES = 64 * 1024
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const instant = z.iso.datetime({ offset: false })
const locale = z
  .string()
  .min(2)
  .max(35)
  .refine((value) => {
    try {
      return Intl.getCanonicalLocales(value)[0] === value
    } catch {
      return false
    }
  }, 'Canonical BCP 47 locale required')
const text = (max: number) => z.string().trim().min(1).max(max)
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/)
const origin = z
  .string()
  .max(255)
  .refine((value) => {
    try {
      const parsed = new URL(value)
      return (
        parsed.protocol === 'https:' &&
        parsed.origin === value &&
        !parsed.username &&
        !parsed.password
      )
    } catch {
      return false
    }
  }, 'Canonical HTTPS origin required')
const platform = z.enum(['android', 'ios'])
const audience = z.enum(['reader', 'staff'])
const packageId = z
  .string()
  .max(180)
  .regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){1,7}$/)
const protocol = z.strictObject({ major: z.literal(1), minor: z.literal(0) })
const compatible = z.object({ major: z.literal(1), minor: z.number().int().min(0).max(65535) })
const readerFeatures = [
  'articles',
  'podcasts',
  'video',
  'events',
  'community',
  'membership',
  'store',
  'notifications',
] as const
const staffFeatures = [
  'dashboard',
  'drafts',
  'approvals',
  'publishing',
  'moderation',
  'media-upload',
  'job-actions',
] as const
const allFeatures = [...readerFeatures, ...staffFeatures] as const
const feature = z.enum(allFeatures)
export type AppFeature = z.infer<typeof feature>
const featureFor = (kind: 'reader' | 'staff', value: AppFeature): boolean =>
  ([...(kind === 'reader' ? readerFeatures : staffFeatures)] as readonly AppFeature[]).includes(
    value,
  )
const uniqueFeatures = z
  .array(feature)
  .max(allFeatures.length)
  .refine((items) => new Set(items).size === items.length, 'Duplicate feature')
const asset = z.strictObject({ mediaId: id, sha256: digest })
const identity = {
  siteId: id,
  appId: id,
  origin,
  audience,
}
const metadata = z.strictObject({
  supportPath: z
    .string()
    .max(200)
    .regex(/^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/),
  privacyPath: z
    .string()
    .max(200)
    .regex(/^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/),
  ageRating: z.enum(['general', 'teen', 'mature', 'unrated']),
})
const permission = z.enum(['notifications', 'camera', 'microphone', 'photo-library'])
const permissionCopy = z.strictObject({ permission, description: text(240) })
const textPermissions = z.strictObject({ locale, permissions: z.array(permissionCopy).max(4) })
const noDuplicates = <T>(values: readonly T[]) => new Set(values).size === values.length

export const AppSpecSchema = z
  .strictObject({
    protocol,
    ...identity,
    revision,
    name: text(80),
    shortName: text(30),
    locale,
    locales: z.array(locale).min(1).max(20),
    icon: asset,
    splash: asset,
    colors: z.strictObject({ primary: color, background: color, foreground: color }),
    androidId: packageId.optional(),
    iosId: packageId.optional(),
    versionName: z
      .string()
      .max(64)
      .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
    versionCode: revision.max(2_100_000_000),
    features: uniqueFeatures,
    navigation: uniqueFeatures,
    usageDescriptions: z.array(textPermissions).max(20),
    metadata,
  })
  .superRefine((spec, ctx) => {
    const invalid = (message: string, path: (string | number)[]) =>
      ctx.addIssue({ code: 'custom', message, path })
    if (!spec.androidId && !spec.iosId) invalid('Choose a platform', ['androidId'])
    if (!spec.locales.includes(spec.locale) || !noDuplicates(spec.locales))
      invalid('Default/unique locale required', ['locales'])
    if (spec.features.some((value) => !featureFor(spec.audience, value)))
      invalid('Feature is incompatible with audience', ['features'])
    if (spec.navigation.some((value) => !spec.features.includes(value)))
      invalid('Navigation must reference enabled features', ['navigation'])
    if (!noDuplicates(spec.usageDescriptions.map((entry) => entry.locale)))
      invalid('Duplicate locale declaration', ['usageDescriptions'])
    for (const entry of spec.usageDescriptions) {
      if (
        !spec.locales.includes(entry.locale) ||
        !noDuplicates(entry.permissions.map((value) => value.permission))
      )
        invalid('Invalid localized permission declaration', ['usageDescriptions'])
    }
  })
export type AppSpec = z.infer<typeof AppSpecSchema>

/** Readers strip unknown additive response fields; request validators above are strict. */
export const CapabilitiesSchema = z
  .object({
    protocol: compatible,
    ...identity,
    specRevision: revision,
    permissionRevision: revision,
    issuedAt: instant,
    expiresAt: instant,
    features: z
      .array(
        z.object({
          key: feature,
          enabled: z.boolean(),
          reason: z.enum([
            'ready',
            'disabled',
            'unavailable',
            'configuration-required',
            'permission-required',
          ]),
        }),
      )
      .max(allFeatures.length),
  })
  .superRefine((snapshot, ctx) => {
    const keys = snapshot.features.map((entry) => entry.key)
    if (!noDuplicates(keys) || keys.some((key) => !featureFor(snapshot.audience, key)))
      ctx.addIssue({ code: 'custom', message: 'Invalid feature set' })
    if (snapshot.features.some((entry) => entry.enabled !== (entry.reason === 'ready')))
      ctx.addIssue({ code: 'custom', message: 'Contradictory readiness' })
    if (Date.parse(snapshot.expiresAt) <= Date.parse(snapshot.issuedAt))
      ctx.addIssue({ code: 'custom', message: 'Invalid snapshot validity' })
  })
export type Capabilities = z.infer<typeof CapabilitiesSchema>

const buildOutput = z.enum(['apk', 'aab', 'ipa', 'ios-simulator'])
const buildScope = {
  protocol,
  ...identity,
  actorId: id,
  specRevision: revision,
  permissionRevision: revision,
  correlationId: id,
  specDigest: digest,
}
export const BuildIntentSchema = z
  .strictObject({
    ...buildScope,
    target: platform,
    output: buildOutput,
    idempotencyKey: id,
  })
  .refine(
    (value) =>
      value.target === 'android'
        ? ['apk', 'aab'].includes(value.output)
        : ['ipa', 'ios-simulator'].includes(value.output),
    'Platform/output mismatch',
  )
export type BuildIntent = z.infer<typeof BuildIntentSchema>
export const ExecuteSchema = z.strictObject({
  ...buildScope,
  intentId: id,
  intentDigest: digest,
  idempotencyKey: id,
})
export type Execute = z.infer<typeof ExecuteSchema>
const buildState = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled'])
const failureCode = z.enum([
  'unconfigured',
  'unsupported-platform',
  'busy',
  'cancelled',
  'permission-revoked',
  'invalid-input',
  'resource-limit',
  'signing-unavailable',
  'runner-failed',
])
export const AttestationSchema = z
  .object({
    protocol: compatible,
    ...identity,
    jobId: id,
    intentDigest: digest,
    specDigest: digest,
    target: platform,
    output: buildOutput,
    artifactDigest: digest,
    artifactBytes: revision,
    builderVersion: text(64),
    signerFingerprint: digest.optional(),
    completedAt: instant,
  })
  .refine(
    (value) =>
      (value.target === 'android'
        ? ['apk', 'aab'].includes(value.output)
        : ['ipa', 'ios-simulator'].includes(value.output)) &&
      (value.output === 'ios-simulator' || Boolean(value.signerFingerprint)),
    'Artifact format or signer evidence missing',
  )
export type Attestation = z.infer<typeof AttestationSchema>
export const BuildStatusSchema = z
  .object({
    protocol: compatible,
    ...identity,
    jobId: id,
    specRevision: revision,
    state: buildState,
    correlationId: id,
    progress: z.number().int().min(0).max(100),
    updatedAt: instant,
    failureCode: failureCode.optional(),
    attestation: AttestationSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.state === 'succeeded') !== Boolean(value.attestation) ||
      (value.state === 'failed') !== Boolean(value.failureCode) ||
      (value.attestation &&
        (value.attestation.jobId !== value.jobId ||
          value.attestation.siteId !== value.siteId ||
          value.attestation.appId !== value.appId ||
          value.attestation.origin !== value.origin ||
          value.attestation.audience !== value.audience)) ||
      (value.state === 'succeeded' && value.progress !== 100)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid status receipt' })
  })
export type BuildStatus = z.infer<typeof BuildStatusSchema>

const grantActions = z.enum([
  'read',
  'write',
  'approve',
  'publish',
  'moderate',
  'upload',
  'retry',
  'cancel',
])
const actionsByFeature: Record<AppFeature, readonly z.infer<typeof grantActions>[]> = {
  articles: ['read'],
  podcasts: ['read'],
  video: ['read'],
  events: ['read', 'write'],
  community: ['read', 'write'],
  membership: ['read', 'write'],
  store: ['read', 'write'],
  notifications: ['read', 'write'],
  dashboard: ['read'],
  drafts: ['read', 'write'],
  approvals: ['read', 'approve'],
  publishing: ['read', 'publish'],
  moderation: ['read', 'moderate'],
  'media-upload': ['read', 'upload'],
  'job-actions': ['read', 'retry', 'cancel'],
}
export const NativeGrantSchema = z
  .strictObject({
    protocol,
    ...identity,
    actorId: id,
    issuer: origin,
    grantId: id,
    permissionRevision: revision,
    resourceId: id,
    feature,
    action: grantActions,
    issuedAt: instant,
    expiresAt: instant,
    correlationId: id,
  })
  .superRefine((value, ctx) => {
    if (
      value.issuer !== value.origin ||
      !featureFor(value.audience, value.feature) ||
      !actionsByFeature[value.feature].includes(value.action) ||
      Date.parse(value.expiresAt) <= Date.parse(value.issuedAt)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid native grant scope' })
  })
export type NativeGrant = z.infer<typeof NativeGrantSchema>

// Content DTOs are references, not executable routes or HTML. Real data authorization
// remains the domain's responsibility; no client DTO supplies an access decision.
const dtoBase = { protocol: compatible, siteId: id, appId: id, resourceId: id, revision }
const readerDTO = { ...dtoBase, audience: z.literal('reader') }
const staffDTO = { ...dtoBase, audience: z.literal('staff') }
export const FeatureDTOSchema = z.discriminatedUnion('kind', [
  z.object({
    ...readerDTO,
    kind: z.literal('article'),
    title: text(200),
    summary: z.string().max(2000),
  }),
  z.object({
    ...readerDTO,
    kind: z.literal('media'),
    mediaType: z.enum(['podcast', 'video']),
    title: text(200),
    media: asset,
    durationSeconds: z.number().int().min(0).max(86400),
  }),
  z.object({ ...readerDTO, kind: z.literal('event'), title: text(200), startsAt: instant }),
  z.object({
    ...readerDTO,
    kind: z.literal('community-thread'),
    title: text(200),
    excerpt: z.string().max(2000),
  }),
  z.object({
    ...readerDTO,
    kind: z.literal('membership-summary'),
    label: text(120),
    state: z.enum(['active', 'inactive', 'pending']),
  }),
  z.object({
    ...readerDTO,
    kind: z.literal('product-summary'),
    label: text(120),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amountMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
  z.object({
    ...readerDTO,
    kind: z.literal('notification'),
    title: text(200),
    read: z.boolean(),
    occurredAt: instant,
  }),
  z.object({
    ...staffDTO,
    kind: z.literal('staff-task'),
    feature: z.enum(staffFeatures),
    title: text(200),
    status: z.enum(['pending', 'review', 'done']),
  }),
])
export type FeatureDTO = z.infer<typeof FeatureDTOSchema>

export type VerifiedScope = {
  origin: string
  siteId: string
  appId: string
  audience: 'reader' | 'staff'
  actorId: string
  permissionRevision: number
}
export type GrantExpectation = VerifiedScope & {
  resourceId: string
  feature: AppFeature
  action: z.infer<typeof grantActions>
}

/** Apply only after authenticating the server-owned grant and loading current authoritative scope. */
export function validateNativeGrant(
  input: unknown,
  expected: GrantExpectation,
  snapshot: Capabilities,
  now: Date,
): NativeGrant | null {
  if (!Number.isFinite(now.getTime())) return null
  const parsed = NativeGrantSchema.safeParse(input)
  if (!parsed.success) return null
  const grant = parsed.data
  if (
    Object.entries(expected).some(([key, value]) => grant[key as keyof GrantExpectation] !== value)
  )
    return null
  if (
    snapshot.siteId !== expected.siteId ||
    snapshot.appId !== expected.appId ||
    snapshot.origin !== expected.origin ||
    snapshot.audience !== expected.audience ||
    snapshot.permissionRevision !== expected.permissionRevision ||
    now.getTime() < Date.parse(grant.issuedAt) ||
    now.getTime() >= Date.parse(grant.expiresAt) ||
    now.getTime() < Date.parse(snapshot.issuedAt) ||
    now.getTime() >= Date.parse(snapshot.expiresAt) ||
    !snapshot.features.some((entry) => entry.key === grant.feature && entry.enabled)
  )
    return null
  return grant
}

/**
 * Caller supplies a server-derived, authorized scope, canonical AppSpec and its
 * server-computed digest. No access decision or digest is trusted from the client.
 */
export function validateBuildIntent(
  input: unknown,
  expected: VerifiedScope,
  spec: AppSpec,
  specDigest: string,
): BuildIntent | null {
  const result = BuildIntentSchema.safeParse(input)
  if (!result.success) return null
  const intent = result.data
  if (Object.entries(expected).some(([key, value]) => intent[key as keyof VerifiedScope] !== value))
    return null
  if (
    spec.siteId !== expected.siteId ||
    spec.appId !== expected.appId ||
    spec.origin !== expected.origin ||
    spec.audience !== expected.audience ||
    intent.specRevision !== spec.revision ||
    intent.specDigest !== specDigest ||
    (intent.target === 'android' ? !spec.androidId : !spec.iosId)
  )
    return null
  return intent
}

/** A reviewed intent is loaded by the server; a client cannot replace it on execute. */
export function validateExecute(
  input: unknown,
  expected: VerifiedScope,
  intent: BuildIntent,
  verifiedIntentId: string,
  verifiedIntentDigest: string,
): Execute | null {
  const result = ExecuteSchema.safeParse(input)
  if (!result.success) return null
  const value = result.data
  if (
    Object.entries(expected).some(
      ([key, field]) =>
        value[key as keyof VerifiedScope] !== field || intent[key as keyof VerifiedScope] !== field,
    )
  )
    return null
  if (
    value.intentId !== verifiedIntentId ||
    value.intentDigest !== verifiedIntentDigest ||
    value.specDigest !== intent.specDigest ||
    value.specRevision !== intent.specRevision ||
    value.correlationId !== intent.correlationId
  )
    return null
  return value
}

/** Metadata validation only; artifact bytes and signature must still be independently checked. */
export function matchAttestation(
  input: unknown,
  intent: BuildIntent,
  jobId: string,
  verifiedIntentDigest: string,
): Attestation | null {
  const result = AttestationSchema.safeParse(input)
  if (!result.success) return null
  const value = result.data
  if (
    value.jobId !== jobId ||
    value.intentDigest !== verifiedIntentDigest ||
    value.specDigest !== intent.specDigest ||
    value.target !== intent.target ||
    value.output !== intent.output ||
    value.siteId !== intent.siteId ||
    value.appId !== intent.appId ||
    value.origin !== intent.origin ||
    value.audience !== intent.audience
  )
    return null
  return value
}

export type RetryReceipt = VerifiedScope & {
  idempotencyKey: string
  requestDigest: string
  resultRef: string
}
/** Call only after current authorization and revision checks, under the owning transactional lock. */
export function compareAuthorizedRetry(
  expected: VerifiedScope,
  normalizedDigest: string,
  key: string,
  receipt?: RetryReceipt,
):
  | { kind: 'new' }
  | { kind: 'same'; resultRef: string }
  | { kind: 'conflict'; status: 409 }
  | { kind: 'not-found'; status: 404 } {
  if (!receipt) return { kind: 'new' }
  if (
    Object.entries(expected).some(
      ([field, value]) => receipt[field as keyof VerifiedScope] !== value,
    )
  )
    return { kind: 'not-found', status: 404 }
  if (receipt.idempotencyKey !== key || receipt.requestDigest !== normalizedDigest)
    return { kind: 'conflict', status: 409 }
  return { kind: 'same', resultRef: receipt.resultRef }
}

/** Transport limits apply before JSON.parse, not after stripping unsupported fields. */
export function readWire<T>(wire: string, schema: z.ZodType<T>): T {
  if (new TextEncoder().encode(wire).length > APP_MAX_WIRE_BYTES)
    throw new Error('app-wire-too-large')
  return schema.parse(JSON.parse(wire))
}

/** Sorted object keys, preserved array order, finite JSON primitives, no implicit coercion. */
export function canonicalAppJSON(value: unknown): string {
  const encode = (input: unknown, depth: number): string => {
    if (depth > 32) throw new Error('app-canonical-depth')
    if (input === null || typeof input === 'boolean' || typeof input === 'string')
      return JSON.stringify(input)
    if (typeof input === 'number' && Number.isFinite(input)) return JSON.stringify(input)
    if (Array.isArray(input))
      return '[' + Array.from(input, (entry) => encode(entry, depth + 1)).join(',') + ']'
    if (
      typeof input === 'object' &&
      input !== null &&
      [Object.prototype, null].includes(Object.getPrototypeOf(input))
    ) {
      const record = input as Record<string, unknown>
      return (
        '{' +
        Object.keys(record)
          .sort()
          .map((key) => JSON.stringify(key) + ':' + encode(record[key], depth + 1))
          .join(',') +
        '}'
      )
    }
    throw new Error('app-canonical-non-json')
  }
  const result = encode(value, 0)
  if (new TextEncoder().encode(result).length > APP_MAX_WIRE_BYTES)
    throw new Error('app-wire-too-large')
  return result
}
