import type { Payload } from 'payload'
import { z } from 'zod'
import { parseEnabledModules } from '../module-registry'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { appNativePool, resolveNativeApp } from './native-authority'
import type { AppSpec, VerifiedScope } from './contracts'

type Session = { actorId: string; sessionId: string }
type ScopeRow = {
  permission_revision: number
  session_id: string
  spec_revision: number
  origin: string
  revoked_at: string | null
}
const uuid = z.string().uuid()
const enabled = () => parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder')
const verified = (spec: AppSpec, actorId: string, epoch: number): VerifiedScope => ({
  siteId: spec.siteId,
  appId: spec.appId,
  audience: spec.audience,
  origin: spec.origin,
  actorId,
  permissionRevision: epoch,
})
async function currentOwner(payload: Payload, spec: AppSpec, session: Session) {
  if (
    !enabled() ||
    !uuid.safeParse(session.actorId).success ||
    !uuid.safeParse(session.sessionId).success
  )
    return false
  const row = await appNativePool(payload).query(
    'SELECT id FROM admin_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()',
    [session.sessionId, session.actorId],
  )
  const user = await payload
    .findByID({
      collection: 'users',
      id: session.actorId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  const current = await resolveNativeApp(
    payload,
    new URL(spec.origin).host,
    spec.audience,
    spec.appId,
  )
  return (
    row.rows.length === 1 &&
    user?.role === 'owner' &&
    current?.revision === spec.revision &&
    current.origin === spec.origin &&
    (await checkOperatorSiteAccess(payload, user, spec.siteId))
  )
}
/** Issue a new durable scope only from authenticated owner Settings. Worker can
 * never mint authority, and neither client nor build intent chooses the epoch. */
export async function issueBuildAuthority(
  payload: Payload,
  spec: AppSpec,
  session: Session,
): Promise<VerifiedScope | null> {
  if (!(await currentOwner(payload, spec, session))) return null
  const db = await appNativePool(payload).connect()
  try {
    await db.query('BEGIN')
    const locked = await db.query(
      `SELECT a.app_id FROM app_builder_apps a JOIN admin_sessions s ON s.id=$4 AND s.user_id=$3 JOIN users u ON u.id=s.user_id WHERE a.site_id=$1 AND a.app_id=$2 AND a.latest_revision=$5 AND a.audience=$6 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND u.role='owner' FOR UPDATE OF a FOR SHARE OF s,u`,
      [spec.siteId, spec.appId, session.actorId, session.sessionId, spec.revision, spec.audience],
    )
    if (locked.rows.length !== 1 || !(await currentOwner(payload, spec, session))) {
      await db.query('ROLLBACK')
      return null
    }
    const prior = (
      await db.query<ScopeRow>(
        'SELECT * FROM app_builder_build_authorities WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 FOR UPDATE',
        [spec.siteId, spec.appId, session.actorId],
      )
    ).rows[0]
    const same =
      prior &&
      !prior.revoked_at &&
      prior.session_id === session.sessionId &&
      prior.spec_revision === spec.revision &&
      prior.origin === spec.origin
    const epoch = same ? prior.permission_revision : (prior?.permission_revision ?? 0) + 1
    if (!same)
      await db.query(
        `INSERT INTO app_builder_build_authorities(site_id,app_id,actor_id,session_id,spec_revision,origin,permission_revision) VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT(site_id,app_id,actor_id) DO UPDATE SET session_id=excluded.session_id,spec_revision=excluded.spec_revision,origin=excluded.origin,permission_revision=excluded.permission_revision,revoked_at=NULL,updated_at=clock_timestamp()`,
        [
          spec.siteId,
          spec.appId,
          session.actorId,
          session.sessionId,
          spec.revision,
          spec.origin,
          epoch,
        ],
      )
    await db.query('COMMIT')
    return verified(spec, session.actorId, epoch)
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally {
    db.release()
  }
}
export async function buildScopeForSession(
  payload: Payload,
  spec: AppSpec,
  session: Session,
): Promise<VerifiedScope | null> {
  if (!(await currentOwner(payload, spec, session))) return null
  const row = (
    await appNativePool(payload).query<ScopeRow>(
      'SELECT * FROM app_builder_build_authorities WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND session_id=$4 AND spec_revision=$5 AND origin=$6 AND revoked_at IS NULL',
      [spec.siteId, spec.appId, session.actorId, session.sessionId, spec.revision, spec.origin],
    )
  ).rows[0]
  return row ? verified(spec, session.actorId, row.permission_revision) : null
}
/** The worker re-resolves current app, verified origin and canonical session on
 * every lease callback; a stored grant is not perpetual authority. */
export async function authorizeBuildScope(
  payload: Payload,
  scope: VerifiedScope,
): Promise<boolean> {
  if (!enabled()) return false
  const row = (
    await appNativePool(payload).query<ScopeRow>(
      'SELECT * FROM app_builder_build_authorities WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND origin=$4 AND permission_revision=$5 AND revoked_at IS NULL',
      [scope.siteId, scope.appId, scope.actorId, scope.origin, scope.permissionRevision],
    )
  ).rows[0]
  if (!row) return false
  const app = await resolveNativeApp(
    payload,
    new URL(scope.origin).host,
    scope.audience,
    scope.appId,
  ).catch(() => null)
  return (
    !!app &&
    app.siteId === scope.siteId &&
    app.revision === row.spec_revision &&
    (await currentOwner(payload, app, {
      actorId: scope.actorId,
      sessionId: row.session_id,
    }))
  )
}
