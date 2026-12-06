import type { Payload } from 'payload'
import { activityForContent, relationshipActivity } from '../social/activitypub'
import { queueActivityDelivery, resolveRemoteActor } from '../social/activitypub-runtime'
import {
  permitsRemoteSource,
  remoteObjectReference,
  takeNetworkQuota,
  type AccessDecision,
  type RemotePolicy,
} from './experience'

type PayloadLike = Payload
const id = (value: unknown) =>
  typeof value === 'object' && value && 'id' in value
    ? String((value as { id: unknown }).id)
    : String(value)

async function settings(payload: PayloadLike) {
  return (await payload.findGlobal({ slug: 'network-settings', overrideAccess: true })) as {
    remotePolicy?: RemotePolicy
  }
}
async function decisions(payload: PayloadLike) {
  return (
    await payload.find({
      collection: 'network-access-decisions',
      limit: 1000,
      overrideAccess: true,
    })
  ).docs as AccessDecision[]
}
export async function assertRemotePermitted(payload: PayloadLike, actorId: string) {
  if (
    !permitsRemoteSource(actorId, await decisions(payload), (await settings(payload)).remotePolicy)
  )
    throw new Error('Remote source is blocked by network policy.')
}
async function audit(
  payload: PayloadLike,
  action: string,
  subject: string,
  details: Record<string, unknown> = {},
) {
  return payload.create({
    collection: 'network-audit-events',
    data: { action, subject, details },
    overrideAccess: true,
  })
}

/** Discovery uses the remote actor document only; it does not create editable local content. */
export async function discoverRemoteActor(
  payload: PayloadLike,
  actorId: string,
  allowPrivateDevelopment = false,
) {
  if (!takeNetworkQuota('discoveryPerMinute', new URL(actorId).origin))
    throw new Error('Remote discovery is temporarily rate limited.')
  await assertRemotePermitted(payload, actorId)
  const actor = await resolveRemoteActor(payload, actorId, allowPrivateDevelopment)
  await audit(payload, 'remote_actor.discovered', actor.canonicalId)
  return actor
}

export async function followRemoteActor(input: {
  payload: PayloadLike
  localActor: string
  localSubjectId: string
  remoteActorId: string
  allowPrivateDevelopment?: boolean
}) {
  if (!takeNetworkQuota('followsPerHour', input.localSubjectId))
    throw new Error('Follow limit reached; try again later.')
  const remote = await discoverRemoteActor(
    input.payload,
    input.remoteActorId,
    input.allowPrivateDevelopment,
  )
  const key = `follow:${input.localSubjectId}:${remote.id}`
  const existing = await input.payload.find({
    collection: 'network-relationships',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  const relationship =
    existing.docs[0] ??
    (await input.payload.create({
      collection: 'network-relationships',
      data: {
        localSubjectType: 'activitypub-actor',
        localSubjectId: input.localSubjectId,
        remoteActor: remote.id,
        kind: 'follow',
        direction: 'outbound',
        state: 'pending',
        idempotencyKey: key,
      },
      overrideAccess: true,
    } as never))
  if (!existing.docs[0])
    await queueActivityDelivery(input.payload, {
      remoteActor: remote,
      envelope: relationshipActivity({
        type: 'Follow',
        id: `${input.localActor}#follow-${remote.id}`,
        actor: input.localActor,
        object: remote.canonicalId,
      }),
    })
  await audit(input.payload, 'relationship.follow_requested', remote.canonicalId, {
    localSubjectId: input.localSubjectId,
  })
  return relationship
}

export async function unfollowRemoteActor(input: {
  payload: PayloadLike
  localActor: string
  localSubjectId: string
  remoteActorId: string
}) {
  const relation = await input.payload.find({
    collection: 'network-relationships',
    where: {
      and: [
        { localSubjectId: { equals: input.localSubjectId } },
        { remoteActor: { equals: input.remoteActorId } },
        { kind: { equals: 'follow' } },
        { state: { in: ['pending', 'active'] } },
      ],
    },
    limit: 1,
    depth: 1,
    overrideAccess: true,
  })
  const relationship = relation.docs[0]
  if (!relationship) return null
  await input.payload.update({
    collection: 'network-relationships',
    id: relationship.id,
    data: { state: 'ended', endedAt: new Date().toISOString() },
    overrideAccess: true,
  })
  const remote = relationship.remoteActor
  if (typeof remote === 'object' && remote)
    await queueActivityDelivery(input.payload, {
      remoteActor: remote,
      envelope: relationshipActivity({
        type: 'Undo',
        id: `${input.localActor}#undo-${relationship.id}`,
        actor: input.localActor,
        object: { type: 'Follow', actor: input.localActor, object: remote.canonicalId },
      }),
    })
  await audit(input.payload, 'relationship.unfollowed', id(remote), {
    localSubjectId: input.localSubjectId,
  })
  return relationship
}

export async function cacheRemoteObject(
  payload: PayloadLike,
  actor: { id: string; instance: unknown },
  document: Record<string, unknown>,
) {
  if (!takeNetworkQuota('fetchPerMinute', id(actor.instance)))
    throw new Error('Remote fetch is temporarily rate limited.')
  const reference = remoteObjectReference(document)
  const existing = await payload.find({
    collection: 'remote-objects',
    where: { canonicalId: { equals: reference.canonicalId } },
    limit: 1,
    overrideAccess: true,
  })
  const data = {
    instance: id(actor.instance),
    actor: actor.id,
    ...reference,
    lastFetchedAt: new Date().toISOString(),
  }
  return existing.docs[0]
    ? payload.update({
        collection: 'remote-objects',
        id: existing.docs[0].id,
        data,
        overrideAccess: true,
      } as never)
    : payload.create({ collection: 'remote-objects', data, overrideAccess: true } as never)
}

/**
 * RC4-12 (#69): outbound publication delivery. When local content is
 * published, edited while public, or unpublished, every ACTIVE inbound
 * follower (a remote actor whose Follow this install accepted) gets a
 * queued Create/Update/Delete delivery through the durable delivery
 * queue — never a direct POST on the request path. Returns the number
 * of deliveries queued. Callers on non-federation paths must treat a
 * failure here as non-fatal to the content change itself.
 */
export async function queueContentPublicationDeliveries(
  payload: PayloadLike,
  input: {
    localSubjectId: string
    localActor: string
    canonicalUrl: string
    title: string
    summary?: string | null
    publishedAt?: string | null
    updatedAt?: string | null
    action: 'Create' | 'Update' | 'Delete'
  },
) {
  const followers = await payload.find({
    collection: 'network-relationships',
    where: {
      and: [
        { localSubjectId: { equals: input.localSubjectId } },
        { kind: { equals: 'follow' } },
        { direction: { equals: 'inbound' } },
        { state: { equals: 'active' } },
      ],
    },
    limit: 1000,
    depth: 1,
    overrideAccess: true,
  })
  const envelope = activityForContent({
    actor: input.localActor,
    canonicalUrl: input.canonicalUrl,
    title: input.title,
    summary: input.summary,
    publishedAt: input.publishedAt,
    updatedAt: input.updatedAt,
    action: input.action,
  })
  let queued = 0
  const seen = new Set<string>()
  for (const relationship of followers.docs as Array<{ remoteActor?: unknown }>) {
    const remote = relationship.remoteActor
    if (!remote || typeof remote !== 'object') continue
    const remoteId = id(remote)
    if (seen.has(remoteId)) continue
    seen.add(remoteId)
    await queueActivityDelivery(payload, {
      remoteActor: remote as { id?: string; profile?: unknown },
      envelope,
    })
    queued += 1
  }
  return queued
}

type ContentLike = {
  status?: string | null
  visibility?: string | null
  canonicalPath?: string | null
  title?: string | null
  summary?: string | null
  publishedAt?: string | null
  updatedAtEditorial?: string | null
  site?: unknown
  publication?: unknown
}
const isPublicContent = (doc?: ContentLike | null) =>
  Boolean(
    doc &&
      ['published', 'updated'].includes(String(doc.status)) &&
      doc.visibility === 'public' &&
      doc.canonicalPath,
  )

/**
 * RC4-12 (#69): the content-status change seam. The content collection's
 * afterChange/afterDelete hooks call this; it derives Create / Update /
 * Delete from the status transition, resolves the publication's
 * ActivityPub actor, and queues deliveries to active followers. No-ops
 * when networking is disabled or the publication has no federation
 * account. Hook callers must not let a failure here fail the content
 * change itself.
 */
export async function queueContentStatusDelivery(
  payload: PayloadLike,
  input: { doc: ContentLike; previousDoc?: ContentLike | null; forceAction?: 'Delete' },
) {
  if (process.env.NETWORKING_ENABLED !== 'true') return 0
  const wasPublic = isPublicContent(input.previousDoc)
  const nowPublic = isPublicContent(input.doc)
  const action =
    input.forceAction ??
    (nowPublic && !wasPublic
      ? 'Create'
      : nowPublic && wasPublic
        ? 'Update'
        : !nowPublic && wasPublic
          ? 'Delete'
          : null)
  if (!action) return 0
  const source = action === 'Delete' && !nowPublic ? (input.previousDoc ?? input.doc) : input.doc
  const publicationId = id(source.publication)
  if (!publicationId) return 0
  const publication = (await payload.findByID({
    collection: 'publications',
    id: publicationId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as { slug?: string } | null
  if (!publication?.slug) return 0
  const accounts = await payload.find({
    collection: 'social-accounts',
    where: {
      and: [
        { publication: { equals: publicationId } },
        { network: { equals: 'activitypub' } },
        { capabilityState: { in: ['available', 'limited'] } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const account = accounts.docs[0] as unknown as { id: string } | undefined
  if (!account) return 0
  const { resolveSiteSettings } = await import('../core/site-settings')
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const siteId = id(source.site)
  const origin = settings.canonicalOriginsBySite[siteId] ?? settings.canonicalOrigin
  if (!origin) return 0
  const actorUrl = `${new URL(origin).origin}/ap/actors/${publication.slug}`
  return queueContentPublicationDeliveries(payload, {
    localSubjectId: String(account.id),
    localActor: actorUrl,
    canonicalUrl: `${new URL(origin).origin}${source.canonicalPath ?? ''}`,
    title: source.title ?? '',
    summary: source.summary,
    publishedAt: source.publishedAt,
    updatedAt: source.updatedAtEditorial,
    action,
  })
}

/** Blocking is human-directed, records a note/audit trail, and hides prior remote references by default. */
export async function blockRemoteSource(
  payload: PayloadLike,
  input: { subject: string; subjectType: 'actor' | 'instance'; note?: string },
) {
  const subject = input.subjectType === 'instance' ? new URL(input.subject).origin : input.subject
  const existing = await payload.find({
    collection: 'network-access-decisions',
    where: { subject: { equals: subject } },
    limit: 1,
    overrideAccess: true,
  })
  const data = {
    subject,
    subjectType: input.subjectType,
    decision: 'block' as const,
    reason: input.note,
    note: input.note,
  }
  const result = existing.docs[0]
    ? await payload.update({
        collection: 'network-access-decisions',
        id: existing.docs[0].id,
        data,
        overrideAccess: true,
      })
    : await payload.create({ collection: 'network-access-decisions', data, overrideAccess: true })
  const policy = (await settings(payload)).remotePolicy
  if (policy?.hideBlockedReferences !== false) {
    const source = await payload.find({
      collection: input.subjectType === 'actor' ? 'remote-actors' : 'remote-instances',
      where: { [input.subjectType === 'actor' ? 'canonicalId' : 'origin']: { equals: subject } },
      limit: 1,
      overrideAccess: true,
    })
    if (source.docs[0])
      await payload.update({
        collection: 'remote-objects',
        where: {
          [input.subjectType === 'actor' ? 'actor' : 'instance']: { equals: source.docs[0].id },
        },
        data: { visibility: 'hidden' },
        overrideAccess: true,
      })
  }
  await audit(payload, `moderation.${input.subjectType}_blocked`, subject, {
    note: input.note ?? '',
  })
  // RC4-12 (#69): an actor-level block also notifies the blocked actor's
  // inbox with a Block activity, queued through the durable delivery
  // path. The local actor identity is the install's canonical actor for
  // the relationship, when one can be determined; a block of an actor
  // this install has never resolved simply records the decision (the
  // delivery task's policy check stops any already-queued traffic).
  if (input.subjectType === 'actor') {
    try {
      const actorDoc = await payload.find({
        collection: 'remote-actors',
        where: { canonicalId: { equals: subject } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const remote = actorDoc.docs[0] as unknown as
        | { id: string; profile?: { inbox?: string } }
        | undefined
      if (remote?.profile?.inbox) {
        const settingsDoc = (await payload.findGlobal({
          slug: 'network-settings',
          overrideAccess: true,
        })) as { canonicalOrigin?: string }
        // Without a configured canonical origin there is no truthful
        // local actor id to sign the Block as; skip the notification.
        if (!settingsDoc.canonicalOrigin) return result
        const localActor = `${settingsDoc.canonicalOrigin}/ap/actors/main`
        await queueActivityDelivery(payload, {
          remoteActor: remote as never,
          envelope: relationshipActivity({
            type: 'Block',
            id: `${localActor}#block-${remote.id}`,
            actor: localActor,
            object: subject,
          }),
        })
      }
    } catch {
      // The block decision itself is already recorded; a failed Block
      // notification must not un-record a moderator's decision.
    }
  }
  return result
}
