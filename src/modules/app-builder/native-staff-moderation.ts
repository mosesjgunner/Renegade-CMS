import { createHash, createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import {
  currentStaffGrant,
  effectiveStaffModeration,
  eligibleStaff,
} from './native-staff-dashboard'
import { loadConfig } from '../core/config'
import {
  canManageRoom,
  listRoomMessagesInTransaction,
  requireRoomAccess,
  type RoomQuery,
} from '../community/rooms'
import {
  moderateRoomInTransaction,
  type RoomModerationInput,
} from '../community/room-participation'
import { CommunityError } from '../community/service'

const uuid = z.string().uuid()
const revision = z.number().int().positive()
const Base = { specRevision: revision, permissionRevision: revision }
const Input = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('rooms'),
    specRevision: revision,
    permissionRevision: revision.optional(),
    after: uuid.optional(),
  }),
  z.strictObject({
    ...Base,
    action: z.literal('review'),
    roomId: uuid,
    afterSequence: z.number().int().nonnegative().max(2147483647).optional(),
  }),
  z.strictObject({
    ...Base,
    action: z.literal('decide'),
    roomId: uuid,
    targetId: uuid,
    decision: z.enum(['pin', 'unpin', 'remove', 'approve-speaker', 'decline-speaker']),
    reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((v) => !/[\u0000-\u001f\u007f]/u.test(v)),
    idempotencyKey: uuid,
  }),
])
const visibleMessageSnapshot = (item: Record<string, unknown>) => [
  String(item.id),
  Number(item.sequence_number),
  String(item.sender_id ?? ''),
  String(item.body_html ?? ''),
  String(item.created_at ?? ''),
  Boolean(item.room_question),
  (Array.isArray(item.attachments) ? item.attachments : [])
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id))),
]
const reviewableMessage = (item: Record<string, unknown>) =>
  !!item.sender_id &&
  typeof item.body_html === 'string' &&
  Buffer.byteLength(item.body_html) <= 16384 &&
  Array.isArray(item.attachments) &&
  item.attachments.length <= 20
const hmac = (v: unknown) =>
  createHmac('sha256', loadConfig().payloadSecret).update(canonicalAppJSON(v)).digest('hex')

/** Native moderator identity is the actual linked community member, never the
 * global CMS owner ID or a caller-supplied subject. Room authority and normal
 * visibility are checked under the same transaction as the mutation and reason. */
export async function nativeStaffModeration(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  access: string,
  raw: unknown,
) {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    input.specRevision !== spec.revision ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return { status: 404 }
  const db = await appNativePool(payload).connect()
  const query: RoomQuery = db.query.bind(db)
  try {
    await db.query('BEGIN')
    const reject = async (status: number) => {
      await db.query('ROLLBACK')
      return { status }
    }
    const device = (
      await db.query<{ member_id: string }>(
        `SELECT u.member_id FROM app_builder_native_devices d
      JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN admin_sessions s ON s.id=d.session_id AND s.user_id=d.actor_id
      JOIN users u ON u.id=d.actor_id JOIN members m ON m.id=u.member_id
      JOIN sites site ON site.id=d.site_id JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=$1 AND d.actor_id=$2 AND d.session_id=$3 AND d.site_id=$4 AND d.app_id=$5 AND d.revision=$6 AND d.origin=$7
      AND d.audience='staff' AND d.access_hash=$8 AND d.access_expires_at>clock_timestamp() AND d.refresh_expires_at>clock_timestamp()
      AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND a.latest_revision=d.revision AND site.lifecycle='active' AND p.verified_until>clock_timestamp()
      AND u.role IN ('owner','administrator','staff') AND m.status='active'
      FOR UPDATE OF d FOR SHARE OF a,s,u,m,site,p`,
        [
          actor.deviceId,
          actor.actorId,
          actor.sessionId,
          spec.siteId,
          spec.appId,
          spec.revision,
          spec.origin,
          createHash('sha256').update(access, 'ascii').digest('hex'),
        ],
      )
    ).rows[0]
    if (!device || !(await eligibleStaff(payload, spec, actor.actorId))) return await reject(404)
    await db.query('SELECT id FROM member_site_roles WHERE site_id=$1 AND member_id=$2 FOR SHARE', [
      spec.siteId,
      device.member_id,
    ])
    const grant = await currentStaffGrant(db, spec, actor.actorId)
    if (!grant || !effectiveStaffModeration(grant, spec)) return await reject(404)
    if (input.permissionRevision !== undefined && grant.revision !== input.permissionRevision)
      return await reject(409)
    const scope = [
      spec.siteId,
      spec.appId,
      spec.origin,
      spec.revision,
      grant.revision,
      actor.actorId,
      actor.deviceId,
      device.member_id,
    ]
    const envelope = {
      protocol: APP_PROTOCOL,
      audience: 'staff' as const,
      siteId: spec.siteId,
      appId: spec.appId,
      specRevision: spec.revision,
      permissionRevision: grant.revision,
    }
    const active = async () => {
      const current = await resolveNativeApp(
        payload,
        new URL(spec.origin).host,
        'staff',
        spec.appId,
      )
      const validDevice = await db.query(
        'SELECT id FROM app_builder_native_devices WHERE id=$1 AND revoked_at IS NULL AND access_expires_at>clock_timestamp() AND refresh_expires_at>clock_timestamp()',
        [actor.deviceId],
      )
      return (
        validDevice.rows.length === 1 &&
        current?.revision === spec.revision &&
        current.origin === spec.origin &&
        (await checkNativeActor(payload, spec, actor))
      )
    }
    if (input.action === 'rooms') {
      const candidates = (
        await db.query<{ id: string; title: string }>(
          `SELECT c.id,c.title FROM room_bindings b JOIN conversations c ON c.id=b.conversation_id AND c.site_id=b.site_id
        WHERE b.site_id=$1 AND ($3::uuid IS NULL OR c.id>$3) AND c.status='active'
        AND EXISTS (SELECT 1 FROM room_audience(c.id,$2) WHERE can_read)
        AND (EXISTS (SELECT 1 FROM member_site_roles r WHERE r.site_id=b.site_id AND r.member_id=$2 AND r.role IN ('moderator','community-manager'))
          OR EXISTS (SELECT 1 FROM group_memberships gm WHERE gm.group_id=b.group_id AND gm.member_id=$2 AND gm.status='active' AND gm.role IN ('owner','admin','moderator'))
          OR (b.group_id IS NULL AND b.mode='theater' AND b.created_by_member_id=$2 AND b.event_id IS NULL AND b.content_id IS NULL AND b.discussion_id IS NULL AND b.access_policy IN ('members','public')))
        ORDER BY c.id LIMIT 21`,
          [spec.siteId, device.member_id, input.after ?? null],
        )
      ).rows
      const rooms = []
      for (const candidate of candidates.slice(0, 20)) {
        const viewer = {
          siteId: spec.siteId,
          conversationId: candidate.id,
          memberId: device.member_id,
        }
        const aud = await requireRoomAccess(query, viewer, 'read').catch(() => null)
        if (aud?.binding && (await canManageRoom(query, aud.binding, viewer.memberId, true)))
          rooms.push(candidate)
      }
      if (!(await active())) return await reject(404)
      await db.query('COMMIT')
      return {
        status: 200,
        data: { ...envelope, rooms, nextCursor: candidates.length > 20 ? candidates[19].id : null },
      }
    }
    const viewer = { siteId: spec.siteId, conversationId: input.roomId, memberId: device.member_id }
    const room = (
      await db.query<{
        group_id: string | null
        pinned_message_id: string | null
        content_id: string | null
        access_policy: string
        snapshot: string
      }>(
        `SELECT group_id,pinned_message_id,content_id,access_policy,encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex') AS snapshot
      FROM room_bindings b WHERE conversation_id=$1 AND site_id=$2 FOR UPDATE`,
        [input.roomId, spec.siteId],
      )
    ).rows[0]
    if (!room) return await reject(404)
    if (room.group_id) {
      await db.query('SELECT id FROM groups WHERE id=$1 AND site_id=$2 FOR SHARE', [
        room.group_id,
        spec.siteId,
      ])
      await db.query(
        'SELECT id FROM group_memberships WHERE group_id=$1 AND member_id=$2 FOR SHARE',
        [room.group_id, device.member_id],
      )
    }
    await db.query(
      'SELECT conversation_id FROM room_invitations WHERE conversation_id=$1 AND member_id=$2 FOR SHARE',
      [input.roomId, device.member_id],
    )
    // All directly referenced audience authorities share-lock through the
    // action/receipt commit; a competing downgrade wins before we recheck or
    // waits until the already-authorized action commits.
    await db.query(
      'SELECT conversation_id FROM room_event_attendees WHERE conversation_id=$1 AND member_id=$2 FOR SHARE',
      [input.roomId, device.member_id],
    )
    if (room.content_id)
      await db.query('SELECT id FROM content WHERE id=$1 AND site_id=$2 FOR SHARE', [
        room.content_id,
        spec.siteId,
      ])
    const podcastOwners = await db.query(
      `SELECT e.id FROM podcast_episodes e JOIN podcast_shows s ON s.id=e.show_id AND s.site_id=$2
      WHERE e.site_id=$2 AND lower(e.live_room->>'roomId')=$1 FOR SHARE OF e,s`,
      [input.roomId, spec.siteId],
    )
    if (room.access_policy === 'paid' || room.content_id || podcastOwners.rows.length) {
      const entitlements = await db.query(
        `SELECT e.id FROM entitlements e JOIN supporters s ON s.id=e.supporter_id
        WHERE e.site_id=$1 AND s.member_id=$2 AND e.revoked_at IS NULL AND e."limit" IS NULL
        AND e.starts_at<=clock_timestamp() AND (e.ends_at IS NULL OR e.ends_at>clock_timestamp())
        ORDER BY e.id LIMIT 501 FOR SHARE OF e,s`,
        [spec.siteId, device.member_id],
      )
      if (entitlements.rows.length > 500) return await reject(429)
    }
    const authorized = async () => {
      const aud = await requireRoomAccess(query, viewer, 'read').catch(() => null)
      return Boolean(
        aud?.binding && (await canManageRoom(query, aud.binding, viewer.memberId, true)),
      )
    }
    if (!(await authorized())) return await reject(404)
    const bind = (decision: string, target: string, snapshot: unknown) =>
      hmac(['staff-room-review-v1', scope, input.roomId, room.snapshot, decision, target, snapshot])
    const snapshotMessage = async (id: string) => {
      const row = (
        await db.query<{ id: string; sequence_number: number; snapshot: string }>(
          `SELECT m.id,m.sequence_number,encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') AS snapshot
        FROM messages m WHERE m.id=$1 AND m.conversation_id=$2 AND m.kind='member' AND m.room_removed_at IS NULL FOR UPDATE`,
          [id, input.roomId],
        )
      ).rows[0]
      if (!row) return null
      await db.query('SELECT id FROM message_attachments WHERE message_id=$1 FOR SHARE', [id])
      const visible = await listRoomMessagesInTransaction(query, {
        ...viewer,
        afterSequence: row.sequence_number - 1,
        limit: 1,
      })
      const item = visible.messages.find((m) => String(m.id) === id)
      return item && reviewableMessage(item)
        ? { row, item, snapshot: visibleMessageSnapshot(item) }
        : null
    }
    const snapshotSpeaker = async (id: string) =>
      (
        await db.query<{ member_id: string; status: string; requested_at: string }>(
          `SELECT member_id,status,requested_at::text AS requested_at FROM room_speaker_requests
      WHERE conversation_id=$1 AND member_id=$2 AND status='pending' FOR UPDATE`,
          [input.roomId, id],
        )
      ).rows[0]
    if (input.action === 'review') {
      const title = (
        await db.query<{ title: string }>(
          'SELECT title FROM conversations WHERE id=$1 AND site_id=$2',
          [input.roomId, spec.siteId],
        )
      ).rows[0]
      if (!title) return await reject(404)
      const chat = await listRoomMessagesInTransaction(query, {
        ...viewer,
        afterSequence: input.afterSequence ?? 0,
        limit: 21,
      })
      const messages = []
      for (const item of chat.messages.slice(0, 20)) {
        if (!reviewableMessage(item)) continue
        const id = String(item.id)
        const decisions = ['pin', 'remove', ...(room.pinned_message_id === id ? ['unpin'] : [])]
        messages.push({
          id,
          sequence: Number(item.sequence_number),
          bodyHtml: String(item.body_html ?? ''),
          attachments: item.attachments,
          decisions: decisions.map((decision) => ({
            decision,
            reviewDigest: bind(decision, id, visibleMessageSnapshot(item)),
          })),
        })
      }
      const speakers = (
        await db.query<{ member_id: string; status: string; requested_at: string }>(
          `SELECT member_id,status,requested_at::text AS requested_at FROM room_speaker_requests
        WHERE conversation_id=$1 AND status='pending' ORDER BY room_speaker_requests.requested_at,member_id LIMIT 20`,
          [input.roomId],
        )
      ).rows
      if (!(await authorized()) || !(await active())) return await reject(404)
      await db.query('COMMIT')
      return {
        status: 200,
        data: {
          ...envelope,
          room: { id: input.roomId, title: title.title },
          messages,
          nextSequence:
            chat.messages.length > 20 ? Number(chat.messages[19].sequence_number) : null,
          speakerRequests: speakers.map((row) => ({
            id: row.member_id,
            requestedAt: row.requested_at,
            decisions: ['approve-speaker', 'decline-speaker'].map((decision) => ({
              decision,
              reviewDigest: bind(decision, row.member_id, row),
            })),
          })),
        },
      }
    }
    const digest = hmac(['staff-room-action-v1', scope, input])
    const prior = (
      await db.query<{ digest: string; result: unknown }>(
        'SELECT digest,result FROM app_builder_staff_moderation_receipts WHERE device_id=$1 AND idempotency_key=$2',
        [actor.deviceId, input.idempotencyKey],
      )
    ).rows[0]
    if (prior) {
      if (prior.digest !== digest) return await reject(409)
      if (!(await active()) || !(await authorized())) return await reject(404)
      await db.query('COMMIT')
      return { status: 200, data: prior.result }
    }
    const count = (
      await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM app_builder_staff_moderation_receipts WHERE device_id=$1',
        [actor.deviceId],
      )
    ).rows[0]
    if (count.count >= 1000) return await reject(429)
    const speaker = input.decision === 'approve-speaker' || input.decision === 'decline-speaker'
    const target = speaker
      ? await snapshotSpeaker(input.targetId)
      : await snapshotMessage(input.targetId)
    if (!target) return await reject(404)
    if (input.decision === 'unpin' && room.pinned_message_id !== input.targetId)
      return await reject(409)
    const snapshot = 'snapshot' in target ? target.snapshot : target
    if (input.reviewDigest !== bind(input.decision, input.targetId, snapshot))
      return await reject(409)
    const canonical: RoomModerationInput = { action: input.decision, targetId: input.targetId }
    await moderateRoomInTransaction(query, viewer, canonical)
    if (!(await authorized()) || !(await active())) return await reject(404)
    const audit = (
      await db.query<{ id: string }>(
        `INSERT INTO room_moderation_audit(site_id,conversation_id,actor_member_id,actor_user_id,action,target_id,reason,review_digest)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          spec.siteId,
          input.roomId,
          device.member_id,
          actor.actorId,
          input.decision,
          input.targetId,
          input.reason,
          input.reviewDigest,
        ],
      )
    ).rows[0]
    const data = {
      ...envelope,
      roomId: input.roomId,
      targetId: input.targetId,
      decision: input.decision,
      auditId: audit.id,
    }
    await db.query(
      'INSERT INTO app_builder_staff_moderation_receipts(device_id,idempotency_key,digest,result) VALUES($1,$2,$3,$4::jsonb)',
      [actor.deviceId, input.idempotencyKey, digest, JSON.stringify(data)],
    )
    await db.query('COMMIT')
    return { status: 200, data }
  } catch (e) {
    await db.query('ROLLBACK')
    if (e instanceof CommunityError) return { status: e.status === 403 ? 404 : e.status }
    throw e
  } finally {
    db.release()
  }
}
