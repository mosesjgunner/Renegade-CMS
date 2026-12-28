import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppSpecSchema, canonicalAppJSON, type AppSpec } from './contracts'
import { AppSettingsError, type AppSettingsPool } from './settings'

export const SigningProfileWriteFields = {
  channel: z.enum(['android-fixture', 'android-direct', 'play-upload', 'apple-export']),
  expectedProfileRevision: z.number().int().nonnegative(),
  certificateFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  active: z.boolean(),
  idempotencyKey: z.string().uuid(),
}
const inputSchema = z.strictObject(SigningProfileWriteFields)
type Write = z.infer<typeof inputSchema>
type Row = {
  profile_id: string
  revision: number
  app_revision: number
  channel: Write['channel']
  package_id: string
  certificate_fingerprint: string
  active: boolean
  request_digest: string
}
const notFound = () =>
  new AppSettingsError('app-signing:not-found', 404, 'Signing profile unavailable.')
const conflict = () =>
  new AppSettingsError(
    'app-signing:conflict',
    409,
    'Signing profile or app revision changed. Reload and review.',
  )
const invalid = () =>
  new AppSettingsError('app-signing:invalid', 422, 'Signing profile is invalid for this app.')
const hash = (value: unknown) => createHash('sha256').update(canonicalAppJSON(value)).digest('hex')
const view = (row: Row) => ({
  profileId: row.profile_id,
  revision: row.revision,
  appRevision: row.app_revision,
  channel: row.channel,
  packageId: row.package_id,
  certificateFingerprint: row.certificate_fingerprint,
  active: row.active,
  verified: false as const,
})
/** Public identity metadata only. No private key, key path, signer selection, or
 * ability to authorize signing is created here. Certificate rotation needs a
 * separately verified lineage, never simply replacing a fingerprint. */
export async function readSigningProfiles(
  pool: AppSettingsPool,
  spec: AppSpec,
  authorize: () => Promise<boolean>,
) {
  if (!(await authorize())) throw notFound()
  const { rows } = await pool.query<Row>(
    'SELECT DISTINCT ON(channel) * FROM app_builder_signing_profiles WHERE site_id=$1 AND app_id=$2 ORDER BY channel,revision DESC',
    [spec.siteId, spec.appId],
  )
  if (!(await authorize())) throw notFound()
  return { profiles: rows.map(view), signerConfigured: false as const }
}
export async function writeSigningProfile(
  pool: AppSettingsPool,
  spec: AppSpec,
  actorId: string,
  value: unknown,
  authorize: () => Promise<boolean>,
) {
  const parsed = inputSchema.safeParse(value)
  if (!parsed.success) throw invalid()
  const input = parsed.data
  const packageId = input.channel === 'apple-export' ? spec.iosId : spec.androidId
  if (!packageId) throw invalid()
  const requestDigest = hash({ specRevision: spec.revision, packageId, ...input })
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    if (!(await authorize())) throw notFound()
    const current = (
      await db.query<{ spec: unknown; spec_digest: string }>(
        'SELECT r.spec,r.spec_digest FROM app_builder_apps a JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.app_id=$2 AND a.audience=$3 FOR UPDATE OF a',
        [spec.siteId, spec.appId, spec.audience],
      )
    ).rows[0]
    const currentSpec = AppSpecSchema.safeParse(current?.spec)
    if (
      !currentSpec.success ||
      currentSpec.data.revision !== spec.revision ||
      hash(currentSpec.data) !== current.spec_digest ||
      hash(spec) !== current.spec_digest
    )
      throw conflict()
    const retry = (
      await db.query<Row>(
        'SELECT * FROM app_builder_signing_profiles WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND idempotency_key=$4',
        [spec.siteId, spec.appId, actorId, input.idempotencyKey],
      )
    ).rows[0]
    if (retry) {
      if (retry.request_digest !== requestDigest) throw conflict()
      if (!(await authorize())) throw notFound()
      await db.query('COMMIT')
      return { profile: view(retry), signerConfigured: false as const }
    }
    const previous = (
      await db.query<Row>(
        'SELECT * FROM app_builder_signing_profiles WHERE site_id=$1 AND app_id=$2 AND channel=$3 ORDER BY revision DESC LIMIT 1',
        [spec.siteId, spec.appId, input.channel],
      )
    ).rows[0]
    if ((previous?.revision ?? 0) !== input.expectedProfileRevision) throw conflict()
    if (
      previous &&
      (previous.certificate_fingerprint !== input.certificateFingerprint ||
        previous.package_id !== packageId)
    )
      throw conflict()
    if (!previous && !input.active) throw invalid()
    if (!(await authorize())) throw notFound()
    const { rows } = await db.query<Row>(
      'INSERT INTO app_builder_signing_profiles(site_id,app_id,profile_id,channel,revision,app_revision,package_id,certificate_fingerprint,active,actor_id,idempotency_key,request_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
      [
        spec.siteId,
        spec.appId,
        previous?.profile_id ?? randomUUID(),
        input.channel,
        input.expectedProfileRevision + 1,
        spec.revision,
        packageId,
        input.certificateFingerprint,
        input.active,
        actorId,
        input.idempotencyKey,
        requestDigest,
      ],
    )
    await db.query('COMMIT')
    return { profile: view(rows[0]), signerConfigured: false as const }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}
