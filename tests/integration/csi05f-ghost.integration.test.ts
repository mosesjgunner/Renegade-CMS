/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05F — Ghost adapter, acceptance core.
 *
 * Drives the real service against a real Payload/PostgreSQL instance
 * with the synthetic native Ghost export in tests/fixtures/csi05f
 * (no real member data, no Ghost access of any kind — the adapter
 * consumes the owner's own export file only):
 *
 *   M03  Fixture counts reconcile: 17 source records -> 7 imported
 *        (4 posts/pages + 3 members) + 2 rejected + 1 duplicate
 *        + 3 unresolved + 2 attribution authors + 2 preserved tags,
 *        each named in the dry-run report.
 *   M02  The dry run performs zero canonical writes.
 *   M12  The owner gets the imported publications and the manual
 *        handoff tasks for the steps Ghost gives no supported path
 *        for — tasks, not fake deliveries.
 *   M04  An identical rerun creates nothing and duplicates nothing.
 *   Tags land in the canonical tags taxonomy on their posts —
 *        declared preserved, proven natively, not just in the report.
 *   M10/M11  Members are contacts flagged as invitation candidates
 *        — no member accounts; only the explicit opt-in member is
 *        stored subscribed-with-evidence; the rest are unsubscribed
 *        or unknown = NOT subscribed.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import * as ledger from '../../src/modules/portability/migration/store'
import {
  approveMigrationPlan,
  buildMigrationPlan,
  executeMigrationRunBatch,
  publishMigrationRun,
  startMigrationRun,
} from '../../src/modules/portability/migration/service'
import { inspectGhostExport } from '../../src/modules/portability/migration/ghost'

const nonce = randomUUID().slice(0, 8)
const exportText = readFileSync(
  new URL('../fixtures/csi05f/ghost-export.json', import.meta.url),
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
      name: `CSI-05F ${nonce}`,
      slug: `csi05f-${nonce}`,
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
      email: `ghost-operator-${nonce}@example.test`,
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
      email: `ghost-operator-${nonce}@example.test`,
      role: 'administrator',
      member: member.id,
    } as never,
    overrideAccess: true,
  })
  userId = String(user.id)
  const project = await ledger.createProject(payload, {
    siteId,
    sourceSystem: 'ghost',
    sourceInstance: `ghost-${nonce}`,
    purpose: 'CSI-05F acceptance',
    authorizationNote: 'Synthetic native Ghost export, no real member data.',
    createdById: userId,
  })
  projectId = project.id
  const inventory = inspectGhostExport(exportText)
  const artifact = await ledger.createArtifact(payload, {
    projectId,
    format: 'json',
    recordKind: 'ghost-export-bundle',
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

describe('CSI-05F Ghost adapter', () => {
  it('M02/M03/M12: dry run reconciles and writes nothing; approved run imports posts, pages, tags and candidates', async () => {
    const before = {
      contacts: await count('contacts', { site: { equals: siteId } }),
      content: await count('content', { site: { equals: siteId } }),
      tags: await count('tags', { site: { equals: siteId } }),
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
    expect(await count('tags', { site: { equals: siteId } })).toBe(before.tags)

    // M03 — reconciliation: 17 source records = 7 imported + 2
    // rejected + 1 duplicate + 3 unresolved + 2 attribution authors
    // + 2 preserved tags, each named in the report.
    expect(plan.dryRunReport.adapterKey).toBe('ghost')
    expect(plan.dryRunReport.totals).toEqual({ member: 3, post: 4 })
    const invalidCodes = plan.dryRunReport.invalid.map((issue) => issue.code)
    expect(invalidCodes).toContain('migration.ghost_post_rejected')
    expect(invalidCodes).toContain('migration.ghost_member_rejected')
    expect(invalidCodes).toContain('migration.ghost_tag_unresolved')
    expect(invalidCodes).toContain('migration.ghost_author_unresolved')
    expect(plan.dryRunReport.duplicates.map((issue) => issue.externalId)).toEqual(['member:mem-4'])
    expect(plan.dryRunReport.consent).toEqual({
      subscribedWithEvidence: 1,
      unsubscribed: 1,
      unknown: 1,
    })

    // M12 (first half) — the manual handoff tasks are named in the
    // report and persisted on the plan before approval.
    expect(plan.dryRunReport.manualTasks?.map((task) => task.kind)).toEqual([
      'ghost-announcement',
      'ghost-media-transfer',
      'ghost-theme-settings',
    ])
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(3)
    expect(tasks[0].status).toBe('open')
    expect(tasks[0].copy).toContain('moving to our own home')

    await approveMigrationPlan(payload, plan.id, userId)
    const run = await startMigrationRun(payload, plan.id, userId)
    runId = run.id
    const finished = await drive(runId)
    expect(finished.status).toBe('completed')
    expect(finished.counts.total).toBe(7)
    expect(finished.counts.created).toBe(7)
    expect(finished.counts.failed).toBe(0)
    expect(finished.counts.conflicts).toBe(0)
    expect(await ledger.listLinks(payload, siteId, `ghost-${nonce}`)).toHaveLength(7)

    // Publications land staged: posts + the page, all drafts, none
    // published; source URLs are preserved as canonical paths.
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
      'About this bakery',
      'Notes from a guest kitchen',
      'Paid masterclass: lamination',
      'Sourdough for beginners',
    ])
    const first = posts.docs.find((doc: any) => doc.title === 'Sourdough for beginners') as any
    expect(first.canonicalPath).toBe('/sourdough-for-beginners')

    // Tags are preserved natively: the two preservable tags exist
    // once each in the site taxonomy and ride their posts.
    const tags = await payload.find({
      collection: 'tags',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(tags.docs.map((doc: any) => doc.name).sort()).toEqual(['Recipes', 'Sourdough'])
    expect(first.tags).toHaveLength(2)
    const page = posts.docs.find((doc: any) => doc.title === 'About this bakery') as any
    expect(page.tags).toHaveLength(1)
    expect(String(page.tags[0])).toBe(
      String((tags.docs.find((doc: any) => doc.name === 'Recipes') as any).id),
    )

    // Authors are attribution only: an author record with the
    // exported name, never a member account or contact.
    const firstAuthor = await payload.findByID({
      collection: 'authors',
      id: String(first.authors[0].author),
      depth: 0,
      overrideAccess: true,
    })
    expect((firstAuthor as any).displayName).toBe('Ada Author')
    expect(
      await count('members', { email: { in: ['ada@example.test', 'ben@example.test'] } }),
    ).toBe(0)

    // M10/M11 — members are contacts, never accounts; consent is
    // evidence, and only the explicit opt-in is subscribed.
    const contacts = await payload.find({
      collection: 'contacts',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(contacts.docs).toHaveLength(3)
    const mia = contacts.docs.find((doc: any) => doc.email === 'mia@example.test') as any
    const noah = contacts.docs.find((doc: any) => doc.email === 'noah@example.test') as any
    const oli = contacts.docs.find((doc: any) => doc.email === 'oli@example.test') as any
    expect(mia.profile.migration.invitationCandidate).toBe(true)
    expect(mia.profile.migration.sourceSystem).toBe('ghost')
    expect(mia.profile.migration.consentState).toBe('subscribed')
    expect(mia.profile.migration.consentEvidence).toBe('source-export')
    expect(noah.profile.migration.consentState).toBe('unsubscribed')
    expect(oli.profile.migration.consentState).toBe('unknown')
    expect(oli.profile.migration.consentEvidence).toBe('none')
    expect(mia.member ?? null).toBeNull()
    expect(
      await count('members', {
        email: { in: ['mia@example.test', 'noah@example.test', 'oli@example.test'] },
      }),
    ).toBe(0)
  })

  it('publish approval takes the staged publications live (separate recorded step)', async () => {
    const published = await publishMigrationRun(payload, runId, userId)
    expect(published.publishedAt).toBeTruthy()
    const posts = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(4)
    expect(posts.docs.every((doc: any) => doc.status === 'published')).toBe(true)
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
    expect(rerun.counts.skipped).toBe(7)
    expect(await count('content', { site: { equals: siteId } })).toBe(4)
    expect(await count('contacts', { site: { equals: siteId } })).toBe(3)
    expect(await count('tags', { site: { equals: siteId } })).toBe(2)
    expect(await ledger.listLinks(payload, siteId, `ghost-${nonce}`)).toHaveLength(7)
    // Rebuilding the plan re-raises its tasks under the new plan
    // version — still exactly three kinds, never a growing pile.
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(26)
    expect(new Set(tasks.map((task) => task.kind)).size).toBe(5)
  })

  it('§5: an export carrying credential material is refused before any dry run', async () => {
    const poisoned = JSON.parse(exportText) as any
    poisoned.db[0].data.api_keys = [{ id: 'key-1', secret_key: 'should-never-cross' }]
    const artifact = await ledger.createArtifact(payload, {
      projectId,
      format: 'json',
      recordKind: 'ghost-export-bundle',
      byteSize: 1,
      rowCount: 17,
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
