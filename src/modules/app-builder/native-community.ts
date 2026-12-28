import type { Payload } from 'payload'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { listSiteRooms, roomOverview } from '../community/room-participation'
import { listRoomMessages, roomIdPattern } from '../community/rooms'
import { browseDiscussions, discussionPostsPage } from '../community/discussion-operations'
import { checkBlockBetween, checkMuteFrom, listDiscussionComments } from '../community/service'
import { evaluateCommunityPolicy } from '../community/policy'
import type { CommunityPolicyContext } from '../community/contracts'
import { stripHtml } from '../media/open-media'
import { resolveSiteSettings } from '../core/site-settings'

const idOf = (v: unknown) =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String(v.id) : ''
const plain = (v: unknown, max: number) => stripHtml(typeof v === 'string' ? v : '').slice(0, max)
const pageSize = 20
export async function nativeCommunityAllowed(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('community') ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return false
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  return (
    settings.launchState === 'live' && settings.canonicalOriginsBySite[spec.siteId] === spec.origin
  )
}
const context = (spec: AppSpec, actor: ActorBinding): CommunityPolicyContext => ({
  siteId: spec.siteId,
  // Native reader capability is intentionally not promoted to moderator authority.
  actor: {
    kind: 'member',
    memberId: actor.actorId,
    isStaff: false,
    isModerator: false,
    status: 'active',
  },
})

export async function nativeVisibleThread(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  threadId: string,
) {
  if (!roomIdPattern.test(threadId)) return null
  const thread = await payload
    .findByID({ collection: 'discussions', id: threadId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (
    !thread ||
    thread.kind !== 'thread' ||
    idOf(thread.site) !== spec.siteId ||
    !['open', 'locked'].includes(thread.status ?? '') ||
    thread.removeFromDiscovery
  )
    return null
  const owner = idOf(thread.owner)
  const rel = owner
    ? {
        ...(await checkBlockBetween(payload, actor.actorId, owner, spec.siteId)),
        isMuted: await checkMuteFrom(payload, actor.actorId, owner, spec.siteId),
      }
    : undefined
  if (
    !evaluateCommunityPolicy(
      context(spec, actor),
      {
        siteId: spec.siteId,
        ownerId: owner,
        authorMemberId: owner,
        visibility: thread.visibility,
        moderationState: thread.moderationState,
        status: thread.status,
        retentionMode: thread.retentionMode ?? undefined,
        retentionExpiresAt: thread.retentionExpiresAt,
        retentionHold: thread.retentionHold ?? undefined,
      },
      'read',
      rel,
    ).allowed
  )
    return null
  return thread
}

/** Native read-only compact projections. Never pass raw forum/room records, HTML,
 * member profile internals, private identifiers or attachment URLs. Posting and
 * moderation remain unavailable until exact idempotency/reporting are proven. */
export async function nativeThreads(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  page: number,
) {
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100 ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  const result = await browseDiscussions(payload, { siteId: spec.siteId, page })
  const threads = await Promise.all(
    result.docs.map(async (row) => {
      const thread = await nativeVisibleThread(payload, spec, actor, String(row.id))
      return thread
        ? { id: thread.id, title: plain(thread.title, 180), status: thread.status }
        : null
    }),
  )
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  return { threads: threads.filter(Boolean), page, hasNextPage: result.hasNextPage }
}
export async function nativeThread(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  id: string,
  page: number,
) {
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100 ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  const thread = await nativeVisibleThread(payload, spec, actor, id)
  if (!thread) return null
  const { posts, hasNextPage } = await discussionPostsPage(
    payload,
    id,
    context(spec, actor),
    page,
    pageSize,
  )
  const latest = await nativeVisibleThread(payload, spec, actor, id)
  if (
    !latest ||
    thread.updatedAt !== latest.updatedAt ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  return {
    thread: { id, title: plain(thread.title, 180), status: thread.status },
    page,
    hasNextPage: hasNextPage && page < 100,
    posts: posts
      .filter((p) => !p.isTombstone && p.status === 'published' && p.moderationState === 'clear')
      .map((p) => ({
        id: p.id,
        body: plain(p.body, 4000),
        author: plain(p.authorProfile?.displayName, 100),
        ...(p.authorProfile && p.authorMember ? { authorMemberId: p.authorMember } : {}),
        safetyAvailable: Boolean(p.authorMember && idOf(p.authorMember) !== actor.actorId),
        displayOrder: p.displayOrder,
      })),
  }
}
export async function nativeRooms(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  const result = await listSiteRooms(payload, spec.siteId, actor.actorId)
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  return {
    rooms: result.rooms.map((row) => ({
      id: row.id,
      title: plain(row.title, 256),
      mode: row.mode,
    })),
  }
}
export async function nativeRoom(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  id: string,
  after: number,
) {
  if (
    !roomIdPattern.test(id) ||
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  const viewer = { siteId: spec.siteId, conversationId: id, memberId: actor.actorId }
  const overview = await roomOverview(payload, viewer)
  const result = await listRoomMessages(payload, {
    ...viewer,
    afterSequence: after,
    limit: pageSize,
  })
  // Verify current audience a second time; a hidden/removed room yields no body.
  await roomOverview(payload, viewer)
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  return {
    room: {
      id,
      title: plain(overview.title, 256),
      mode: overview.mode,
      lifecycle: overview.lifecycle,
    },
    messages: result.messages.map((row) => ({
      id: String(row.id),
      sequence: Number(row.sequence_number),
      body: plain(row.body_html, 4000),
    })),
  }
}

/** Resolve a currently visible post to its canonical actor for a safety action.
 * A private profile is never required to protect oneself from its posts. */
export async function nativePostSafetyTarget(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  threadId: string,
  postId: string,
  page: number,
) {
  if (
    !roomIdPattern.test(postId) ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100 ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  if (!(await nativeVisibleThread(payload, spec, actor, threadId))) return null
  const posts = await listDiscussionComments(payload, threadId, context(spec, actor), {
    page,
    limit: pageSize,
  })
  const post = posts.find(
    (p) =>
      String(p.id) === postId &&
      !p.isTombstone &&
      p.status === 'published' &&
      p.moderationState === 'clear',
  )
  const target = idOf(post?.authorMember)
  if (
    !roomIdPattern.test(target) ||
    target === actor.actorId ||
    !(await nativeVisibleThread(payload, spec, actor, threadId)) ||
    !(await nativeCommunityAllowed(payload, spec, actor))
  )
    return null
  return target
}
