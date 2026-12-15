/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05A — Migration & Portability Engine foundation, acceptance core.
 *
 * Drives the real service against a real Payload/PostgreSQL instance:
 *
 *   M01  CSV/JSON fixtures import into canonical destinations after
 *        preview (dry run) + pinned approval; records verified in the
 *        canonical collections themselves.
 *   M02  The dry run performs zero canonical writes.
 *   M04  Reruns and changed-source replays never duplicate; conflict
 *        policies decide explicitly; an approved update never
 *        overwrites a local edit.
 *   M05  Batches checkpoint durably; pause/resume/cancel are honored
 *        between batches; state is read back from the database, not
 *        from process memory (the browser-close/worker-death shape).
 *
 * §5 hard rules are asserted on the M01 data: imported members are
 * contacts flagged as invitation candidates — no member accounts,
 * no roles, no subscriptions — and suppressions land as suppressions.
 */
import { randomUUID } from 'node:crypto'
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
  setMigrationRunControl,
  startMigrationRun,
} from '../../src/modules/portability/migration/service'
import type { MigrationFieldMapping } from '../../src/modules/portability/migration/contracts'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let userId = ''
let projectId = ''
let runId = ''

const MEMBERS_CSV = `id,email,name,optin,joined
u1,alice-${nonce}@example.test,Alice A,subscribed,2023-01-15
u2,bob-${nonce}@example.test,Bob B,,2023-02-01
u3,alice-${nonce}@example.test,Alice Duplicate,subscribed,2023-03-01
`
const SUPPRESSIONS_CSV = `email,reason,when
carol-${nonce}@example.test,unsubscribe,2023-04-01
`
const POSTS_CSV = `id,title,body,slug,author,url,created
p1,Hello World,First post body,hello-world-${nonce},u1,/articles/hello-world-${nonce},2023-05-01
p2,Second Post,More body,second-post-${nonce},,/articles/second-post-${nonce},2023-05-02
`
const SECTIONS_CSV = `id,name,slug
s1,General,general-${nonce}
`
const FORUMS_CSV = `id,name,slug,section
f1,Introductions,introductions-${nonce},s1
`
const TOPICS_CSV = `id,title,body,forum,author,visibility
t1,Welcome thread,Topic body,f1,u2,public
`
const REPLIES_CSV = `id,body,topic,author
r1,Reply body,t1,u1
`

const map = (
  pairs: [string, string, MigrationFieldMapping['transform']][],
): MigrationFieldMapping[] =>
  pairs.map(([source, target, transform]) => ({ source, target, transform }))

async function addArtifact(
  project: string,
  kind: Parameters<typeof ledger.createArtifact>[1]['recordKind'],
  format: 'csv' | 'json',
  text: string,
  headers: string[],
) {
  return ledger.createArtifact(payload, {
    projectId: project,
    format,
    recordKind: kind,
    byteSize: new TextEncoder().encode(text).byteLength,
    rowCount: text.trim().split('\n').length - (format === 'csv' ? 1 : 0),
    sourceChecksum: `sha256:fixture-${nonce}-${kind}-${Math.random()}`,
    headers,
    sourceText: text,
  })
}

async function count(collection: string, where: Record<string, unknown> = {}) {
  const result = await payload.count({
    collection: collection as never,
    where: where as never,
    overrideAccess: true,
  })
  return result.totalDocs
}

async function drive(run: string, batchSize = 3) {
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
      name: `CSI-05A ${nonce}`,
      slug: `csi05a-${nonce}`,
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
    purpose: 'CSI-05A acceptance',
    authorizationNote: 'Synthetic fixtures, no real member data.',
    createdById: userId,
  })
  projectId = project.id
})

afterAll(async () => {
  await payload.destroy?.()
})

describe('CSI-05A migration foundation', () => {
  it('M02: dry run writes nothing canonical; M01: approved run imports every destination', async () => {
    const artifacts: Record<string, string> = {}
    artifacts.member = (
      await addArtifact(projectId, 'member', 'csv', MEMBERS_CSV, [
        'id',
        'email',
        'name',
        'optin',
        'joined',
      ])
    ).id
    artifacts.suppression = (
      await addArtifact(projectId, 'suppression', 'csv', SUPPRESSIONS_CSV, [
        'email',
        'reason',
        'when',
      ])
    ).id
    artifacts.post = (
      await addArtifact(projectId, 'post', 'csv', POSTS_CSV, [
        'id',
        'title',
        'body',
        'slug',
        'author',
        'url',
        'created',
      ])
    ).id
    artifacts['forum-section'] = (
      await addArtifact(projectId, 'forum-section', 'csv', SECTIONS_CSV, ['id', 'name', 'slug'])
    ).id
    artifacts.forum = (
      await addArtifact(projectId, 'forum', 'csv', FORUMS_CSV, ['id', 'name', 'slug', 'section'])
    ).id
    artifacts.topic = (
      await addArtifact(projectId, 'topic', 'csv', TOPICS_CSV, [
        'id',
        'title',
        'body',
        'forum',
        'author',
        'visibility',
      ])
    ).id
    artifacts.reply = (
      await addArtifact(projectId, 'reply', 'csv', REPLIES_CSV, ['id', 'body', 'topic', 'author'])
    ).id

    const before = {
      contacts: await count('contacts', { site: { equals: siteId } }),
      content: await count('content', { site: { equals: siteId } }),
      discussions: await count('discussions', { site: { equals: siteId } }),
      suppressions: await count('suppressions', { site: { equals: siteId } }),
    }

    const plan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'skip',
      datasets: [
        {
          artifactId: artifacts.member,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['email', 'email', 'email'],
            ['name', 'displayName', 'copy'],
            ['optin', 'consentState', 'consent'],
            ['joined', 'createdAt', 'date'],
          ]),
        },
        {
          artifactId: artifacts.suppression,
          mappings: map([
            ['email', 'email', 'email'],
            ['reason', 'reason', 'copy'],
            ['when', 'occurredAt', 'date'],
          ]),
        },
        {
          artifactId: artifacts.post,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['title', 'title', 'copy'],
            ['body', 'body', 'copy'],
            ['slug', 'slug', 'slug'],
            ['author', 'authorRef', 'copy'],
            ['url', 'legacyUrl', 'copy'],
            ['created', 'createdAt', 'date'],
          ]),
        },
        {
          artifactId: artifacts['forum-section'],
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['name', 'name', 'copy'],
            ['slug', 'slug', 'slug'],
          ]),
        },
        {
          artifactId: artifacts.forum,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['name', 'name', 'copy'],
            ['slug', 'slug', 'slug'],
            ['section', 'sectionRef', 'copy'],
          ]),
        },
        {
          artifactId: artifacts.topic,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['title', 'title', 'copy'],
            ['body', 'body', 'copy'],
            ['forum', 'forumRef', 'copy'],
            ['author', 'authorRef', 'copy'],
            ['visibility', 'visibility', 'copy'],
          ]),
        },
        {
          artifactId: artifacts.reply,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['body', 'body', 'copy'],
            ['topic', 'topicRef', 'copy'],
            ['author', 'authorRef', 'copy'],
          ]),
        },
      ],
    })

    // M02 — the dry run itself changed nothing canonical.
    expect(plan.dryRunReport.canonicalWrites).toBe(0)
    expect(plan.dryRunReport.totals).toEqual({
      suppression: 1,
      'forum-section': 1,
      forum: 1,
      member: 3,
      post: 2,
      topic: 1,
      reply: 1,
    })
    expect(plan.dryRunReport.consent).toEqual({
      subscribedWithEvidence: 2,
      unsubscribed: 0,
      unknown: 1,
    })
    expect(await count('contacts', { site: { equals: siteId } })).toBe(before.contacts)
    expect(await count('content', { site: { equals: siteId } })).toBe(before.content)
    expect(await count('discussions', { site: { equals: siteId } })).toBe(before.discussions)
    expect(await count('suppressions', { site: { equals: siteId } })).toBe(before.suppressions)

    await approveMigrationPlan(payload, plan.id, userId)
    await expect(approveMigrationPlan(payload, plan.id, userId)).rejects.toThrow(/draft/)
    const run = await startMigrationRun(payload, plan.id, userId)
    runId = run.id

    // M05 (first half): batches checkpoint durably; a pause between
    // batches freezes progress exactly where the checkpoint says.
    const firstBatch = await executeMigrationRunBatch(payload, runId, 3)
    expect(firstBatch.status).toBe('running')
    expect(firstBatch.checkpoint.completedSourceIds).toHaveLength(3)
    await setMigrationRunControl(payload, runId, 'pause')
    const pausedBatch = await executeMigrationRunBatch(payload, runId, 3)
    expect(pausedBatch.status).toBe('paused')
    expect(pausedBatch.checkpoint.completedSourceIds).toHaveLength(3)
    await setMigrationRunControl(payload, runId, 'resume')

    const finished = await drive(runId, 3)
    expect(finished.status).toBe('completed')
    expect(finished.counts.total).toBe(10)
    expect(finished.counts.created).toBe(9)
    expect(finished.counts.conflicts).toBe(1) // u3: same email as u1 — never merged on email alone
    expect(finished.counts.failed).toBe(0)

    // M01 — canonical destinations, verified in place.
    const contacts = await payload.find({
      collection: 'contacts',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(contacts.docs).toHaveLength(2)
    const alice = contacts.docs.find(
      (doc: any) => doc.email === `alice-${nonce}@example.test`,
    ) as any
    const bob = contacts.docs.find((doc: any) => doc.email === `bob-${nonce}@example.test`) as any
    expect(alice.profile.migration.invitationCandidate).toBe(true)
    expect(alice.profile.migration.consentState).toBe('subscribed')
    expect(bob.profile.migration.consentState).toBe('unknown')
    expect(alice.member ?? null).toBeNull()
    // No member accounts were created for imported people.
    expect(
      await count('members', {
        email: { in: [`alice-${nonce}@example.test`, `bob-${nonce}@example.test`] },
      }),
    ).toBe(0)
    const suppression = await payload.find({
      collection: 'suppressions',
      where: {
        and: [
          { site: { equals: siteId } },
          { emailHash: { equals: audienceDigest(`carol-${nonce}@example.test`) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(suppression.docs).toHaveLength(1)

    const posts = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(2)
    expect(posts.docs.every((doc: any) => doc.status === 'draft')).toBe(true)
    const hello = posts.docs.find((doc: any) => doc.title === 'Hello World') as any
    expect(hello.authors?.[0]?.author).toBeTruthy()
    const author = await payload.findByID({
      collection: 'authors',
      id: String(hello.authors[0].author),
      depth: 0,
      overrideAccess: true,
    })
    expect((author as any).displayName).toBe('Alice A')

    const discussion = await payload.find({
      collection: 'discussions',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(discussion.docs).toHaveLength(1)
    expect((discussion.docs[0] as any).moderationState).toBe('review')
    const threadPosts = await payload.find({
      collection: 'discussion-posts',
      where: { discussion: { equals: String(discussion.docs[0].id) } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      sort: 'displayOrder',
    })
    expect(threadPosts.docs).toHaveLength(2)
    const firstPostAuthor = await payload.findByID({
      collection: 'authors',
      id: String((threadPosts.docs[0] as any).authorGuest),
      depth: 0,
      overrideAccess: true,
    })
    expect((firstPostAuthor as any).displayName).toBe('Bob B')

    const links = await ledger.listLinks(payload, siteId, `legacy-${nonce}`)
    expect(links).toHaveLength(9)
  })

  it('M04: identical rerun skips everything; changed source follows the pinned policy; local edits are never overwritten', async () => {
    const project = await ledger.getProject(payload, projectId)
    const artifacts = await ledger.listArtifacts(payload, projectId)
    const byKind = new Map(artifacts.map((artifact) => [artifact.recordKind, artifact]))
    const rerunPlan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'skip',
      datasets: [
        {
          artifactId: byKind.get('member')!.id,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['email', 'email', 'email'],
            ['name', 'displayName', 'copy'],
            ['optin', 'consentState', 'consent'],
            ['joined', 'createdAt', 'date'],
          ]),
        },
        {
          artifactId: byKind.get('post')!.id,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['title', 'title', 'copy'],
            ['body', 'body', 'copy'],
            ['slug', 'slug', 'slug'],
            ['author', 'authorRef', 'copy'],
            ['url', 'legacyUrl', 'copy'],
            ['created', 'createdAt', 'date'],
          ]),
        },
      ],
    })
    await approveMigrationPlan(payload, rerunPlan.id, userId)
    const rerun = await drive((await startMigrationRun(payload, rerunPlan.id, userId)).id, 50)
    expect(rerun.counts.created).toBe(0)
    expect(rerun.counts.skipped).toBe(4) // u1, u2, p1, p2 — u3 conflicts again on email
    expect(rerun.counts.conflicts).toBe(1)
    expect(await count('content', { site: { equals: siteId } })).toBe(2)
    expect(await count('contacts', { site: { equals: siteId } })).toBe(2)
    void project

    // Changed source, policy 'skip': the changed record conflicts, nothing moves.
    const postsV2 = POSTS_CSV.replace('Hello World', 'Hello World v2')
    const v2 = await addArtifact(projectId, 'post', 'csv', postsV2, [
      'id',
      'title',
      'body',
      'slug',
      'author',
      'url',
      'created',
    ])
    const postMappings = map([
      ['id', 'externalId', 'copy'],
      ['title', 'title', 'copy'],
      ['body', 'body', 'copy'],
      ['slug', 'slug', 'slug'],
      ['author', 'authorRef', 'copy'],
      ['url', 'legacyUrl', 'copy'],
      ['created', 'createdAt', 'date'],
    ])
    const skipPlan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'skip',
      datasets: [{ artifactId: v2.id, mappings: postMappings }],
    })
    expect(skipPlan.dryRunReport.conflicts.map((issue) => issue.code)).toContain(
      'migration.changed_since_import',
    )
    await approveMigrationPlan(payload, skipPlan.id, userId)
    const skipRun = await drive((await startMigrationRun(payload, skipPlan.id, userId)).id, 50)
    expect(skipRun.counts.conflicts).toBe(1)
    expect(skipRun.counts.updated).toBe(0)
    let hello = await payload.find({
      collection: 'content',
      where: {
        and: [{ site: { equals: siteId } }, { slug: { equals: `hello-world-${nonce}` } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect((hello.docs[0] as any).title).toBe('Hello World')

    // Same change, policy 'update': the approved update lands.
    const updatePlan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'update',
      datasets: [{ artifactId: v2.id, mappings: postMappings }],
    })
    await approveMigrationPlan(payload, updatePlan.id, userId)
    const updateRun = await drive((await startMigrationRun(payload, updatePlan.id, userId)).id, 50)
    expect(updateRun.counts.updated).toBe(1)
    hello = await payload.find({
      collection: 'content',
      where: {
        and: [{ site: { equals: siteId } }, { slug: { equals: `hello-world-${nonce}` } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect((hello.docs[0] as any).title).toBe('Hello World v2')

    // A local edit after import turns the next approved update into a conflict.
    await payload.update({
      collection: 'content',
      id: String(hello.docs[0].id),
      data: { title: 'Local Edit' } as never,
      overrideAccess: true,
    })
    const postsV3 = POSTS_CSV.replace('Hello World', 'Hello World v3')
    const v3 = await addArtifact(projectId, 'post', 'csv', postsV3, [
      'id',
      'title',
      'body',
      'slug',
      'author',
      'url',
      'created',
    ])
    const v3Plan = await buildMigrationPlan(payload, {
      projectId,
      conflictPolicy: 'update',
      datasets: [{ artifactId: v3.id, mappings: postMappings }],
    })
    await approveMigrationPlan(payload, v3Plan.id, userId)
    const v3Run = await drive((await startMigrationRun(payload, v3Plan.id, userId)).id, 50)
    expect(v3Run.counts.updated).toBe(0)
    expect(v3Run.counts.conflicts).toBe(1)
    const after = await payload.findByID({
      collection: 'content',
      id: String(hello.docs[0].id),
      depth: 0,
      overrideAccess: true,
    })
    expect((after as any).title).toBe('Local Edit')
  })

  it('M05: a cancelled run stays cancelled and writes nothing further; publish is a separate approval', async () => {
    const other = await ledger.createProject(payload, {
      siteId,
      sourceSystem: 'generic-export',
      sourceInstance: `cancelled-${nonce}`,
      purpose: 'M05 cancel leg',
      authorizationNote: 'Synthetic fixtures.',
      createdById: userId,
    })
    const artifact = await addArtifact(other.id, 'member', 'csv', MEMBERS_CSV, [
      'id',
      'email',
      'name',
      'optin',
      'joined',
    ])
    const plan = await buildMigrationPlan(payload, {
      projectId: other.id,
      conflictPolicy: 'skip',
      datasets: [
        {
          artifactId: artifact.id,
          mappings: map([
            ['id', 'externalId', 'copy'],
            ['email', 'email', 'email'],
            ['name', 'displayName', 'copy'],
            ['optin', 'consentState', 'consent'],
            ['joined', 'createdAt', 'date'],
          ]),
        },
      ],
    })
    await approveMigrationPlan(payload, plan.id, userId)
    const run = await startMigrationRun(payload, plan.id, userId)
    await setMigrationRunControl(payload, run.id, 'cancel')
    const after = await executeMigrationRunBatch(payload, run.id, 50)
    expect(after.status).toBe('cancelled')
    expect(after.checkpoint.completedSourceIds).toHaveLength(0)
    expect(await ledger.listLinks(payload, siteId, `cancelled-${nonce}`)).toHaveLength(0)

    // Publish: separate recorded approval on the completed first run.
    const published = await publishMigrationRun(payload, runId, userId)
    expect(published.publishedAt).toBeTruthy()
    expect(published.publishApprovedById).toBe(userId)
    const discussion = await payload.find({
      collection: 'discussions',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect((discussion.docs[0] as any).moderationState).toBe('clear')
    const second = await payload.find({
      collection: 'content',
      where: {
        and: [{ site: { equals: siteId } }, { slug: { equals: `second-post-${nonce}` } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect((second.docs[0] as any).status).toBe('published')
  })

  it('§5/§6: a plan that maps secret material is refused before any dry run', async () => {
    const poisoned = await addArtifact(projectId, 'member', 'csv', MEMBERS_CSV, [
      'id',
      'email',
      'name',
      'optin',
      'joined',
    ])
    await expect(
      buildMigrationPlan(payload, {
        projectId,
        conflictPolicy: 'skip',
        datasets: [
          {
            artifactId: poisoned.id,
            mappings: [
              { source: 'password_hash', target: 'displayName', transform: 'copy' },
              { source: 'email', target: 'email', transform: 'email' },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/secret material/)
  })
})
