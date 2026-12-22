/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-06 — publishing parity: real-Payload acceptance on a
 * migrations-built PostgreSQL database (gates A20–A22 at the
 * service level; route and browser surfaces are CI's gate).
 *
 * Proves, entirely in harness:
 *   - bulk import applies rows as draft → approved variant →
 *     queue item, and re-importing the same file converges with
 *     zero duplicates (A20 idempotency);
 *   - emergency pause holds a whole scope in one action and
 *     resume restores it — account scope never touches another
 *     account's items (charter: held, never rerouted);
 *   - moving an item onto another item's minute returns the
 *     collision warning (A21);
 *   - the approval binding is enforced twice: scheduling refuses
 *     a variant whose target changed after approval, and the
 *     executor refuses dispatch for a retargeted variant before
 *     any provider call (adopted pre-clear §5);
 *   - evergreen end conditions persist on the queue item the
 *     schedule path creates (stop date + max occurrences);
 *   - next-slot scheduling lands on the account's configured
 *     slot in its own timezone;
 *   - account groups and review comments round-trip through
 *     their collections (schema + rels proof for the migration).
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { socialHash } from '../../src/modules/social/contracts'
import { executeSocialQueueItem } from '../../src/modules/social/tasks'
import {
  applyBulkImport,
  bulkBatchKey,
  bulkRowsFromCsv,
  moveSocialQueueItem,
  nextQueueSlot,
  parseQueueSlotConfig,
  pauseSocialQueueScope,
  resumeSocialQueueScope,
  scheduleApprovedVariant,
} from '../../src/modules/social/publishing'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let actorId = ''
let accountA: any
let accountB: any

const future = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()

const makeAccount = async (label: string, extra: Record<string, unknown> = {}) =>
  payload.create({
    collection: 'social-accounts' as never,
    data: {
      site: siteId,
      displayName: `SOI-06 ${label} ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `${label.toLowerCase()}-${nonce}`,
      capabilityState: 'manual-handoff',
      capabilities: {},
      credentialHealth: 'not-configured',
      ...extra,
    } as never,
    overrideAccess: true,
  }) as Promise<any>

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-06 ${nonce}`,
      slug: `soi06-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  const user: any = await payload.create({
    collection: 'users',
    data: {
      email: `soi06-operator-${nonce}@example.test`,
      password: `soi06-${nonce}-password`,
      name: 'SOI-06 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(user.id)

  accountA = await makeAccount('Alpha')
  accountB = await makeAccount('Beta', {
    queueSlots: {
      timeZone: 'America/Chicago',
      slots: [{ weekday: 1, time: '09:00' }],
    },
  })
})

afterAll(async () => {
  await payload.db.destroy?.()
})

describe('SOI-06 — bulk CSV import (A20)', () => {
  const csv = [
    'account,scheduled_for,timezone,text',
    `Alpha-${nonce},${future(48)},America/Chicago,"First bulk post"`,
    `Beta-${nonce},${future(49)},America/Chicago,"Second bulk post"`,
  ].join('\n')

  it('applies rows and converges on re-import with zero duplicates', async () => {
    const batchKey = bulkBatchKey(csv)
    const { rows } = bulkRowsFromCsv(csv)
    const byRef = new Map([
      [`Alpha-${nonce}`, accountA],
      [`Beta-${nonce}`, accountB],
    ])
    const input = {
      siteId,
      actorId,
      batchKey,
      rows: rows.map((row) => ({ row, account: byRef.get(row.accountRef)! })),
    }

    const first = await applyBulkImport(payload, input)
    expect(first.map((o) => o.outcome)).toEqual(['scheduled', 'scheduled'])

    const queueCount = await payload.count({
      collection: 'social-queue-items' as never,
      where: { account: { in: [String(accountA.id), String(accountB.id)] } },
      overrideAccess: true,
    })
    expect(queueCount.totalDocs).toBe(2)

    const second = await applyBulkImport(payload, input)
    expect(second.map((o) => o.outcome)).toEqual(['already-imported', 'already-imported'])
    const after = await payload.count({
      collection: 'social-queue-items' as never,
      where: { account: { in: [String(accountA.id), String(accountB.id)] } },
      overrideAccess: true,
    })
    expect(after.totalDocs).toBe(2)

    // The imported variant carries the approval binding snapshot.
    const variant: any = await payload.findByID({
      collection: 'social-network-variants' as never,
      id: first[0].variantId,
      depth: 0,
      overrideAccess: true,
    })
    expect(variant.status).toBe('scheduled')
    expect(String(variant.approvedAccountId)).toBe(String(accountA.id))
    expect(variant.approvalHash).toBeTruthy()
  })
})

describe('SOI-06 — emergency pause / resume by scope', () => {
  it('site pause holds everything; account resume restores only its own', async () => {
    const paused = await pauseSocialQueueScope(payload, { siteId, kind: 'site' })
    expect(paused.paused).toBe(2)

    const items = await payload.find({
      collection: 'social-queue-items' as never,
      where: { account: { in: [String(accountA.id), String(accountB.id)] } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(items.docs.every((doc: any) => doc.status === 'paused')).toBe(true)

    const resumed = await resumeSocialQueueScope(payload, {
      siteId,
      kind: 'account',
      accountId: String(accountA.id),
    })
    expect(resumed.resumed).toBe(1)

    expect(paused.itemIds).toHaveLength(2)
    const states = await payload.find({
      collection: 'social-queue-items' as never,
      where: { account: { in: [String(accountA.id), String(accountB.id)] } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    const byAccount = new Map(
      states.docs.map((doc: any) => [String(doc.account?.id ?? doc.account), doc.status]),
    )
    expect(byAccount.get(String(accountA.id))).toBe('scheduled')
    expect(byAccount.get(String(accountB.id))).toBe('paused')

    // Restore: resume the rest for later describes.
    await resumeSocialQueueScope(payload, { siteId, kind: 'site' })
  })
})

describe('SOI-06 — calendar move + collision warning (A21)', () => {
  it('moving an item onto a sibling minute warns; a clear move does not', async () => {
    const items = await payload.find({
      collection: 'social-queue-items' as never,
      where: { account: { equals: String(accountA.id) } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    const mine = items.docs[0] as any

    // A second item for the same account at a known instant.
    const draft: any = await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: siteId,
        title: `SOI-06 move sibling ${nonce}`,
        status: 'approved',
        requiresReview: true,
      } as never,
      overrideAccess: true,
    })
    const text = 'Move sibling'
    const hash = socialHash({ network: 'bluesky', text, linkUrl: null, attachments: [] })
    const variant: any = await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: draft.id,
        account: accountA.id,
        label: 'bluesky variant',
        network: 'bluesky',
        text,
        status: 'approved',
        approvalHash: hash,
        approvedAccountId: String(accountA.id),
        approvedPlacement: null,
        idempotencyKey: `soi06-move-sibling-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    const sibling = await scheduleApprovedVariant(payload, {
      draft,
      variant,
      scheduledFor: future(72),
      timeZone: 'UTC',
    })

    const collided = await moveSocialQueueItem(payload, {
      queueItemId: String(mine.id),
      scheduledFor: String(sibling.scheduledFor),
    })
    expect(collided.warnings.length).toBeGreaterThan(0)

    const clear = await moveSocialQueueItem(payload, {
      queueItemId: String(mine.id),
      scheduledFor: future(96),
    })
    expect(clear.warnings).toEqual([])
    expect(String(clear.item.scheduledFor)).toBeTruthy()
  })
})

describe('SOI-06 — approval binding (pre-clear §5)', () => {
  it('scheduling refuses a variant retargeted after approval', async () => {
    const draft: any = await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: siteId,
        title: `SOI-06 binding ${nonce}`,
        status: 'approved',
        requiresReview: true,
      } as never,
      overrideAccess: true,
    })
    const text = 'Binding check'
    const hash = socialHash({ network: 'bluesky', text, linkUrl: null, attachments: [] })
    const variant: any = await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: draft.id,
        account: accountB.id, // live target is B…
        label: 'bluesky variant',
        network: 'bluesky',
        text,
        status: 'approved',
        approvalHash: hash,
        approvedAccountId: String(accountA.id), // …but approval was for A
        idempotencyKey: `soi06-binding-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    await expect(
      scheduleApprovedVariant(payload, {
        draft,
        variant,
        scheduledFor: future(24),
        timeZone: 'UTC',
      }),
    ).rejects.toThrow(/changed after approval/)
  })

  it('the executor refuses dispatch for a retargeted variant before any provider call', async () => {
    const draft: any = await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: siteId,
        title: `SOI-06 executor binding ${nonce}`,
        status: 'scheduled',
        requiresReview: true,
      } as never,
      overrideAccess: true,
    })
    const text = 'Executor binding check'
    const hash = socialHash({ network: 'bluesky', text, linkUrl: null, attachments: [] })
    const variant: any = await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: draft.id,
        account: accountB.id,
        label: 'bluesky variant',
        network: 'bluesky',
        text,
        status: 'scheduled',
        approvalHash: hash,
        approvedAccountId: String(accountA.id),
        idempotencyKey: `soi06-exec-binding-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    const queue: any = await payload.create({
      collection: 'social-queue-items' as never,
      data: {
        variant: variant.id,
        account: accountB.id,
        scheduledFor: new Date(Date.now() - 60_000).toISOString(),
        timeZone: 'UTC',
        status: 'scheduled',
        idempotencyKey: `scheduled:draft:${draft.id}:${variant.id}:${hash}`,
      } as never,
      overrideAccess: true,
    })
    await expect(
      executeSocialQueueItem(payload, { queueItemId: String(queue.id), workerId: 'soi06-test' }),
    ).rejects.toThrow(/no longer matches its authorization/)
    const after: any = await payload.findByID({
      collection: 'social-queue-items' as never,
      id: queue.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.attemptCount ?? 0).toBe(0)
    expect(after.status).toBe('scheduled')
  })
})

describe('SOI-06 — evergreen end conditions + queue slots', () => {
  it('the schedule path persists stop date and max occurrences on the item', async () => {
    const draft: any = await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: siteId,
        title: `SOI-06 evergreen ${nonce}`,
        status: 'approved',
        requiresReview: true,
      } as never,
      overrideAccess: true,
    })
    const text = 'Evergreen post'
    const hash = socialHash({ network: 'bluesky', text, linkUrl: null, attachments: [] })
    const variant: any = await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: draft.id,
        account: accountA.id,
        label: 'bluesky variant',
        network: 'bluesky',
        text,
        status: 'approved',
        approvalHash: hash,
        approvedAccountId: String(accountA.id),
        idempotencyKey: `soi06-evergreen-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    const stopAt = future(24 * 60)
    const queue = await scheduleApprovedVariant(payload, {
      draft,
      variant,
      scheduledFor: future(24),
      timeZone: 'UTC',
      recurrence: { intervalDays: 7, stopAt, maxOccurrences: 4 },
    })
    expect(queue.recurrenceIntervalDays).toBe(7)
    expect(queue.recurrenceMaxOccurrences).toBe(4)
    expect(new Date(queue.recurrenceStopAt).toISOString()).toBe(stopAt)
    expect(queue.recurrenceSeriesKey).toContain(String(variant.id))
  })

  it('next-slot scheduling resolves the account slot in its timezone', async () => {
    const config = parseQueueSlotConfig((accountB as any).queueSlots)
    expect(config).not.toBeNull()
    const slot = nextQueueSlot(config!, new Date().toISOString(), [])
    expect(slot).toBeTruthy()
    // Slot wall time is Monday 09:00 in America/Chicago.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(slot!))
    const get = (t: string) => parts.find((p) => p.type === t)?.value
    expect(get('weekday')).toBe('Mon')
    expect(get('hour')).toBe('09')
    expect(get('minute')).toBe('00')
  })
})

describe('SOI-06 — account groups + review comments (A22 stores)', () => {
  it('groups round-trip their accounts through the rels table', async () => {
    const group: any = await payload.create({
      collection: 'social-account-groups' as never,
      data: {
        site: siteId,
        label: `Launch set ${nonce}`,
        accounts: [String(accountA.id), String(accountB.id)],
      } as never,
      overrideAccess: true,
    })
    const read: any = await payload.findByID({
      collection: 'social-account-groups' as never,
      id: group.id,
      depth: 0,
      overrideAccess: true,
    })
    expect((read.accounts as any[]).map((a) => String(a?.id ?? a)).sort()).toEqual(
      [String(accountA.id), String(accountB.id)].sort(),
    )
  })

  it('review comments store against a draft with their author', async () => {
    const drafts = await payload.find({
      collection: 'social-drafts' as never,
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const comment: any = await payload.create({
      collection: 'social-review-comments' as never,
      data: {
        site: siteId,
        draft: (drafts.docs[0] as any).id,
        author: actorId,
        body: 'Tighten the second line before this goes out.',
      } as never,
      overrideAccess: true,
    })
    expect(comment.body).toContain('Tighten the second line')
    const listed = await payload.find({
      collection: 'social-review-comments' as never,
      where: { draft: { equals: (drafts.docs[0] as any).id } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(listed.totalDocs).toBeGreaterThanOrEqual(1)
  })
})
