import { createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import type { ActorBinding } from './native-grants'
import { AppSettingsError, type SettingsScope, type AppSettingsPool } from './settings'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { loadConfig } from '../core/config'

const uuid = z.string().uuid()
export const editorialActions = [
  'read',
  'submit',
  'approve',
  'proposal-read',
  'proposal-decide',
  'publish',
] as const
export type StaffEditorialAction = (typeof editorialActions)[number]
type GrantRow = {
  revision: number
  spec_revision: number
  origin: string
  dashboard: boolean
  moderation: boolean
  media_upload: boolean
  job_actions: ('read' | 'retry' | 'cancel')[]
  editorial_actions: StaffEditorialAction[]
}
const actionFeature = (action: StaffEditorialAction) =>
  action === 'publish'
    ? 'publishing'
    : action === 'approve' || action === 'proposal-decide'
      ? 'approvals'
      : 'drafts'
export const effectiveEditorialActions = (row: GrantRow | undefined, spec: AppSpec) =>
  row?.spec_revision === spec.revision && row.origin === spec.origin
    ? row.editorial_actions.filter((action) => spec.features.includes(actionFeature(action)))
    : []

const hidden = () => new AppSettingsError('app:not-found', 404, 'Staff access is unavailable.')
const conflict = () =>
  new AppSettingsError('app:conflict', 409, 'Staff access changed. Reload and review.')
export const StaffDashboardGrantInput = z.strictObject({
  appId: uuid,
  actorId: uuid,
  specRevision: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(),
  idempotencyKey: uuid,
  dashboard: z.boolean(),
  moderation: z.boolean().optional(),
  mediaUpload: z.boolean().optional(),
  jobActions: z
    .array(z.enum(['read', 'retry', 'cancel']))
    .max(3)
    .refine((a) => new Set(a).size === a.length)
    .transform((a) => [...a].sort())
    .optional(),
  editorialActions: z
    .array(z.enum(editorialActions))
    .max(6)
    .refine((a) => new Set(a).size === a.length)
    .transform((a) => [...a].sort())
    .optional(),
})
type Input = z.infer<typeof StaffDashboardGrantInput>
export const currentStaffGrant = async (
  db: Pick<AppSettingsPool, 'query'>,
  spec: AppSpec,
  actorId: string,
) =>
  (
    await db.query<GrantRow>(
      'SELECT revision,spec_revision,origin,dashboard,moderation,media_upload,job_actions,editorial_actions FROM app_builder_staff_grants WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 ORDER BY revision DESC LIMIT 1',
      [spec.siteId, spec.appId, actorId],
    )
  ).rows[0]
const effective = (row: GrantRow | undefined, spec: AppSpec) =>
  Boolean(
    row?.dashboard &&
      row.spec_revision === spec.revision &&
      row.origin === spec.origin &&
      spec.features.includes('dashboard'),
  )
export const effectiveStaffModeration = (row: GrantRow | undefined, spec: AppSpec) =>
  Boolean(
    row?.moderation &&
      row.spec_revision === spec.revision &&
      row.origin === spec.origin &&
      spec.features.includes('moderation'),
  )
export const effectiveStaffMediaUpload = (row: GrantRow | undefined, spec: AppSpec) =>
  Boolean(
    row?.media_upload &&
      row.spec_revision === spec.revision &&
      row.origin === spec.origin &&
      spec.features.includes('media-upload'),
  )
export const effectiveStaffJobActions = (row: GrantRow | undefined, spec: AppSpec) =>
  row?.spec_revision === spec.revision &&
  row.origin === spec.origin &&
  spec.features.includes('job-actions')
    ? row.job_actions
    : []
const view = (row: GrantRow | undefined, spec: AppSpec, actorId: string) => ({
  actorId,
  appId: spec.appId,
  specRevision: spec.revision,
  permissionRevision: row?.revision ?? 0,
  dashboard: effective(row, spec),
  moderation: effectiveStaffModeration(row, spec),
  mediaUpload: effectiveStaffMediaUpload(row, spec),
  jobActions: effectiveStaffJobActions(row, spec),
  editorialActions: effectiveEditorialActions(row, spec),
})
export async function eligibleStaff(payload: Payload, spec: AppSpec, actorId: string) {
  const user = await payload
    .findByID({ collection: 'users', id: actorId, depth: 0, overrideAccess: true })
    .catch(() => null)
  return user &&
    ['owner', 'administrator', 'staff'].includes(user.role) &&
    (await checkOperatorSiteAccess(payload, user, spec.siteId))
    ? user
    : null
}
function scopeMatches(scope: SettingsScope, spec: AppSpec) {
  return (
    scope.enabled &&
    scope.canWrite &&
    scope.siteId === spec.siteId &&
    scope.canonicalOrigin === spec.origin &&
    spec.audience === 'staff'
  )
}
export async function readStaffDashboardGrant(
  payload: Payload,
  scope: SettingsScope,
  spec: AppSpec,
  actorId: string,
) {
  if (!scopeMatches(scope, spec) || !uuid.safeParse(actorId).success) throw hidden()
  const row = await currentStaffGrant(appNativePool(payload), spec, actorId)
  const target = await eligibleStaff(payload, spec, actorId)
  if (!row && !target) throw hidden()
  return {
    ...view(row, spec, actorId),
    eligible: Boolean(target),
    publisherEligible: target?.role === 'owner' || target?.role === 'administrator',
  }
}

/** Append-only owner-reviewed decisions. App changes fence all existing mobile grants;
 * an owner must explicitly regrant the current app version. */
export async function setStaffDashboardGrant(
  payload: Payload,
  scope: SettingsScope,
  spec: AppSpec,
  raw: Input,
  fresh: () => Promise<SettingsScope>,
) {
  const input = StaffDashboardGrantInput.parse(raw)
  if (
    !scopeMatches(scope, spec) ||
    input.appId !== spec.appId ||
    input.specRevision !== spec.revision
  )
    throw hidden()
  if (input.dashboard && !spec.features.includes('dashboard')) throw hidden()
  const actions = input.editorialActions ?? []
  if (actions.some((action) => !spec.features.includes(actionFeature(action)))) throw hidden()
  const moderation = input.moderation ?? false
  if (moderation && !spec.features.includes('moderation')) throw hidden()
  const mediaUpload = input.mediaUpload ?? false
  if (mediaUpload && !spec.features.includes('media-upload')) throw hidden()
  const jobActions = input.jobActions ?? []
  if (jobActions.length && !spec.features.includes('job-actions')) throw hidden()
  const grantsAccess =
    input.dashboard || moderation || mediaUpload || actions.length > 0 || jobActions.length > 0
  const db = await appNativePool(payload).connect()
  try {
    await db.query('BEGIN')
    const app = await db.query(
      "SELECT app_id FROM app_builder_apps WHERE site_id=$1 AND app_id=$2 AND audience='staff' AND latest_revision=$3 FOR UPDATE",
      [spec.siteId, spec.appId, spec.revision],
    )
    if (!app.rows.length) throw hidden()
    const checked = await resolveNativeApp(payload, new URL(spec.origin).host, 'staff', spec.appId)
    const owner = await fresh()
    if (
      !checked ||
      checked.revision !== spec.revision ||
      !scopeMatches(owner, spec) ||
      owner.actorId !== scope.actorId
    )
      throw hidden()
    const row = await currentStaffGrant(db, spec, input.actorId)
    await db.query('SELECT id FROM users WHERE id=$1 FOR SHARE', [input.actorId])
    const target = await eligibleStaff(payload, spec, input.actorId)
    if ((!row && !target) || (grantsAccess && !target)) throw hidden()
    if (actions.includes('publish') && target?.role !== 'owner' && target?.role !== 'administrator')
      throw hidden()
    const digest = createHmac('sha256', loadConfig().payloadSecret)
      .update(
        canonicalAppJSON(['staff-dashboard-v1', spec.siteId, spec.origin, scope.actorId, input]),
      )
      .digest('hex')
    const prior = (
      await db.query<GrantRow & { digest: string; actor_id: string }>(
        'SELECT revision,spec_revision,origin,dashboard,moderation,media_upload,job_actions,editorial_actions,digest,actor_id FROM app_builder_staff_grants WHERE site_id=$1 AND app_id=$2 AND owner_id=$3 AND idempotency_key=$4',
        [spec.siteId, spec.appId, scope.actorId, input.idempotencyKey],
      )
    ).rows[0]
    if (prior) {
      if (
        prior.digest !== digest ||
        prior.actor_id !== input.actorId ||
        prior.revision !== row?.revision
      )
        throw conflict()
      await db.query('COMMIT')
      return view(prior, spec, input.actorId)
    }
    if ((row?.revision ?? 0) !== input.expectedRevision) throw conflict()
    const next = (row?.revision ?? 0) + 1
    await db.query(
      'INSERT INTO app_builder_staff_grants(site_id,app_id,actor_id,revision,spec_revision,origin,dashboard,owner_id,idempotency_key,digest,editorial_actions,moderation,media_upload,job_actions) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [
        spec.siteId,
        spec.appId,
        input.actorId,
        next,
        spec.revision,
        spec.origin,
        input.dashboard,
        scope.actorId,
        input.idempotencyKey,
        digest,
        actions,
        moderation,
        mediaUpload,
        jobActions,
      ],
    )
    const after = await fresh()
    if (
      !scopeMatches(after, spec) ||
      after.actorId !== scope.actorId ||
      (grantsAccess && !(await eligibleStaff(payload, spec, input.actorId)))
    )
      throw hidden()
    await db.query('COMMIT')
    return view(
      {
        revision: next,
        spec_revision: spec.revision,
        origin: spec.origin,
        dashboard: input.dashboard,
        moderation,
        media_upload: mediaUpload,
        job_actions: jobActions,
        editorial_actions: actions,
      },
      spec,
      input.actorId,
    )
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally {
    db.release()
  }
}

/** Counts only, current canonical content ACL plus a deliberate mobile read grant.
 * A second authority read fences changes that occur during the count. */
export async function nativeStaffDashboard(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  recheck: () => Promise<boolean>,
) {
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    !spec.features.includes('dashboard') ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return null
  const row = await currentStaffGrant(appNativePool(payload), spec, actor.actorId)
  if (!row || !effective(row, spec)) return null
  const user = await eligibleStaff(payload, spec, actor.actorId)
  if (!user) return null
  const result = await payload.count({
    collection: 'content',
    where: { and: [{ site: { equals: spec.siteId } }, { status: { equals: 'draft' } }] },
    user,
    overrideAccess: false,
  })
  if (!(await recheck())) return null
  const after = await currentStaffGrant(appNativePool(payload), spec, actor.actorId)
  if (!after || after.revision !== row.revision || !effective(after, spec)) return null
  return {
    protocol: APP_PROTOCOL,
    siteId: spec.siteId,
    appId: spec.appId,
    audience: 'staff' as const,
    specRevision: spec.revision,
    permissionRevision: row.revision,
    counts: { drafts: result.totalDocs },
  }
}
