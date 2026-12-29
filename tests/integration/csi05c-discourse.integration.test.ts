/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05C — Discourse adapter, acceptance core.
 *
 * Drives the real service against a real Payload/PostgreSQL instance
 * with the synthetic supplied export in tests/fixtures/csi05c (no
 * real member data, no Discourse access of any kind — the adapter
 * consumes an owner-supplied structured export only, never the
 * native backup dump):
 *
 *   M03  Fixture counts reconcile: 29 source records -> 14 imported
 *        + 3 opening posts merged into their topics, 6 rejected,
 *        1 duplicate, 5 unresolved, each named in the dry-run report.
 *   M02  The dry run performs zero canonical writes.
 *   M08  Visibility only narrows: restricted-category content is
 *        staged in review and publishes at members, never public;
 *        unlisted topics and hidden replies stay private.
 *   M09  Threading, historical attribution and timestamps are
 *        preserved without impersonation; orphan replies stay
 *        unresolved rather than threaded into invented topics.
 *   M10/M11  Users are contacts flagged as invitation candidates —
 *        no member accounts, no roles; a Discourse export carries
 *        no consent, so everyone is stored NOT subscribed.
 *   §5   An export carrying a password_hash is refused before any
 *        dry run.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { audienceDigest } from '../../src/modules/audience/contracts'
import * as ledger from '../../src/modules/portability/migration/store'
import {
  approveMigrationPlan,
  buildMigrationPlan,
  executeMigrationRunBatch,
  publishMigrationRun,
  startMigrationRun,
} from '../../src/modules/portability/migration/service'
import { inspectDiscourseExport } from '../../src/modules/portability/migration/discourse'

const nonce = randomUUID().slice(0, 8)
const exportText = readFileSync(
  new URL('../fixtures/csi05c/discourse-export.json', import.meta.url),
  'utf8',
)
let payload: Payload
let siteId = ''
let userId = ''
let projectId = ''
let artifactId = ''
let runId = ''

async function count(collection: string, where: Record<string, unknown> = {}) {
  const result = await payload.count({
    collection: collection as never,
    where: where as never,
    overrideAccess: true,
  })
  return result.totalDocs
}

async function drive(run: string, batchSize = 50) {
  let runRow = await ledger.getRun(payload, run)
  for (
    let i = 0;
    i < 12 && runRow && (runRow.status === 'running' || runRow.status === 'queued');
    i++
  ) {
    runRow = await executeMigrationRunBatch(payload, run, batchSize)
  }
  return runRow!
}

async function discussionByTitle(title: string) {
  const found = await payload.find({
    collection: 'discussions',
    where: {
      and: [{ site: { equals: siteId } }, { title: { equals: title } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] as any
}

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-05C ${nonce}`,
      slug: `csi05c-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)
  const member = await payload.create({
    collection: 'members',
    data: {
      email: `discourse-operator-${nonce}@example.test`,
      displayName: 'Migration operator',
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'member-site-roles',
    data: { member: member.id, site: siteId, role: 'community-manager' } as never,
    overrideAccess: true,
  })
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `discourse-operator-${nonce}@example.test`,
      role: 'administrator',
      member: member.id,
    } as never,
    overrideAccess: true,
  })
  userId = String(user.id)
  const project = await ledger.createProject(payload, {
    siteId,
    sourceSystem: 'discourse',
    sourceInstance: `discourse-${nonce}`,
    purpose: 'CSI-05C acceptance',
    authorizationNote: 'Synthetic supplied export, no real member data.',
    createdById: userId,
  })
  projectId = project.id
  const inventory = inspectDiscourseExport(exportText)
  const artifact = await ledger.createArtifact(payload, {
    projectId,
    format: 'json',
    recordKind: 'discourse-bundle',
    byteSize: new TextEncoder().encode(exportText).byteLength,
    rowCount: inventory.rowCount,
    sourceChecksum: `sha256:fixture-${nonce}`,
    headers: inventory.headers,
    sourceText: exportText,
  })
  artifactId = artifact.id
})

afterAll(async () => {
  await payload.destroy?.()
})

describe('CSI-05C Discourse adapter', () => {
  it('M02/M03: dry run reconciles and writes nothing; approved run builds the structure and stages everything', async () => {
    const before = {
      contacts: await count('contacts', { site: { equals: siteId } }),
      discussions: await count('discussions', { site: { equals: siteId } }),
      forums: await count('forums', { site: { equals: siteId } }),
      sections: await count('forum-sections', { site: { equals: siteId } }),
    }

    const plan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'skip',
      datasets: [{ artifactId, mappings: [] }],
    })

    // M02 — the dry run itself changed nothing canonical.
    expect(plan.dryRunReport.canonicalWrites).toBe(0)
    expect(await count('contacts', { site: { equals: siteId } })).toBe(before.contacts)
    expect(await count('discussions', { site: { equals: siteId } })).toBe(before.discussions)
    expect(await count('forums', { site: { equals: siteId } })).toBe(before.forums)
    expect(await count('forum-sections', { site: { equals: siteId } })).toBe(before.sections)

    // M03 — reconciliation: 29 source records = 14 imported + 3
    // opening posts merged into their topics + 6 rejected + 1
    // duplicate + 5 unresolved, each non-imported record named.
    expect(plan.dryRunReport.adapterKey).toBe('discourse')
    expect(plan.dryRunReport.totals).toEqual({
      suppression: 1,
      'forum-section': 1,
      forum: 3,
      member: 3,
      topic: 3,
      reply: 3,
    })
    const invalidCodes = plan.dryRunReport.invalid.map((issue) => issue.code)
    expect(
      invalidCodes.filter((code) => code === 'migration.discourse_topic_rejected'),
    ).toHaveLength(2)
    expect(
      invalidCodes.filter((code) => code === 'migration.discourse_post_rejected'),
    ).toHaveLength(3)
    expect(invalidCodes).toContain('migration.discourse_candidate_rejected')
    expect(invalidCodes).toContain('migration.discourse_topic_unresolved')
    expect(
      invalidCodes.filter((code) => code === 'migration.discourse_reply_unresolved'),
    ).toHaveLength(2)
    expect(
      invalidCodes.filter((code) => code === 'migration.discourse_upload_unresolved'),
    ).toHaveLength(2)
    const pmIssue = plan.dryRunReport.invalid.find((issue) => issue.externalId === 'topic:204')
    expect(pmIssue?.message).toContain('Private communications are excluded')
    expect(plan.dryRunReport.duplicates.map((issue) => issue.externalId)).toEqual(['user:103'])
    // A Discourse export carries no marketing consent: all unknown.
    expect(plan.dryRunReport.consent).toEqual({
      subscribedWithEvidence: 0,
      unsubscribed: 0,
      unknown: 3,
    })

    // The manual handoff tasks are named in the report and persisted
    // on the plan before approval — tasks, never fake deliveries.
    expect(plan.dryRunReport.manualTasks?.map((task) => task.kind)).toEqual([
      'discourse-announcement',
      'discourse-media-transfer',
    ])
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(2)
    expect(tasks[0].status).toBe('open')
    expect(tasks[0].copy).toContain('Hill Country Bakers is moving')

    await approveMigrationPlan(payload, plan.id, userId)
    const run = await startMigrationRun(payload, plan.id, userId)
    runId = run.id
    const finished = await drive(runId)
    expect(finished.status).toBe('completed')
    expect(finished.counts.total).toBe(14)
    expect(finished.counts.created).toBe(14)
    expect(finished.counts.failed).toBe(0)
    expect(finished.counts.conflicts).toBe(0)
    expect(await ledger.listLinks(payload, siteId, `discourse-${nonce}`)).toHaveLength(14)

    // The recreated structure, verified natively: the instance is
    // the section; categories are forums; the subcategory keeps its
    // parent link.
    const sections = await payload.find({
      collection: 'forum-sections',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(sections.docs).toHaveLength(1)
    expect((sections.docs[0] as any).name).toBe('Hill Country Bakers')
    const forums = await payload.find({
      collection: 'forums',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(forums.docs.map((doc: any) => doc.name).sort()).toEqual([
      'Crew Lounge',
      'General Discussion',
      'Recipes',
    ])
    const general = forums.docs.find((doc: any) => doc.name === 'General Discussion') as any
    const crew = forums.docs.find((doc: any) => doc.name === 'Crew Lounge') as any
    expect(String(crew.parent)).toBe(String(general.id))

    // M08/M09 — threads land staged in review at narrowed
    // visibility; threading and attribution are real.
    const open = await discussionByTitle('Sourdough starters, troubleshooting')
    expect(open.moderationState).toBe('review')
    expect(open.visibility).toBe('public')
    const threadPosts = await payload.find({
      collection: 'discussion-posts',
      where: { discussion: { equals: String(open.id) } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const ordered = [...threadPosts.docs].sort(
      (a: any, b: any) => a.displayOrder - b.displayOrder,
    ) as any[]
    expect(ordered).toHaveLength(3)
    expect(String(ordered[0].body)).toContain('Pin your starter questions here')
    // The nested reply points at its actual parent post (M09).
    expect(String(ordered[2].parent)).toBe(String(ordered[1].id))
    const openingAuthor = await payload.findByID({
      collection: 'authors',
      id: String(ordered[0].authorGuest),
      depth: 0,
      overrideAccess: true,
    })
    expect((openingAuthor as any).displayName).toBe('Alice Able')

    const crewThread = await discussionByTitle('Secret sauce ratios')
    expect(crewThread.moderationState).toBe('review')
    expect(crewThread.visibility).not.toBe('public')
    const unlisted = await discussionByTitle('Unlisted announcement draft')
    expect(unlisted.visibility).toBe('private')
    // The private message and the deleted topic never landed.
    expect(await discussionByTitle('A private question')).toBeUndefined()
    expect(await discussionByTitle('A deleted announcement')).toBeUndefined()
    expect(await count('discussions', { site: { equals: siteId } })).toBe(3)

    // M10/M11 — users are contacts, never accounts; consent is
    // unknown = NOT subscribed, with no consent evidence; staff
    // flags created no roles.
    const contacts = await payload.find({
      collection: 'contacts',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(contacts.docs).toHaveLength(3)
    for (const contact of contacts.docs as any[]) {
      expect(contact.profile.migration.invitationCandidate).toBe(true)
      expect(contact.profile.migration.sourceSystem).toBe('discourse')
      expect(contact.profile.migration.consentState).toBe('unknown')
      expect(contact.profile.migration.consentEvidence).toBe('none')
      expect(contact.member ?? null).toBeNull()
    }
    expect(
      await count('members', {
        email: { in: ['alice@example.test', 'bob@example.test', 'carol@example.test'] },
      }),
    ).toBe(0)
    const suppression = await payload.find({
      collection: 'suppressions',
      where: {
        and: [
          { site: { equals: siteId } },
          { emailHash: { equals: audienceDigest('dave@example.test') } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(suppression.docs).toHaveLength(1)
  })

  it('M08: publish approval takes staged records live only at their narrowed visibility', async () => {
    const published = await publishMigrationRun(payload, runId, userId)
    expect(published.publishedAt).toBeTruthy()
    const open = await discussionByTitle('Sourdough starters, troubleshooting')
    expect(open.moderationState).toBe('clear')
    expect(open.visibility).toBe('public')
    // The restricted category's thread publishes at members, never public.
    const crewThread = await discussionByTitle('Secret sauce ratios')
    expect(crewThread.moderationState).toBe('clear')
    expect(crewThread.visibility).toBe('members')
    // The unlisted topic stays private even after publish approval.
    const unlisted = await discussionByTitle('Unlisted announcement draft')
    expect(unlisted.visibility).toBe('private')
  })

  it('M04: an identical rerun creates nothing and duplicates nothing', async () => {
    const plan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'skip',
      datasets: [{ artifactId, mappings: [] }],
    })
    await approveMigrationPlan(payload, plan.id, userId)
    const rerun = await drive((await startMigrationRun(payload, plan.id, userId)).id)
    expect(rerun.status).toBe('completed')
    expect(rerun.counts.created).toBe(0)
    expect(rerun.counts.skipped).toBe(14)
    expect(await count('discussions', { site: { equals: siteId } })).toBe(3)
    expect(await count('contacts', { site: { equals: siteId } })).toBe(3)
    expect(await count('forums', { site: { equals: siteId } })).toBe(3)
    expect(await ledger.listLinks(payload, siteId, `discourse-${nonce}`)).toHaveLength(14)
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(24)
    expect(new Set(tasks.map((task) => task.kind)).size).toBe(4)
  })

  it('§5: an export carrying credential material is refused before any dry run', async () => {
    const poisoned = JSON.parse(exportText) as any
    poisoned.users[0].password_hash = 'should-never-cross'
    const artifact = await ledger.createArtifact(payload, {
      projectId,
      format: 'json',
      recordKind: 'discourse-bundle',
      byteSize: 1,
      rowCount: 29,
      sourceChecksum: `sha256:poisoned-${nonce}`,
      headers: [],
      sourceText: JSON.stringify(poisoned),
    })
    await expect(
      buildMigrationPlan(payload, {
        projectId,
        conflictPolicy: 'skip',
        datasets: [{ artifactId: artifact.id, mappings: [] }],
      }),
    ).rejects.toThrow(/secret material/)
  })
})
