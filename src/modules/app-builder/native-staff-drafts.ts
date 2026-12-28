import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { Payload, Where } from 'payload'
import { APP_PROTOCOL, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor } from './native-authority'
import {
  currentStaffGrant,
  effectiveEditorialActions,
  eligibleStaff,
} from './native-staff-dashboard'
import { loadConfig } from '../core/config'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const key = () =>
  createHash('sha256')
    .update('native-staff-drafts-v1\0')
    .update(loadConfig().payloadSecret)
    .digest()
function seal(id: string, scope: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  cipher.setAAD(Buffer.from(scope))
  const encrypted = Buffer.concat([cipher.update(id, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}
function open(cursor: string, scope: string) {
  try {
    if (!/^[A-Za-z0-9_-]{86}$/.test(cursor)) return null
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.length !== 64 || bytes.toString('base64url') !== cursor) return null
    const cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12))
    cipher.setAAD(Buffer.from(scope))
    cipher.setAuthTag(bytes.subarray(12, 28))
    const id = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
    return uuid.test(id) ? id : null
  } catch {
    return null
  }
}

/** A bounded, ACL-filtered index of current article-family drafts. The companion
 * is only queried for already-authorized content IDs, never a global draft count.
 * A page may be empty if a record no longer has an eligible current revision. */
export async function nativeStaffDrafts(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  query: { cursor: string | null; permissionRevision: number | null },
  recheck: () => Promise<boolean>,
) {
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return { status: 404 }
  const pool = appNativePool(payload)
  const grant = await currentStaffGrant(pool, spec, actor.actorId)
  if (!grant || !effectiveEditorialActions(grant, spec).includes('read')) return { status: 404 }
  const user = await eligibleStaff(payload, spec, actor.actorId)
  if (!user) return { status: 404 }
  if (query.permissionRevision !== null && query.permissionRevision !== grant.revision)
    return { status: 409 }
  const scope = JSON.stringify([
    spec.siteId,
    spec.appId,
    spec.revision,
    spec.origin,
    actor.actorId,
    actor.sessionId,
    actor.deviceId,
    grant.revision,
  ])
  const after = query.cursor === null ? undefined : open(query.cursor, scope)
  if (after === null) return { status: 404 }
  const where: Where = {
    and: [
      { site: { equals: spec.siteId } },
      { contentType: { in: ['article', 'page'] } },
      { status: { in: ['draft', 'review', 'approved', 'scheduled', 'updated', 'rejected'] } },
      ...(after ? [{ id: { greater_than: after } }] : []),
    ],
  }
  const result = await payload.find({
    collection: 'content',
    where,
    sort: 'id',
    depth: 0,
    limit: 21,
    pagination: false,
    select: { title: true, status: true, contentType: true },
    user,
    overrideAccess: false,
  })
  const window = result.docs.slice(0, 20)
  const ids = window.map((row) => row.id)
  const companion = await pool.query<{ content_id: string; lifecycle: string }>(
    `SELECT af.content_id,af.lifecycle FROM article_family_content af JOIN content c ON c.id=af.content_id
      WHERE c.site_id=$1 AND af.content_id=ANY($2::uuid[]) AND af.current_revision_id IS NOT NULL
      AND c.status IN ('draft','review','approved','scheduled','updated','rejected')
      AND (c.status<>'updated' OR (af.latest_published_revision_id IS NOT NULL AND af.current_revision_id<>af.latest_published_revision_id))`,
    [spec.siteId, ids],
  )
  const eligible = new Map(companion.rows.map((row) => [row.content_id, row.lifecycle]))
  if (!(await recheck()) || !(await eligibleStaff(payload, spec, actor.actorId)))
    return { status: 404 }
  const final = await currentStaffGrant(pool, spec, actor.actorId)
  if (
    !final ||
    final.revision !== grant.revision ||
    !effectiveEditorialActions(final, spec).includes('read')
  )
    return { status: 404 }
  return {
    status: 200,
    data: {
      protocol: APP_PROTOCOL,
      siteId: spec.siteId,
      appId: spec.appId,
      audience: 'staff' as const,
      specRevision: spec.revision,
      permissionRevision: grant.revision,
      drafts: window
        .filter((row) => eligible.has(row.id))
        .map((row) => ({
          id: row.id,
          title: row.title.slice(0, 200),
          contentType: row.contentType,
          lifecycle: eligible.get(row.id),
        })),
      nextCursor: result.docs.length > 20 ? seal(window[19].id, scope) : null,
      completeness: 'bounded-page',
      windowLimit: 20,
    },
  }
}
