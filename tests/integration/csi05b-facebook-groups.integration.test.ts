/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05B — Facebook Groups assisted migration, acceptance core.
 *
 * Drives the real service against a real Payload/PostgreSQL instance
 * with the synthetic supplied bundle in tests/fixtures/csi05b (no
 * real member data, no Facebook access of any kind — the adapter is
 * an assisted workflow over organizer-supplied material only):
 *
 *   M03  Fixture counts reconcile: 16 source records -> 11 imported
 *        + 1 generated welcome post, 3 rejected, 1 duplicate,
 *        1 unresolved, each named in the dry-run report.
 *   M02  The dry run performs zero canonical writes.
 *   M12  The group owner gets the recreated structure (group ->
 *        forum-section, spaces -> forums, welcome post) and the
 *        manual handoff tasks for the steps Facebook gives no
 *        supported path for — tasks, not fake deliveries.
 *   M04  An identical rerun creates nothing and duplicates nothing.
 *   M08  Visibility only narrows: the members-only group's content
 *        is staged in review and publishes at members visibility,
 *        never public.
 *   M10/M11  Candidates are contacts flagged as invitation
 *        candidates — no member accounts, no roles; unknown consent
 *        is stored as NOT subscribed with no consent evidence.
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
import { inspectFacebookGroupBundle } from '../../src/modules/portability/migration/facebook-groups'

const nonce = randomUUID().slice(0, 8)
const bundleText = readFileSync(
  new URL('../fixtures/csi05b/facebook-group-bundle.json', import.meta.url),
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

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-05B ${nonce}`,
      slug: `csi05b-${nonce}`,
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
      email: `fb-operator-${nonce}@example.test`,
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
      email: `fb-operator-${nonce}@example.test`,
      role: 'administrator',
      member: member.id,
    } as never,
    overrideAccess: true,
  })
  userId = String(user.id)
  const project = await ledger.createProject(payload, {
    siteId,
    sourceSystem: 'facebook-groups',
    sourceInstance: `fb-group-${nonce}`,
    purpose: 'CSI-05B acceptance',
    authorizationNote: 'Synthetic supplied bundle, no real member data.',
    createdById: userId,
  })
  projectId = project.id
  const inventory = inspectFacebookGroupBundle(bundleText)
  const artifact = await ledger.createArtifact(payload, {
    projectId,
    format: 'json',
    recordKind: 'facebook-group-bundle',
    byteSize: new TextEncoder().encode(bundleText).byteLength,
    rowCount: inventory.rowCount,
    sourceChecksum: `sha256:fixture-${nonce}`,
    headers: inventory.headers,
    sourceText: bundleText,
  })
  artifactId = artifact.id
})

afterAll(async () => {
  await payload.destroy?.()
})

describe('CSI-05B Facebook Groups adapter', () => {
  it('M02/M03/M12: dry run reconciles and writes nothing; approved run builds the structure and stages everything', async () => {
    const before = {
      contacts: await count('contacts', { site: { equals: siteId } }),
      content: await count('content', { site: { equals: siteId } }),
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
    expect(await count('content', { site: { equals: siteId } })).toBe(before.content)
    expect(await count('forums', { site: { equals: siteId } })).toBe(before.forums)

    // M03 — reconciliation: 16 source records = 11 imported + 3
    // rejected + 1 duplicate + 1 unresolved; the 12th envelope is
    // the generated welcome post, reported as generated.
    expect(plan.dryRunReport.adapterKey).toBe('facebook-groups')
    expect(plan.dryRunReport.totals).toEqual({
      suppression: 1,
      'forum-section': 1,
      forum: 2,
      member: 2,
      post: 4,
      topic: 1,
      reply: 1,
    })
    const invalidCodes = plan.dryRunReport.invalid.map((issue) => issue.code)
    expect(invalidCodes.filter((code) => code === 'migration.facebook_post_rejected')).toHaveLength(
      2,
    )
    expect(invalidCodes).toContain('migration.facebook_candidate_rejected')
    expect(invalidCodes).toContain('migration.facebook_topic_unresolved')
    expect(plan.dryRunReport.duplicates.map((issue) => issue.externalId)).toEqual(['cand-4'])
    expect(plan.dryRunReport.consent).toEqual({
      subscribedWithEvidence: 1,
      unsubscribed: 0,
      unknown: 1,
    })

    // M12 (first half) — the manual handoff tasks are named in the
    // report and persisted on the plan before approval.
    expect(plan.dryRunReport.manualTasks?.map((task) => task.kind)).toEqual([
      'facebook-group-announcement',
      'facebook-group-description-link',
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
    expect(finished.counts.total).toBe(12)
    expect(finished.counts.created).toBe(12)
    expect(finished.counts.failed).toBe(0)
    expect(finished.counts.conflicts).toBe(0)
    expect(await ledger.listLinks(payload, siteId, `fb-group-${nonce}`)).toHaveLength(12)

    // M12 (second half) — the recreated structure, verified natively.
    const sections = await payload.find({
      collection: 'forum-sections',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(sections.docs).toHaveLength(1)
    expect((sections.docs[0] as any).name).toBe('Hill Country Bakers')
    expect(String((sections.docs[0] as any).description)).toContain('Group rules:')
    const forums = await payload.find({
      collection: 'forums',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(forums.docs.map((doc: any) => doc.name).sort()).toEqual(['Announcements', 'Recipes'])

    // Content lands staged: organizer posts + the consented
    // contribution + the welcome post, all drafts, none published.
    const posts = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(4)
    expect(posts.docs.every((doc: any) => doc.status === 'draft')).toBe(true)
    expect(posts.docs.map((doc: any) => doc.title).sort()).toEqual([
      'December bake-along: stollen',
      'Kolache recipe from my grandmother',
      'Starter clinic notes',
      'Welcome to Hill Country Bakers',
    ])
    const kolache = posts.docs.find(
      (doc: any) => doc.title === 'Kolache recipe from my grandmother',
    ) as any
    const kolacheAuthor = await payload.findByID({
      collection: 'authors',
      id: String(kolache.authors[0].author),
      depth: 0,
      overrideAccess: true,
    })
    expect((kolacheAuthor as any).displayName).toBe('Casey Contributor')

    // M08 — the thread is staged in review, not public: the source
    // group is members-only, so nothing here can be public.
    const discussion = await payload.find({
      collection: 'discussions',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(discussion.docs).toHaveLength(1)
    expect((discussion.docs[0] as any).moderationState).toBe('review')
    expect((discussion.docs[0] as any).visibility).not.toBe('public')
    const threadPosts = await payload.find({
      collection: 'discussion-posts',
      where: { discussion: { equals: String(discussion.docs[0].id) } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(threadPosts.docs).toHaveLength(2)

    // M10/M11 — candidates are contacts, never accounts; consent is
    // evidence, and unknown consent is NOT subscribed.
    const contacts = await payload.find({
      collection: 'contacts',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(contacts.docs).toHaveLength(2)
    const alice = contacts.docs.find((doc: any) => doc.email === 'alice@example.test') as any
    const bob = contacts.docs.find((doc: any) => doc.email === 'bob@example.test') as any
    expect(alice.profile.migration.invitationCandidate).toBe(true)
    expect(alice.profile.migration.sourceSystem).toBe('facebook-groups')
    expect(alice.profile.migration.consentState).toBe('subscribed')
    expect(bob.profile.migration.consentState).toBe('unknown')
    expect(bob.profile.migration.consentEvidence).toBe('none')
    expect(alice.member ?? null).toBeNull()
    expect(
      await count('members', { email: { in: ['alice@example.test', 'bob@example.test'] } }),
    ).toBe(0)
    const suppression = await payload.find({
      collection: 'suppressions',
      where: {
        and: [
          { site: { equals: siteId } },
          { emailHash: { equals: audienceDigest('carol@example.test') } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(suppression.docs).toHaveLength(1)
  })

  it('M08: publish approval takes staged records live only at their capped visibility', async () => {
    const published = await publishMigrationRun(payload, runId, userId)
    expect(published.publishedAt).toBeTruthy()
    const discussion = await payload.find({
      collection: 'discussions',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect((discussion.docs[0] as any).moderationState).toBe('clear')
    // The group was members-only: publish lands at members, never public.
    expect((discussion.docs[0] as any).visibility).toBe('members')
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
    expect(rerun.counts.skipped).toBe(12)
    expect(await count('content', { site: { equals: siteId } })).toBe(4)
    expect(await count('contacts', { site: { equals: siteId } })).toBe(2)
    expect(await count('forums', { site: { equals: siteId } })).toBe(2)
    expect(await ledger.listLinks(payload, siteId, `fb-group-${nonce}`)).toHaveLength(12)
    // Rebuilding the plan re-raises its tasks under the new plan
    // version. CSI-05G: the rebuilt plan is a delta plan (a prior
    // run completed), so it also carries the 20 cutover checklist /
    // reversal tasks (kinds cutover + cutover-reversal): 2 adapter
    // tasks per plan x2 plans + 20 cutover tasks = 24 rows, 4 kinds.
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(24)
    expect(new Set(tasks.map((task) => task.kind)).size).toBe(4)
  })

  it('§5: a bundle carrying secret material is refused before any dry run', async () => {
    const poisoned = JSON.parse(bundleText) as any
    poisoned.posts[0].session_cookie = 'should-never-cross'
    const artifact = await ledger.createArtifact(payload, {
      projectId,
      format: 'json',
      recordKind: 'facebook-group-bundle',
      byteSize: 1,
      rowCount: 16,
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
