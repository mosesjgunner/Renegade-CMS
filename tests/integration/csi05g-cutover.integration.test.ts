/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05G — cutover acceptance, Half A (in-engine), on a real
 * Payload/PostgreSQL instance in the CSI-05A fixture style:
 *
 *   A1  A second plan on a migrated project reports the four delta
 *       cases exactly and reconciles to source + ledger totals;
 *       missing-from-source records are byte-identical after the
 *       delta run (report-only, proven).
 *   A2  The delta run creates only the new, applies changed only per
 *       conflict policy with the local-edit guard intact, and skips
 *       the unchanged; canonical counts move by the reported deltas.
 *   A3  Publishing a delta run flips only that run's records; a later
 *       unpublished run's records stay staged.
 *   A4  A publish fault-injected mid-loop leaves the run unpublished;
 *       re-invoking publish converges with no duplicates.
 *   A5  A delta run driven in small batches checkpoints at the last
 *       committed batch; resuming completes exactly the remainder.
 *   B2  The delta plan persists the cutover checklist + reversal
 *       procedure as manual tasks, incl. the mail guardrail and the
 *       cannot-be-undone list.
 */
import { randomUUID } from 'node:crypto'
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
import type { MigrationFieldMapping } from '../../src/modules/portability/migration/contracts'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let userId = ''
let projectId = ''

const MEMBERS_V1 = `id,email,name,optin,joined
u1,alice-${nonce}@example.test,Alice A,subscribed,2023-01-15
u2,bob-${nonce}@example.test,Bob B,,2023-02-01
`
const POSTS_V1 = `id,title,body,slug,author,url,created
p1,Hello World,First post body,hello-world-${nonce},u1,/articles/hello-world-${nonce},2023-05-01
p2,Second Post,More body,second-post-${nonce},,/articles/second-post-${nonce},2023-05-02
`
// v2: u1 unchanged, u2 changed, u3 new; p1 changed, p3 new; p2 missing from source.
const MEMBERS_V2 = `id,email,name,optin,joined
u1,alice-${nonce}@example.test,Alice A,subscribed,2023-01-15
u2,bob-${nonce}@example.test,Bob B Renamed,,2023-02-01
u3,carol-${nonce}@example.test,Carol C,,2023-03-01
`
const POSTS_V2 = `id,title,body,slug,author,url,created
p1,Hello World,First post body REVISED,hello-world-${nonce},u1,/articles/hello-world-${nonce},2023-05-01
p3,Third Post,Third body,third-post-${nonce},,/articles/third-post-${nonce},2023-05-03
`
const POSTS_V3 = `id,title,body,slug,author,url,created
p4,Fourth Post,Fourth body,fourth-post-${nonce},,/articles/fourth-post-${nonce},2023-05-04
`
const POSTS_V4 = `id,title,body,slug,author,url,created
p5,Fifth Post,Fifth body,fifth-post-${nonce},,/articles/fifth-post-${nonce},2023-05-05
p6,Sixth Post,Sixth body,sixth-post-${nonce},,/articles/sixth-post-${nonce},2023-05-06
p7,Seventh Post,Seventh body,seventh-post-${nonce},,/articles/seventh-post-${nonce},2023-05-07
p8,Eighth Post,Eighth body,eighth-post-${nonce},,/articles/eighth-post-${nonce},2023-05-08
p9,Ninth Post,Ninth body,ninth-post-${nonce},,/articles/ninth-post-${nonce},2023-05-09
p10,Tenth Post,Tenth body,tenth-post-${nonce},,/articles/tenth-post-${nonce},2023-05-10
`

const map = (
  pairs: [string, string, MigrationFieldMapping['transform']][],
): MigrationFieldMapping[] =>
  pairs.map(([source, target, transform]) => ({ source, target, transform }))
const MEMBER_MAP = map([
  ['id', 'externalId', 'copy'],
  ['email', 'email', 'email'],
  ['name', 'displayName', 'copy'],
  ['optin', 'consentState', 'consent'],
  ['joined', 'createdAt', 'date'],
])
const POST_MAP = map([
  ['id', 'externalId', 'copy'],
  ['title', 'title', 'copy'],
  ['body', 'body', 'copy'],
  ['slug', 'slug', 'slug'],
  ['author', 'authorRef', 'copy'],
  ['url', 'legacyUrl', 'copy'],
  ['created', 'createdAt', 'date'],
])

async function addArtifact(kind: 'member' | 'post', text: string, headers: string[], tag: string) {
  return ledger.createArtifact(payload, {
    projectId,
    format: 'csv',
    recordKind: kind,
    byteSize: new TextEncoder().encode(text).byteLength,
    rowCount: text.trim().split('\n').length - 1,
    sourceChecksum: `sha256:fixture-${nonce}-${tag}`,
    headers,
    sourceText: text,
  })
}

async function buildPlan(datasets: { artifactId: string; mappings: MigrationFieldMapping[] }[]) {
  return buildMigrationPlan(payload, { projectId, conflictPolicy: 'update', datasets })
}
async function drive(run: string, batchSize = 50) {
  let runRow = await ledger.getRun(payload, run)
  for (
    let i = 0;
    i < 20 && runRow && (runRow.status === 'running' || runRow.status === 'queued');
    i++
  )
    runRow = await executeMigrationRunBatch(payload, run, batchSize)
  return runRow!
}
async function contentBySlug(slug: string) {
  const found = await payload.find({
    collection: 'content',
    where: { and: [{ site: { equals: siteId } }, { slug: { equals: slug } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] as any
}
async function count(collection: string) {
  const result = await payload.count({
    collection: collection as never,
    where: { site: { equals: siteId } } as never,
    overrideAccess: true,
  })
  return result.totalDocs
}

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-05G ${nonce}`,
      slug: `csi05g-${nonce}`,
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
      email: `operator-${nonce}@example.test`,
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
      email: `operator-${nonce}@example.test`,
      role: 'administrator',
      member: member.id,
    } as never,
    overrideAccess: true,
  })
  userId = String(user.id)
  const project = await ledger.createProject(payload, {
    siteId,
    sourceSystem: 'generic-export',
    sourceInstance: `legacy-${nonce}`,
    purpose: 'CSI-05G acceptance',
    authorizationNote: 'Synthetic fixtures, no real member data.',
    createdById: userId,
  })
  projectId = project.id
})

afterAll(async () => {
  await payload.destroy?.()
})

describe('CSI-05G cutover (Half A)', () => {
  it('first import: not a delta, no cutover tasks, publishes per-run', async () => {
    const members = await addArtifact(
      'member',
      MEMBERS_V1,
      ['id', 'email', 'name', 'optin', 'joined'],
      'm1',
    )
    const posts = await addArtifact(
      'post',
      POSTS_V1,
      ['id', 'title', 'body', 'slug', 'author', 'url', 'created'],
      'p1',
    )
    const plan = await buildPlan([
      { artifactId: members.id, mappings: MEMBER_MAP },
      { artifactId: posts.id, mappings: POST_MAP },
    ])
    expect(plan.dryRunReport.delta!.isDelta).toBe(false)
    expect(plan.dryRunReport.delta).toMatchObject({
      new: 4,
      changed: 0,
      unchanged: 0,
      missingFromSource: 0,
    })
    expect(await ledger.listManualTasks(payload, projectId)).toHaveLength(0)
    await approveMigrationPlan(payload, plan.id, userId)
    const run = await drive((await startMigrationRun(payload, plan.id, userId)).id)
    expect(run.status).toBe('completed')
    expect(run.counts.created).toBe(4)
    const published = await publishMigrationRun(payload, run.id, userId)
    expect(published.publishedAt).toBeTruthy()
    expect((await contentBySlug(`hello-world-${nonce}`)).status).toBe('published')
    expect((await contentBySlug(`second-post-${nonce}`)).status).toBe('published')
  })

  it('A1+A2+B2: delta plan reports four cases; run applies policy, guard holds, missing untouched', async () => {
    const members = await addArtifact(
      'member',
      MEMBERS_V2,
      ['id', 'email', 'name', 'optin', 'joined'],
      'm2',
    )
    const posts = await addArtifact(
      'post',
      POSTS_V2,
      ['id', 'title', 'body', 'slug', 'author', 'url', 'created'],
      'p2',
    )
    const plan = await buildPlan([
      { artifactId: members.id, mappings: MEMBER_MAP },
      { artifactId: posts.id, mappings: POST_MAP },
    ])
    const delta = plan.dryRunReport.delta!
    expect(delta.isDelta).toBe(true)
    expect(delta).toMatchObject({ new: 2, changed: 2, unchanged: 1, missingFromSource: 1 })
    expect(delta.missing).toEqual([{ recordType: 'post', externalId: 'p2' }])
    // Reconcile: new+changed+unchanged = source envelopes (5);
    // unchanged+changed+missing = ledger rows (4).
    expect(delta.new + delta.changed + delta.unchanged).toBe(5)
    expect(delta.unchanged + delta.changed + delta.missingFromSource).toBe(4)
    expect(plan.dryRunReport.charter!.mapping.M15).toContain('deletion is disabled')

    // B2: the delta plan persists the cutover checklist + reversal.
    const tasks = await ledger.listManualTasks(payload, projectId)
    expect(tasks).toHaveLength(20)
    expect(new Set(tasks.map((task) => task.kind))).toEqual(
      new Set(['cutover', 'cutover-reversal']),
    )
    const allText = tasks.map((task) => `${task.title} ${task.detail}`).join('\n')
    expect(allText).toContain('MX')
    expect(allText).toContain('SPF')
    expect(allText).toContain('DKIM')
    expect(allText).toContain('DMARC')
    expect(allText).toContain('NEVER touches mail records')
    expect(allText).toContain('Sent invitations and emails cannot be unsent')
    expect(allText).toContain('No real domain')

    // Snapshot the missing-from-source record before the delta run.
    const p2Before = await contentBySlug(`second-post-${nonce}`)
    const p2Snapshot = JSON.stringify(p2Before)

    await approveMigrationPlan(payload, plan.id, userId)
    // Local edit to p1 after import: the update policy must refuse.
    const p1 = await contentBySlug(`hello-world-${nonce}`)
    await payload.update({
      collection: 'content',
      id: p1.id,
      overrideAccess: true,
      data: { title: 'Hello World — edited locally' } as never,
    })
    const contactsBefore = await count('contacts')
    const contentBefore = await count('content')
    const run = await drive((await startMigrationRun(payload, plan.id, userId)).id)
    expect(run.status).toBe('completed')
    expect(run.counts.created).toBe(2) // u3 + p3, exactly the reported new
    expect(run.counts.updated).toBe(1) // u2 only; p1 conflicts on the local-edit guard
    expect(run.counts.skipped).toBe(1) // u1 unchanged
    expect(run.counts.conflicts).toBe(1)
    expect(await count('contacts')).toBe(contactsBefore + 1)
    expect(await count('content')).toBe(contentBefore + 1)
    // The locally edited record was never overwritten.
    expect((await contentBySlug(`hello-world-${nonce}`)).title).toBe('Hello World — edited locally')
    // A1 report-only proof: the missing record is byte-identical.
    expect(JSON.stringify(await contentBySlug(`second-post-${nonce}`))).toBe(p2Snapshot)
    // Stash for A3/A4.
    ;(globalThis as any).__csi05gRun2 = run.id
  })

  it('A3: publishing the delta run flips only its records; a later run stays staged', async () => {
    const posts = await addArtifact(
      'post',
      POSTS_V3,
      ['id', 'title', 'body', 'slug', 'author', 'url', 'created'],
      'p3',
    )
    const plan3 = await buildPlan([{ artifactId: posts.id, mappings: POST_MAP }])
    await approveMigrationPlan(payload, plan3.id, userId)
    const run3 = await drive((await startMigrationRun(payload, plan3.id, userId)).id)
    expect(run3.status).toBe('completed')
    expect((await contentBySlug(`fourth-post-${nonce}`)).status).toBe('draft')

    const run2Id = (globalThis as any).__csi05gRun2 as string
    await publishMigrationRun(payload, run2Id, userId)
    // The delta run's own new record flipped...
    expect((await contentBySlug(`third-post-${nonce}`)).status).toBe('published')
    // ...the later run's record did not...
    expect((await contentBySlug(`fourth-post-${nonce}`)).status).toBe('draft')
    // ...and the first run's published record was untouched in the other direction.
    expect((await contentBySlug(`second-post-${nonce}`)).status).toBe('published')
    ;(globalThis as any).__csi05gRun3 = run3.id
  })

  it('A4: a publish interrupted mid-loop converges on retry, no duplicates', async () => {
    const run3Id = (globalThis as any).__csi05gRun3 as string
    const contentBefore = await count('content')
    const original = payload.update.bind(payload)
    let calls = 0
    ;(payload as any).update = async (...args: unknown[]) => {
      calls++
      if (calls === 1) throw new Error('fault injected mid-publish')
      return (original as any)(...args)
    }
    await expect(publishMigrationRun(payload, run3Id, userId)).rejects.toThrow('fault injected')
    ;(payload as any).update = original
    const afterFault = await ledger.getRun(payload, run3Id)
    expect(afterFault!.publishedAt).toBeNull()
    const published = await publishMigrationRun(payload, run3Id, userId)
    expect(published.publishedAt).toBeTruthy()
    expect((await contentBySlug(`fourth-post-${nonce}`)).status).toBe('published')
    expect(await count('content')).toBe(contentBefore)
  })

  it('A5: a delta run checkpoints at the last committed batch; resume completes the remainder', async () => {
    const posts = await addArtifact(
      'post',
      POSTS_V4,
      ['id', 'title', 'body', 'slug', 'author', 'url', 'created'],
      'p4',
    )
    const plan = await buildPlan([{ artifactId: posts.id, mappings: POST_MAP }])
    expect(plan.dryRunReport.delta).toMatchObject({ new: 6, isDelta: true })
    await approveMigrationPlan(payload, plan.id, userId)
    const run = await startMigrationRun(payload, plan.id, userId)
    const afterOneBatch = await executeMigrationRunBatch(payload, run.id, 2)
    expect(afterOneBatch.status).toBe('running')
    expect(afterOneBatch.checkpoint.completedSourceIds).toHaveLength(2)
    expect(afterOneBatch.counts.created).toBe(2)
    const contentMid = await count('content')
    const finished = await drive(run.id, 2)
    expect(finished.status).toBe('completed')
    expect(finished.counts.created).toBe(6)
    expect(finished.checkpoint.completedSourceIds).toHaveLength(6)
    // Exactly the remainder landed — no record was written twice.
    expect(await count('content')).toBe(contentMid + 4)
  })
})
