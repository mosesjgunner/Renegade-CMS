import { loadConfig } from '@/modules/core/config'
import { resolveSiteSettings } from '@/modules/core/site-settings'
import {
  readBoundedActivityBody,
  relationshipActivity,
  remoteReply,
} from '@/modules/social/activitypub'
import {
  queueActivityDelivery,
  recordInbound,
  releaseInbound,
  verifyInboundActivity,
} from '@/modules/social/activitypub-runtime'
import { takeNetworkQuota } from '@/modules/network/experience'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { cacheRemoteObject } from '@/modules/network/service'
import { activityJson, publicationActor } from '../actor'

export const dynamic = 'force-dynamic'
export async function POST(request: Request, context: { params: Promise<{ handle: string }> }) {
  const app = loadConfig()
  const actor = await publicationActor((await context.params).handle)
  if (!app.networking.enabled || !actor)
    return Response.json({ error: 'Actor not found.' }, { status: 404 })
  let body = ''
  let remoteActorId = 'unknown'
  let createdRecordId: string | null = null
  try {
    body = await readBoundedActivityBody(request)
    // RC4-12 (#69): the quota key follows the install's declared proxy
    // posture (audienceClientKey), never the raw first x-forwarded-for
    // entry, which a sender controls outright in direct mode.
    const clientKey = audienceClientKey(request.headers)
    if (!takeNetworkQuota('inboxPerMinute', clientKey))
      return activityJson({ error: 'Federation inbox is temporarily rate limited.' }, 429)
    const verified = await verifyInboundActivity({
      request,
      body,
      payload: actor.payload,
      allowPrivateDevelopment: app.networking.allowPrivateDevelopment,
    })
    remoteActorId = verified.activity.actor ?? remoteActorId
    const inbound = await recordInbound(actor.payload, {
      ...verified,
      envelope: {
        type: verified.activity.type,
        actor: verified.activity.actor,
        object: verified.activity.object,
      },
    })
    if (inbound.duplicate) return new Response(null, { status: 202 })
    if (inbound.record) createdRecordId = String(inbound.record.id)
    if (verified.activity.type === 'Follow' && verified.activity.object === actor.document.id) {
      const relationship = await actor.payload.find({
        collection: 'network-relationships',
        where: { idempotencyKey: { equals: verified.dedupeKey } },
        limit: 1,
        overrideAccess: true,
      })
      if (!relationship.docs[0])
        await actor.payload.create({
          collection: 'network-relationships',
          data: {
            localSubjectType: 'activitypub-actor',
            localSubjectId: actor.account.id,
            remoteActor: verified.remoteActor.id,
            kind: 'follow',
            direction: 'inbound',
            state: 'active',
            idempotencyKey: verified.dedupeKey,
          },
          overrideAccess: true,
        } as never)
      await queueActivityDelivery(actor.payload, {
        remoteActor: verified.remoteActor,
        envelope: relationshipActivity({
          type: 'Accept',
          id: `${actor.document.id}#accept-${encodeURIComponent(String(verified.activity.id ?? ''))}`,
          actor: actor.document.id,
          object: {
            id: verified.activity.id,
            type: 'Follow',
            actor: verified.activity.actor,
            object: actor.document.id,
          },
        }),
      })
    }
    // RC4-12 (#69): Accept/Reject settle OUR outbound follow requests.
    if (verified.activity.type === 'Accept' || verified.activity.type === 'Reject') {
      const pending = await actor.payload.find({
        collection: 'network-relationships',
        where: {
          and: [
            { remoteActor: { equals: verified.remoteActor.id } },
            { kind: { equals: 'follow' } },
            { direction: { equals: 'outbound' } },
            { state: { equals: 'pending' } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      if (pending.docs[0])
        await actor.payload.update({
          collection: 'network-relationships',
          id: pending.docs[0].id,
          data:
            verified.activity.type === 'Accept'
              ? { state: 'active' }
              : { state: 'rejected', endedAt: new Date().toISOString() },
          overrideAccess: true,
        })
    }
    // RC4-12 (#69): an Undo of a Follow ends the inbound relationship —
    // the peer no longer follows this actor, so it leaves the followers
    // list and stops receiving publication deliveries.
    if (verified.activity.type === 'Undo') {
      const undone = verified.activity.object as { type?: string } | string | undefined
      const undoneType = typeof undone === 'object' && undone ? undone.type : undefined
      if (undoneType === 'Follow' || typeof verified.activity.object === 'string') {
        const active = await actor.payload.find({
          collection: 'network-relationships',
          where: {
            and: [
              { remoteActor: { equals: verified.remoteActor.id } },
              { kind: { equals: 'follow' } },
              { direction: { equals: 'inbound' } },
              { state: { equals: 'active' } },
            ],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        if (active.docs[0])
          await actor.payload.update({
            collection: 'network-relationships',
            id: active.docs[0].id,
            data: { state: 'ended', endedAt: new Date().toISOString() },
            overrideAccess: true,
          })
      }
    }
    // RC4-12 (#69): Update refreshes a cached remote-object reference,
    // under the same ownership discipline as Delete: the object must be
    // attributed to the verified actor, and the cached reference must
    // already belong to that actor. Anything else is a no-op.
    if (
      verified.activity.type === 'Update' &&
      typeof verified.activity.object === 'object' &&
      verified.activity.object !== null
    ) {
      const object = verified.activity.object as Record<string, unknown>
      if (
        typeof object.id === 'string' &&
        (object.attributedTo === undefined || object.attributedTo === verified.activity.actor)
      ) {
        const cached = await actor.payload.find({
          collection: 'remote-objects',
          where: { canonicalId: { equals: object.id } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        const cachedDoc = cached.docs[0] as unknown as { actor?: unknown } | undefined
        if (
          cachedDoc &&
          String(
            typeof cachedDoc.actor === 'object' && cachedDoc.actor
              ? (cachedDoc.actor as { id: unknown }).id
              : cachedDoc.actor,
          ) === String(verified.remoteActor.id)
        )
          await cacheRemoteObject(actor.payload, verified.remoteActor as never, object)
      }
    }
    if (
      verified.activity.type === 'Create' &&
      typeof verified.activity.object === 'object' &&
      verified.activity.object !== null
    ) {
      const object = verified.activity.object as Record<string, unknown>
      if (
        object.type === 'Note' &&
        typeof object.inReplyTo === 'string' &&
        typeof object.content === 'string'
      ) {
        // RC3-01: discussion paths are unique per site only, so the path
        // alone does not identify a tenant. A remote reply may attach
        // only to a discussion owned by the receiving actor's site,
        // cited under that site's canonical origin, and open to public
        // replies. Anything else fails closed: the delivery is still
        // acknowledged, but nothing is written.
        const replyTarget = new URL(object.inReplyTo)
        const actorSiteId = String((actor.publication as { site?: unknown }).site ?? '')
        const settings = await resolveSiteSettings(actor.payload, {
          includeTheme: false,
        })
        const canonicalOrigin =
          settings.canonicalOriginsBySite[actorSiteId] ?? settings.canonicalOrigin
        let targetOrigin = ''
        try {
          targetOrigin = new URL(canonicalOrigin).origin
        } catch {
          targetOrigin = ''
        }
        if (actorSiteId && targetOrigin && replyTarget.origin === targetOrigin) {
          const discussion = await actor.payload.find({
            collection: 'discussions',
            where: {
              and: [
                { canonicalPath: { equals: replyTarget.pathname } },
                { site: { equals: actorSiteId } },
                { status: { equals: 'open' } },
                { visibility: { equals: 'public' } },
                { commentsPolicy: { equals: 'open' } },
                { moderationState: { not_equals: 'removed' } },
              ],
            },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
          if (discussion.docs[0])
            await actor.payload.create({
              collection: 'discussion-posts',
              data: remoteReply({
                activityId: String(verified.activity.id),
                actor: String(verified.activity.actor),
                content: object.content.replace(/<[^>]*>/g, ''),
                inReplyTo: object.inReplyTo,
                discussionId: String(discussion.docs[0].id),
                noteId: typeof object.id === 'string' ? object.id : undefined,
              }) as never,
              overrideAccess: true,
            })
        }
      } else if (object.type === 'Note' && typeof object.id === 'string') {
        // RC3-22: a standalone post (no inReplyTo) from a peer this
        // install follows is cached as a remote-object reference — the
        // designed home for remote content (remoteOnly references, never
        // editable local content). A post from an actor with no active
        // follow relationship is acknowledged and not retained: the
        // follow is the audience's authorization to hold the reference.
        // RC4-12 (#69): create binding — a standalone Note is cached
        // only when it is attributed to the verified actor and its id
        // lives on the actor's own origin (the same ownership checks
        // Delete applies). A Note naming someone else, or hosted on a
        // foreign origin, is acknowledged and never cached.
        let boundToActor = false
        try {
          boundToActor =
            object.attributedTo === verified.activity.actor &&
            new URL(object.id).origin === new URL(String(verified.activity.actor)).origin
        } catch {
          boundToActor = false
        }
        const follow = boundToActor
          ? await actor.payload.find({
              collection: 'network-relationships',
              where: {
                and: [
                  { remoteActor: { equals: verified.remoteActor.id } },
                  { kind: { equals: 'follow' } },
                  { state: { equals: 'active' } },
                ],
              },
              limit: 1,
              overrideAccess: true,
            })
          : { docs: [] as unknown[] }
        if (follow.docs[0])
          await cacheRemoteObject(
            actor.payload,
            verified.remoteActor as never,
            object as Record<string, unknown>,
          )
      }
    }
    if (verified.activity.type === 'Delete') {
      // RC3-22: a peer may retract its own content. The target is the
      // Note id the peer cites; only the verified author's own content
      // is affected — a Delete naming anyone else's content, or content
      // this install never received, is acknowledged and changes
      // nothing. Discussion replies are marked removed; cached remote
      // objects are marked removed (the block machinery's vocabulary).
      const rawObject = verified.activity.object
      const targetId =
        typeof rawObject === 'string'
          ? rawObject
          : rawObject &&
              typeof rawObject === 'object' &&
              typeof (rawObject as { id?: unknown }).id === 'string'
            ? String((rawObject as { id: string }).id)
            : null
      if (targetId) {
        const pool = (
          actor.payload.db as unknown as {
            pool?: {
              query: (text: string, values?: unknown[]) => Promise<{ rows: Array<{ id: string }> }>
            }
          }
        ).pool
        const found = await pool?.query(
          `SELECT id FROM discussion_posts
           WHERE federation->>'noteId' = $1 AND federation->>'actor' = $2
           LIMIT 1`,
          [targetId, String(verified.activity.actor)],
        )
        if (found?.rows[0])
          await actor.payload.update({
            collection: 'discussion-posts',
            id: found.rows[0].id,
            data: { status: 'removed', moderationState: 'removed' },
            overrideAccess: true,
          })
        const cached = await actor.payload.find({
          collection: 'remote-objects',
          where: { canonicalId: { equals: targetId } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        const cachedDoc = cached.docs[0] as unknown as
          | { id: string; actor?: unknown; visibility?: string }
          | undefined
        if (
          cachedDoc &&
          cachedDoc.visibility !== 'removed' &&
          String(
            typeof cachedDoc.actor === 'object' && cachedDoc.actor
              ? (cachedDoc.actor as { id: unknown }).id
              : cachedDoc.actor,
          ) === String(verified.remoteActor.id)
        )
          await actor.payload.update({
            collection: 'remote-objects',
            id: cachedDoc.id,
            data: { visibility: 'removed' },
            overrideAccess: true,
          })
      }
    }
    if (inbound.record) {
      await actor.payload.update({
        collection: 'inbound-network-activities',
        id: inbound.record.id,
        data: { status: 'processed' },
        overrideAccess: true,
      })
    }
    createdRecordId = null
    return new Response(null, { status: 202 })
  } catch (error) {
    console.error('INBOX VERIFY ERROR:', error)
    // A failed processing must not burn the dedupe key (RC2-DEBT-22): roll
    // back the record this request created so the peer's legitimate retry
    // is processed fresh instead of acknowledged as a duplicate.
    if (createdRecordId) await releaseInbound(actor.payload, createdRecordId)
    // RC4-12 (#69): the invalid-signature quota is keyed on the client
    // key only. The previous code keyed it on the actor id parsed from
    // the UNVERIFIED body, so an attacker could burn a victim actor's
    // quota (or dodge their own) by naming someone else in the body.
    void remoteActorId
    if (!takeNetworkQuota('invalidSignaturesPerHour', audienceClientKey(request.headers)))
      return activityJson(
        { error: 'Federation source is temporarily blocked after invalid requests.' },
        429,
      )
    return activityJson({ error: 'Federation request rejected.' }, 401)
  }
}
