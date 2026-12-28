import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { loadConfig } from '../core/config'
import type { Payload } from 'payload'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { resolveSiteSettings } from '../core/site-settings'
import { getMemberNotifications, readMemberNotificationWindow } from '../community/service'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function nativeInboxAuthority(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('notifications') ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return false
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  return (
    settings.launchState === 'live' && settings.canonicalOriginsBySite[spec.siteId] === spec.origin
  )
}

type ScanKey = { createdAt: string; id: string }
const cursorScope = (spec: AppSpec, actor: ActorBinding) =>
  JSON.stringify([
    spec.siteId,
    spec.appId,
    spec.revision,
    spec.origin,
    actor.actorId,
    actor.sessionId,
  ])
const cursorKey = () =>
  createHash('sha256')
    .update('native-inbox-cursor-v1\0')
    .update(loadConfig().payloadSecret)
    .digest()
function sealCursor(value: ScanKey, scope: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', cursorKey(), iv)
  cipher.setAAD(Buffer.from(scope))
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url')
}
function openCursor(value: string, scope: string): ScanKey | null {
  try {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(value)) return null
    const bytes = Buffer.from(value, 'base64url')
    if (bytes.toString('base64url') !== value || bytes.length < 29) return null
    const decipher = createDecipheriv('aes-256-gcm', cursorKey(), bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(scope))
    decipher.setAuthTag(bytes.subarray(12, 28))
    const parsed = JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(),
    ) as ScanKey
    if (!uuid.test(parsed.id) || new Date(parsed.createdAt).toISOString() !== parsed.createdAt)
      return null
    return parsed
  } catch {
    return null
  }
}

/** Canonical recent in-app notices, not a second inbox or push delivery system.
 * No raw event snapshots, actor identifiers or target URLs in native notice DTOs. */
export async function nativeInbox(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  cursor: string | null,
) {
  if (!(await nativeInboxAuthority(payload, spec, actor))) return null
  const context = {
    siteId: spec.siteId,
    actor: {
      kind: 'member' as const,
      memberId: actor.actorId,
      status: 'active' as const,
      isStaff: false,
      isModerator: false,
    },
  }
  const scope = cursorScope(spec, actor)
  const after = cursor === null ? undefined : openCursor(cursor, scope)
  if (after === null) return null
  const page = await readMemberNotificationWindow(payload, actor.actorId, context, undefined, {
    after,
    limit: 20,
  })
  if (!(await nativeInboxAuthority(payload, spec, actor))) return null
  return {
    siteId: spec.siteId,
    appId: spec.appId,
    specRevision: spec.revision,
    origin: spec.origin,
    offlineAllowed: false,
    notifications: page.visible
      .filter((n) => typeof n.id === 'string' && uuid.test(n.id) && typeof n.createdAt === 'string')
      .map((n) => ({
        id: n.id,
        kind: ['thread.reply', 'comment.reply'].includes(
          String((n.activityEvent as { type?: unknown } | null)?.type),
        )
          ? 'reply'
          : 'activity',
        read: n.status === 'read',
        createdAt: n.createdAt,
      })),
    nextCursor: page.next ? sealCursor(page.next, scope) : null,
    pageUnreadCount: page.visible.filter((n) => n.status !== 'read').length,
    windowLimit: 20,
    completeness: 'bounded-page',
    detailsPath: '/notifications',
  }
}

/** A delayed tap never trusts an old snapshot, title, link or recipient. The
 * exact canonical item is evaluated even after it has left the recent window. */
export async function nativeInboxNotice(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  id: string,
) {
  if (!uuid.test(id) || !(await nativeInboxAuthority(payload, spec, actor))) return null
  const context = {
    siteId: spec.siteId,
    actor: {
      kind: 'member' as const,
      memberId: actor.actorId,
      status: 'active' as const,
      isStaff: false,
      isModerator: false,
    },
  }
  const [notice] = await getMemberNotifications(payload, actor.actorId, context, id)
  if (!notice || String(notice.id) !== id || !(await nativeInboxAuthority(payload, spec, actor)))
    return null
  const event = notice.activityEvent as { type?: unknown } | null
  return {
    id,
    siteId: spec.siteId,
    appId: spec.appId,
    specRevision: spec.revision,
    origin: spec.origin,
    offlineAllowed: false,
    kind: event?.type === 'thread.reply' || event?.type === 'comment.reply' ? 'reply' : 'activity',
    read: notice.status === 'read',
    detailsPath: '/notifications',
  }
}
