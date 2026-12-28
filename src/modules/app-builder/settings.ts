import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { z } from 'zod'
import { APP_PROTOCOL, AppSpecSchema, canonicalAppJSON, type AppSpec } from './contracts'

const editable = AppSpecSchema.shape
export const AppDraftSchema = z.strictObject({
  name: editable.name,
  shortName: editable.shortName,
  locale: editable.locale,
  locales: editable.locales,
  colors: editable.colors,
  androidId: editable.androidId,
  iosId: editable.iosId,
  versionName: editable.versionName,
  versionCode: editable.versionCode,
  features: editable.features,
  navigation: editable.navigation,
  usageDescriptions: editable.usageDescriptions,
  metadata: editable.metadata,
  icon: z.string().uuid(),
  splash: z.string().uuid(),
})
export type AppDraft = z.infer<typeof AppDraftSchema>
export const AppSettingsWriteSchema = z.strictObject({
  audience: z.enum(['reader', 'staff']),
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  idempotencyKey: z.string().uuid(),
  draft: AppDraftSchema,
})
export type AppSettingsWrite = z.infer<typeof AppSettingsWriteSchema>

type Audience = 'reader' | 'staff'
type Query = <T = Record<string, unknown>>(
  sql: string,
  values?: unknown[],
) => Promise<{ rows: T[]; rowCount: number | null }>
export type AppSettingsPool = {
  query: Query
  connect(): Promise<{ query: Query; release(): void }>
}
export type SettingsScope = {
  siteId: string
  actorId: string
  canRead: boolean
  canWrite: boolean
  enabled: boolean
  canonicalOrigin: string | null
}
export type ImageReceipt = {
  mediaId: string
  siteId: string
  sha256: string
  approved: boolean
  exportAllowed: boolean
  mimeType: string
  width: number
  height: number
}
export type ResolveImage = (mediaId: string) => Promise<ImageReceipt | null>

export class AppSettingsError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
const unavailable = () =>
  new AppSettingsError('app:not-found', 404, 'App settings are unavailable.')
const conflict = () =>
  new AppSettingsError(
    'app:conflict',
    409,
    'App settings changed. Reload and review before saving.',
  )
const invalid = (message: string) => new AppSettingsError('app:invalid', 422, message)
const hash = (v: unknown) => createHash('sha256').update(canonicalAppJSON(v)).digest('hex')
const tokenHash = (v: string) => createHash('sha256').update(v).digest('hex')
const requireScope = (scope: SettingsScope, write = false) => {
  if (!scope.enabled || !scope.canRead || (write && !scope.canWrite)) throw unavailable()
}
export function domainProofHost(origin: string | null): string | null {
  if (!origin) return null
  try {
    const url = new URL(origin)
    const host = url.hostname
    if (
      url.protocol !== 'https:' ||
      url.origin !== origin ||
      url.port ||
      isIP(host) ||
      !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:local|localhost|internal|onion|invalid)$/.test(host)
    )
      return null
    return host
  } catch {
    return null
  }
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const luminance = (hex: string) =>
  rgb(hex)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
export const contrastRatio = (left: string, right: string) => {
  const [a, b] = [luminance(left), luminance(right)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}
async function imageFor(
  scope: SettingsScope,
  id: string,
  resolve: ResolveImage,
  role: 'icon' | 'splash',
) {
  const result = await resolve(id)
  if (
    !result ||
    result.mediaId !== id ||
    result.siteId !== scope.siteId ||
    !result.approved ||
    !result.exportAllowed ||
    !/^[a-f0-9]{64}$/.test(result.sha256) ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(result.mimeType) ||
    !Number.isSafeInteger(result.width) ||
    !Number.isSafeInteger(result.height) ||
    result.width < 512 ||
    result.height < 512 ||
    (role === 'icon' && result.width !== result.height)
  ) {
    throw invalid(
      role === 'icon'
        ? 'Choose a square, approved, exportable image of at least 512 px.'
        : 'Choose an approved, exportable splash image of at least 512 px.',
    )
  }
  return { mediaId: result.mediaId, sha256: result.sha256 }
}
export async function validateSettingsDraft(
  scope: SettingsScope,
  data: AppSettingsWrite,
  appId: string,
  revision: number,
  resolve: ResolveImage,
): Promise<AppSpec> {
  requireScope(scope, true)
  if (!scope.canonicalOrigin || !domainProofHost(scope.canonicalOrigin))
    throw invalid('Configure a unique canonical HTTPS domain before saving.')
  if (contrastRatio(data.draft.colors.foreground, data.draft.colors.background) < 4.5)
    throw invalid('Choose text and background colors with at least 4.5:1 contrast.')
  const [icon, splash] = await Promise.all([
    imageFor(scope, data.draft.icon, resolve, 'icon'),
    imageFor(scope, data.draft.splash, resolve, 'splash'),
  ])
  const result = AppSpecSchema.safeParse({
    ...data.draft,
    protocol: APP_PROTOCOL,
    siteId: scope.siteId,
    appId,
    audience: data.audience,
    origin: scope.canonicalOrigin,
    revision,
    icon,
    splash,
  })
  if (!result.success)
    throw invalid('Review the application identity, enabled features, language and listing fields.')
  return result.data
}
type StoredApp = {
  app_id: string
  audience: Audience
  latest_revision: number
  android_id: string | null
  ios_id: string | null
  version_code: number
}
type StoredRevision = { spec: unknown; spec_digest: string; request_digest: string }
export type AppSettingsView = {
  appId: string | null
  revision: number
  spec: AppSpec | null
  digest: string | null
  domainStatus: 'unconfigured' | 'unverified' | 'verified'
  buildStatus: 'unconfigured'
}
async function domainStatus(db: { query: Query }, scope: SettingsScope, now: Date) {
  if (!scope.canonicalOrigin || !domainProofHost(scope.canonicalOrigin))
    return 'unconfigured' as const
  const found = await db.query<{ verified_until: Date }>(
    'SELECT verified_until FROM app_builder_domain_proofs WHERE site_id=$1 AND origin=$2 AND verified_until>$3',
    [scope.siteId, scope.canonicalOrigin, now],
  )
  return found.rows.length ? ('verified' as const) : ('unverified' as const)
}
export async function readAppSettings(
  pool: AppSettingsPool,
  scope: SettingsScope,
  audience: Audience,
  now = new Date(),
): Promise<AppSettingsView> {
  requireScope(scope)
  const row = (
    await pool.query<StoredApp & { spec: unknown; spec_digest: string | null }>(
      'SELECT a.*,r.spec,r.spec_digest FROM app_builder_apps a LEFT JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.audience=$2',
      [scope.siteId, audience],
    )
  ).rows[0]
  const domain = await domainStatus(pool, scope, now)
  if (!row)
    return {
      appId: null,
      revision: 0,
      spec: null,
      digest: null,
      domainStatus: domain,
      buildStatus: 'unconfigured',
    }
  const spec = AppSpecSchema.parse(row.spec)
  if (
    spec.siteId !== scope.siteId ||
    spec.appId !== row.app_id ||
    spec.audience !== audience ||
    hash(spec) !== row.spec_digest
  )
    throw invalid('Stored app revision needs recovery.')
  return {
    appId: row.app_id,
    revision: row.latest_revision,
    spec,
    digest: row.spec_digest,
    domainStatus: domain,
    buildStatus: 'unconfigured',
  }
}
/** Serialize site and audience app creation; revisions are append-only with exact retry. */
export async function saveAppSettings(
  pool: AppSettingsPool,
  scope: SettingsScope,
  input: unknown,
  resolve: ResolveImage,
  reauthorize: () => Promise<SettingsScope>,
): Promise<AppSettingsView> {
  requireScope(scope, true)
  const parsed = AppSettingsWriteSchema.safeParse(input)
  if (!parsed.success) throw invalid('Invalid app draft or revision.')
  const data = parsed.data,
    requestDigest = hash(data)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const locked = (
      await client.query<{ id: string }>('SELECT id FROM sites WHERE id=$1 FOR UPDATE', [
        scope.siteId,
      ])
    ).rows[0]
    if (!locked) throw unavailable()
    const authority = await reauthorize()
    requireScope(authority, true)
    if (
      authority.siteId !== scope.siteId ||
      authority.actorId !== scope.actorId ||
      authority.canonicalOrigin !== scope.canonicalOrigin
    )
      throw unavailable()
    const current = (
      await client.query<StoredApp>(
        'SELECT * FROM app_builder_apps WHERE site_id=$1 AND audience=$2 FOR UPDATE',
        [scope.siteId, data.audience],
      )
    ).rows[0]
    if (current) {
      const previous = (
        await client.query<StoredRevision>(
          'SELECT spec,spec_digest,request_digest FROM app_builder_revisions WHERE site_id=$1 AND app_id=$2 AND idempotency_key=$3 AND actor_id=$4',
          [scope.siteId, current.app_id, data.idempotencyKey, scope.actorId],
        )
      ).rows[0]
      if (previous) {
        if (previous.request_digest !== requestDigest) throw conflict()
        const spec = AppSpecSchema.parse(previous.spec)
        if (
          spec.origin !== authority.canonicalOrigin ||
          spec.appId !== current.app_id ||
          hash(spec) !== previous.spec_digest
        )
          throw conflict()
        const validated = await validateSettingsDraft(
          authority,
          data,
          current.app_id,
          spec.revision,
          resolve,
        )
        if (hash(validated) !== previous.spec_digest) throw conflict()
        // Return original authorized receipt, not a newer revision. Callers reload for current state.
        const domain = await domainStatus(client, authority, new Date())
        await client.query('COMMIT')
        return {
          appId: current.app_id,
          revision: spec.revision,
          spec,
          digest: previous.spec_digest,
          domainStatus: domain,
          buildStatus: 'unconfigured',
        }
      }
    }
    if ((current?.latest_revision ?? 0) !== data.expectedRevision) throw conflict()
    const appId = current?.app_id ?? randomUUID(),
      next = (current?.latest_revision ?? 0) + 1
    const spec = await validateSettingsDraft(authority, data, appId, next, resolve)
    if (
      current &&
      ((current.android_id && current.android_id !== spec.androidId) ||
        (current.ios_id && current.ios_id !== spec.iosId) ||
        spec.versionCode < current.version_code)
    )
      throw invalid(
        'Published application identifiers are immutable and the version code cannot decrease.',
      )
    const after = await reauthorize()
    requireScope(after, true)
    if (
      after.siteId !== authority.siteId ||
      after.actorId !== authority.actorId ||
      after.canonicalOrigin !== authority.canonicalOrigin
    )
      throw unavailable()
    const digest = hash(spec)
    if (!current)
      await client.query(
        'INSERT INTO app_builder_apps(site_id,app_id,audience,latest_revision,android_id,ios_id,version_code) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          scope.siteId,
          appId,
          data.audience,
          next,
          spec.androidId ?? null,
          spec.iosId ?? null,
          spec.versionCode,
        ],
      )
    else
      await client.query(
        'UPDATE app_builder_apps SET latest_revision=$3,android_id=$4,ios_id=$5,version_code=$6 WHERE site_id=$1 AND app_id=$2',
        [scope.siteId, appId, next, spec.androidId ?? null, spec.iosId ?? null, spec.versionCode],
      )
    await client.query(
      'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,idempotency_key,request_digest,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        scope.siteId,
        appId,
        next,
        JSON.stringify(spec),
        digest,
        data.idempotencyKey,
        requestDigest,
        scope.actorId,
      ],
    )
    const domain = await domainStatus(client, authority, new Date())
    await client.query('COMMIT')
    return {
      appId,
      revision: next,
      spec,
      digest,
      domainStatus: domain,
      buildStatus: 'unconfigured',
    }
  } catch (error) {
    await client.query('ROLLBACK')
    if (typeof error === 'object' && error && 'code' in error && error.code === '23505')
      throw conflict()
    throw error
  } finally {
    client.release()
  }
}
/** A challenge is random, bounded and tied to the authoritative canonical origin. */
export async function issueAppDomainChallenge(
  pool: AppSettingsPool,
  scope: SettingsScope,
  now = new Date(),
) {
  requireScope(scope, true)
  const host = domainProofHost(scope.canonicalOrigin)
  if (!host) throw invalid('Configure a unique canonical HTTPS domain first.')
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  await pool.query(
    'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,NULL) ON CONFLICT(site_id,origin) DO UPDATE SET challenge_hash=EXCLUDED.challenge_hash,challenge_expires=EXCLUDED.challenge_expires,verified_until=NULL',
    [scope.siteId, scope.canonicalOrigin, tokenHash(token), expiresAt],
  )
  return {
    record: '_renegade-app.' + host,
    value: 'renegade-app-proof=' + token,
    expiresAt: expiresAt.toISOString(),
  }
}
export async function verifyAppDomainChallenge(
  pool: AppSettingsPool,
  scope: SettingsScope,
  resolveTxt: (name: string) => Promise<string[][]>,
  reauthorize: () => Promise<SettingsScope>,
  now = new Date(),
): Promise<boolean> {
  requireScope(scope, true)
  const host = domainProofHost(scope.canonicalOrigin)
  if (!host) throw invalid('Configure a unique canonical HTTPS domain first.')
  const proof = (
    await pool.query<{ challenge_hash: string }>(
      'SELECT challenge_hash FROM app_builder_domain_proofs WHERE site_id=$1 AND origin=$2 AND challenge_expires>$3',
      [scope.siteId, scope.canonicalOrigin, now],
    )
  ).rows[0]
  if (!proof) return false
  const records = await resolveTxt('_renegade-app.' + host)
  if (
    !records.slice(0, 100).some((parts) => {
      const value = parts.join('')
      const prefix = 'renegade-app-proof='
      return (
        value.length === prefix.length + 43 &&
        value.startsWith(prefix) &&
        tokenHash(value.slice(prefix.length)) === proof.challenge_hash
      )
    })
  )
    return false
  const after = await reauthorize()
  requireScope(after, true)
  if (
    after.canonicalOrigin !== scope.canonicalOrigin ||
    after.siteId !== scope.siteId ||
    after.actorId !== scope.actorId
  )
    return false
  const expiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const updated = await pool.query(
    'UPDATE app_builder_domain_proofs SET verified_until=$4,challenge_expires=$3 WHERE site_id=$1 AND origin=$2 AND challenge_expires>$3 AND challenge_hash=$5',
    [scope.siteId, scope.canonicalOrigin, now, expiry, proof.challenge_hash],
  )
  return updated.rowCount === 1
}

/** One-use, five-minute paired preview; does not authorize device access or a build. */
export async function issuePreviewPair(
  pool: AppSettingsPool,
  scope: SettingsScope,
  audience: Audience,
  now = new Date(),
) {
  requireScope(scope, true)
  const current = await readAppSettings(pool, scope, audience, now)
  if (!current.spec || !current.digest || current.spec.origin !== scope.canonicalOrigin)
    throw conflict()
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000)
  // One active preview code per actor/app. Serialize issuance against app edits
  // and concurrent requests; each new code revokes the previous code.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const locked = (
      await client.query<{ latest_revision: number }>(
        'SELECT latest_revision FROM app_builder_apps WHERE site_id=$1 AND app_id=$2 FOR UPDATE',
        [scope.siteId, current.appId],
      )
    ).rows[0]
    if (!locked || locked.latest_revision !== current.revision) throw conflict()
    await client.query(
      'DELETE FROM app_builder_preview_pairs WHERE site_id=$1 AND actor_id=$2 AND app_id=$3',
      [scope.siteId, scope.actorId, current.appId],
    )
    await client.query(
      'INSERT INTO app_builder_preview_pairs(site_id,app_id,revision,actor_id,origin,token_hash,spec_digest,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        scope.siteId,
        current.appId,
        current.revision,
        scope.actorId,
        current.spec.origin,
        tokenHash(token),
        current.digest,
        expiresAt,
      ],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return { token, expiresAt: expiresAt.toISOString(), revision: current.revision }
}
export async function redeemPreviewPair(
  pool: AppSettingsPool,
  scope: SettingsScope,
  token: unknown,
  now = new Date(),
): Promise<{ spec: AppSpec; digest: string; simulation: true } | null> {
  requireScope(scope)
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !scope.canonicalOrigin)
    return null
  const receipt = (
    await pool.query<{ app_id: string; revision: number; spec_digest: string }>(
      `UPDATE app_builder_preview_pairs p SET consumed_at=$5 FROM app_builder_apps a
      WHERE p.site_id=$1 AND p.actor_id=$2 AND p.origin=$3 AND p.token_hash=$4
        AND p.expires_at>$5 AND p.consumed_at IS NULL
        AND a.site_id=p.site_id AND a.app_id=p.app_id AND a.latest_revision=p.revision
      RETURNING p.app_id,p.revision,p.spec_digest`,
      [scope.siteId, scope.actorId, scope.canonicalOrigin, tokenHash(token), now],
    )
  ).rows[0]
  if (!receipt) return null
  const stored = (
    await pool.query<{ spec: unknown; spec_digest: string }>(
      'SELECT spec,spec_digest FROM app_builder_revisions WHERE site_id=$1 AND app_id=$2 AND revision=$3',
      [scope.siteId, receipt.app_id, receipt.revision],
    )
  ).rows[0]
  if (!stored || stored.spec_digest !== receipt.spec_digest) return null
  const spec = AppSpecSchema.parse(stored.spec)
  if (
    hash(spec) !== receipt.spec_digest ||
    spec.siteId !== scope.siteId ||
    spec.origin !== scope.canonicalOrigin
  )
    return null
  return { spec, digest: receipt.spec_digest, simulation: true }
}
