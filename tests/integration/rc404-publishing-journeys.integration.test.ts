/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { seed } from '../../src/scripts/seed'
import {
  createEditorialArticle,
  decideEditorialReview,
  loadPublishedArticleByPath,
  loadPublishedArticleBySlug,
  publishScheduledArticle,
  requestEditorialReview,
  saveEditorialDraft,
  scheduleEditorialPublication,
  unpublishEditorialArticle,
} from '../../src/modules/editorial/persistence'
import { importMarkdownToRichText } from '../../src/modules/editorial/markdown'
import {
  executeScheduledPublishJob,
  reconcileScheduleWorkerJobs,
} from '../../src/modules/editorial/scheduler'

/**
 * RC4-04 slice S1 — deciding journeys for ledger areas #1–#3.
 *
 * #1 Core CMS/Publishing: draft → edit → publish → anonymous public readback
 *    (via loadPublishedArticleByPath, the resolver the frontend [...path]
 *    route uses) → unpublish → public readback gone; unauthorized and
 *    cross-site actors are explicitly rejected from the draft.
 * #2 Advanced Publishing: a book's chapters come back in declared public
 *    order (draft chapter hidden from anonymous readers); citations appear
 *    in the published readback; an embargoed (scheduled) item is not
 *    publicly reachable before its slot and is after the scheduler runs;
 *    a scheduled release publishes when the reconcile worker runs.
 * #3 Taxonomy & Relationships: create → rename → reparent categories;
 *    linked content reflects the rename; cross-site term references and
 *    parent cycles are explicitly rejected.
 *
 * Time is driven through scheduler `now` options and scheduledFor fields —
 * no sleeping.
 */

let payload: Payload
const suffix = randomUUID().slice(0, 8)

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value) return String((value as any).id)
  return String(value ?? '')
}

const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    depth: 0,
    limit: 1,
    overrideAccess: true,
  } as never)) as { docs: Record<string, any>[] }
  expect(result.docs[0]).toBeTruthy()
  return result.docs[0]
}

/** An access-controlled read is denied when it throws OR returns no docs. */
const expectReadDenied = async (attempt: Promise<{ docs: unknown[] }>) => {
  try {
    const result = await attempt
    expect(result.docs).toHaveLength(0)
  } catch (error) {
    expect(error).toBeTruthy()
  }
}

const lexicalBody = (text: string) => ({
  root: {
    type: 'root',
    version: 1,
    children: [{ type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text }] }],
  },
})

let siteA: Record<string, any>
let siteB: Record<string, any>
let publicationA: Record<string, any>
let publicationB: Record<string, any>
let siteAUser: any
let siteBUser: any
let noRightsUser: any
let sourceA: Record<string, any>

const makeSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `RC404 ${label} ${suffix}`,
      slug: `rc404-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  const publication = await findOne('publications', { site: { equals: site.id } })
  return { site, publication }
}

const makeStaffUser = async (label: string, grantSiteId: string | null) => {
  const member = (await payload.create({
    collection: 'members',
    data: {
      displayName: `RC404 ${label} ${suffix}`,
      email: `rc404-${label}-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `rc404-${label}-${suffix}@example.test`,
      role: 'staff',
      member: member.id,
    },
    context: { skipEnrollmentToken: true, seeding: true },
    overrideAccess: true,
  } as never)
  if (grantSiteId) {
    await payload.create({
      collection: 'member-site-roles',
      data: { member: member.id, site: grantSiteId, role: 'contributor' },
      overrideAccess: true,
    } as never)
  }
  return user
}

const approveArticle = async (articleId: string) => {
  await requestEditorialReview(payload, {
    articleId,
    actor: { id: 'rc404-author', role: 'author' },
  })
  await decideEditorialReview(payload, {
    articleId,
    actor: { id: 'rc404-editor', role: 'editor' },
    approved: true,
  })
}

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)

  const a = await makeSite('site-a')
  siteA = a.site
  publicationA = a.publication
  const b = await makeSite('site-b')
  siteB = b.site
  publicationB = b.publication

  siteAUser = await makeStaffUser('staff-a', String(siteA.id))
  siteBUser = await makeStaffUser('staff-b', String(siteB.id))
  noRightsUser = await makeStaffUser('no-rights', null)

  sourceA = (await payload.create({
    collection: 'sources',
    data: {
      site: siteA.id,
      publication: publicationA.id,
      title: `RC404 Source ${suffix}`,
      url: `https://example.test/rc404-source-${suffix}`,
      sourceType: 'article',
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
})

afterAll(async () => {
  // Best-effort cleanup of this run's worlds; hierarchy guards may keep
  // some records, which is fine — every slug above is unique to this run.
  for (const site of [siteA, siteB]) {
    if (!site?.id) continue
    try {
      await payload.delete({ collection: 'sites', id: site.id, overrideAccess: true } as never)
    } catch {
      /* site still has dependent records; unique slugs keep it inert */
    }
  }
  await payload?.db.destroy?.()
})

describe('RC4-04 S1 publishing deciding journeys', () => {
  it('#1 core: draft → edit → publish → public readback → unpublish; unauthorized draft reads rejected', async () => {
    const slug = `rc404-core-${suffix}`
    const path = `/articles/${slug}`
    const created = await createEditorialArticle(payload, {
      siteId: String(siteA.id),
      publicationId: String(publicationA.id),
      title: 'RC404 Core Journey',
      slug,
      canonicalPath: path,
      summary: 'Core publishing deciding journey.',
      actor: { id: 'rc404-author', role: 'author' },
      sourceMarkdown: '# Core journey\n\nOriginal core body.',
      sourceReferences: [
        {
          sourceReferenceId: 'rc404-ref-1',
          sourceId: String(sourceA.id),
          bibliographyKey: 'RC404-1',
          locator: 'p. 1',
        },
      ],
      citations: [
        {
          id: 'rc404-citation-b',
          sourceReferenceId: 'rc404-ref-1',
          anchor: { nodeKey: 'b', offsetStart: 0, offsetEnd: 1 },
        },
        {
          id: 'rc404-citation-a',
          sourceReferenceId: 'rc404-ref-1',
          anchor: { nodeKey: 'a', offsetStart: 0, offsetEnd: 1 },
        },
      ],
    })
    const articleId = String(created.article.id)
    const contentId = idOf(created.content.id ?? created.content)
    const content = (await payload.findByID({
      collection: 'content',
      id: contentId,
      depth: 0,
      overrideAccess: true,
    } as never)) as Record<string, any>
    expect(content.status).toBe('draft')

    // Not publicly reachable while a draft.
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)

    // Unauthorized actors are rejected from the draft through
    // access-controlled paths: a staff user with no grants anywhere, and
    // a staff user whose only grant is on site B.
    for (const actor of [noRightsUser, siteBUser]) {
      await expectReadDenied(
        payload.find({
          collection: 'content',
          where: { id: { equals: contentId } },
          user: actor,
          overrideAccess: false,
        } as never) as Promise<{ docs: unknown[] }>,
      )
      await expect(
        payload.findByID({
          collection: 'content',
          id: contentId,
          user: actor,
          overrideAccess: false,
        } as never),
      ).rejects.toThrow()
    }
    // Anonymous local-API read is denied too.
    await expectReadDenied(
      payload.find({
        collection: 'content',
        where: { id: { equals: contentId } },
        overrideAccess: false,
      } as never) as Promise<{ docs: unknown[] }>,
    )
    // Positive control: site A staff CAN read the draft, so the denials
    // above are authorization, not a broken query.
    const staffRead = (await payload.find({
      collection: 'content',
      where: { id: { equals: contentId } },
      user: siteAUser,
      overrideAccess: false,
    } as never)) as { docs: unknown[] }
    expect(staffRead.docs).toHaveLength(1)

    // Edit the draft; the public path still must not see it.
    const revisedDocument = importMarkdownToRichText(
      '# Core journey\n\nRevised core body for publication.',
    ).document
    const revised = await saveEditorialDraft(payload, {
      articleId,
      actor: { id: 'rc404-author', role: 'author' },
      document: revisedDocument,
      baseRevisionId: idOf(created.article.currentRevision),
      mutationId: `rc404-edit-${suffix}`,
    })
    expect(idOf(revised.article.currentRevision)).not.toBe(idOf(created.article.currentRevision))
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)

    // Publish through the real workflow + scheduler contract.
    await approveArticle(articleId)
    const publishKey = `rc404-publish-${suffix}`
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: 'rc404-publisher', role: 'publisher' },
      scheduledFor: '2026-01-01T00:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: publishKey,
    })
    await expect(
      publishScheduledArticle(payload, {
        articleId,
        actor: { id: 'rc404-publisher', role: 'publisher' },
        idempotencyKey: publishKey,
        now: '2026-01-01T00:01:00.000Z',
      }),
    ).resolves.toBe(true)

    // PUBLIC readback through the anonymous public resolver.
    const published = await loadPublishedArticleByPath(payload, {
      siteId: String(siteA.id),
      path,
    })
    expect(published.preview).toBe(false)
    expect(published.bodyText).toContain('Revised core body for publication.')
    expect(published.citations.map((citation) => citation.ordinal)).toEqual([1, 2])
    expect(published.citations.map((citation) => citation.citationId)).toEqual([
      'rc404-citation-a',
      'rc404-citation-b',
    ])
    expect(published.citations[0]?.sourceTitle).toBe(String(sourceA.title))
    expect(published.citations[0]?.bibliographyKey).toBe('RC404-1')
    const bySlug = await loadPublishedArticleBySlug(payload, slug)
    expect(bySlug.bodyText).toContain('Revised core body for publication.')

    // The same path under site B must not resolve site A's article.
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteB.id), path }),
    ).rejects.toThrow(/not found/i)

    // Unpublish: public readback no longer returns it.
    await unpublishEditorialArticle(payload, {
      articleId,
      actor: { id: 'rc404-publisher', role: 'publisher' },
      reason: 'RC404 journey complete',
    })
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)
    await expect(loadPublishedArticleBySlug(payload, slug)).rejects.toThrow(/not found/i)
  })

  it('#2 advanced: book chapters return in declared public order; draft chapter hidden anonymously', async () => {
    const book = (await payload.create({
      collection: 'books',
      data: {
        site: siteA.id,
        publication: publicationA.id,
        title: `RC404 Book ${suffix}`,
        slug: `rc404-book-${suffix}`,
        canonicalPath: `/books/rc404-book-${suffix}`,
        status: 'published',
        visibility: 'public',
      },
      overrideAccess: true,
    } as never)) as Record<string, any>

    const chapterData = (n: number, status = 'published') => ({
      book: book.id,
      title: `Chapter ${n}`,
      slug: `rc404-ch-${n}-${suffix}`,
      canonicalPath: `/books/rc404-book-${suffix}/ch-${n}`,
      displayOrder: n,
      status,
      publishedAt: '2026-01-01T00:00:00.000Z',
    })
    // Insert deliberately out of order; the declared displayOrder rules.
    await payload.create({
      collection: 'book-chapters',
      data: chapterData(3),
      overrideAccess: true,
    } as never)
    await payload.create({
      collection: 'book-chapters',
      data: chapterData(1),
      overrideAccess: true,
    } as never)
    await payload.create({
      collection: 'book-chapters',
      data: chapterData(2),
      overrideAccess: true,
    } as never)
    const draftChapter = (await payload.create({
      collection: 'book-chapters',
      data: chapterData(0, 'draft'),
      overrideAccess: true,
    } as never)) as Record<string, any>

    // Anonymous public read: no user, access enforced (Payload's local
    // API bypasses access unless overrideAccess is explicitly false).
    const publicChapters = (await payload.find({
      collection: 'book-chapters',
      where: { book: { equals: book.id } },
      sort: 'displayOrder',
      depth: 0,
      overrideAccess: false,
    } as never)) as { docs: Record<string, any>[] }
    expect(publicChapters.docs.map((chapter) => chapter.title)).toEqual([
      'Chapter 1',
      'Chapter 2',
      'Chapter 3',
    ])
    expect(publicChapters.docs.map((chapter) => chapter.displayOrder)).toEqual([1, 2, 3])

    // The draft chapter is not reachable anonymously by ID either.
    await expect(
      payload.findByID({
        collection: 'book-chapters',
        id: draftChapter.id,
        depth: 0,
        overrideAccess: false,
      } as never),
    ).rejects.toThrow()
  })

  it('#2 advanced: embargoed item is unreachable before its slot and published by the scheduler at the slot', async () => {
    const slug = `rc404-embargo-${suffix}`
    const path = `/articles/${slug}`
    const created = await createEditorialArticle(payload, {
      siteId: String(siteA.id),
      publicationId: String(publicationA.id),
      title: 'RC404 Embargoed Journey',
      slug,
      canonicalPath: path,
      summary: 'Embargo deciding journey.',
      actor: { id: 'rc404-author', role: 'author' },
      sourceMarkdown: '# Embargoed\n\nEmbargoed body released at the slot.',
      sourceReferences: [
        {
          sourceReferenceId: 'rc404-embargo-ref',
          sourceId: String(sourceA.id),
          bibliographyKey: 'RC404-EMB',
          locator: 'p. 9',
        },
      ],
      citations: [
        {
          id: 'rc404-embargo-citation',
          sourceReferenceId: 'rc404-embargo-ref',
          anchor: { nodeKey: 'a', offsetStart: 0, offsetEnd: 1 },
        },
      ],
    })
    const articleId = String(created.article.id)
    await approveArticle(articleId)
    const key = `rc404-embargo-${suffix}`
    // Slot dates are in the real past so the released record's
    // publishedAt is not future-dated for the public gate; the moment of
    // release is driven entirely by the scheduler `now` options below.
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: 'rc404-publisher', role: 'publisher' },
      scheduledFor: '2026-08-01T12:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: key,
    })
    const job = await findOne('scheduled-publish-jobs', { idempotencyKey: { equals: key } })

    // Before the embargo lifts: public path cannot reach it, and running
    // the scheduler early does not release it.
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)
    const early = await executeScheduledPublishJob(payload, String(job.id), {
      workerId: 'rc404-worker',
      now: '2026-08-01T11:00:00.000Z',
    })
    expect(early.success).toBe(false)
    expect(early.published).toBe(false)
    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)

    // At/after the slot the scheduler releases it, citations included.
    const released = await executeScheduledPublishJob(payload, String(job.id), {
      workerId: 'rc404-worker',
      now: '2026-08-01T12:01:00.000Z',
    })
    expect(released.success).toBe(true)
    expect(released.published).toBe(true)
    const published = await loadPublishedArticleByPath(payload, {
      siteId: String(siteA.id),
      path,
    })
    expect(published.bodyText).toContain('Embargoed body released at the slot.')
    expect(published.citations).toHaveLength(1)
    expect(published.citations[0]?.bibliographyKey).toBe('RC404-EMB')
    expect(published.citations[0]?.sourceTitle).toBe(String(sourceA.title))
  })

  it('#2 advanced: a scheduled release publishes at its slot when the reconcile worker runs', async () => {
    const slug = `rc404-scheduled-${suffix}`
    const path = `/articles/${slug}`
    const created = await createEditorialArticle(payload, {
      siteId: String(siteA.id),
      publicationId: String(publicationA.id),
      title: 'RC404 Scheduled Journey',
      slug,
      canonicalPath: path,
      summary: 'Scheduled release deciding journey.',
      actor: { id: 'rc404-author', role: 'author' },
      sourceMarkdown: '# Scheduled\n\nScheduled body released by the worker.',
    })
    const articleId = String(created.article.id)
    await approveArticle(articleId)
    const key = `rc404-scheduled-${suffix}`
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: 'rc404-publisher', role: 'publisher' },
      scheduledFor: '2026-09-01T12:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: key,
    })
    const job = await findOne('scheduled-publish-jobs', { idempotencyKey: { equals: key } })

    await expect(
      loadPublishedArticleByPath(payload, { siteId: String(siteA.id), path }),
    ).rejects.toThrow(/not found/i)

    const reconciled = await reconcileScheduleWorkerJobs(payload, {
      workerId: 'rc404-reconciler',
      now: '2026-09-01T12:05:00.000Z',
      limit: 50,
    })
    const ours = reconciled.jobs.find((entry) => entry.jobId === String(job.id))
    expect(ours).toBeTruthy()
    expect(ours?.success).toBe(true)
    expect(ours?.published).toBe(true)

    const published = await loadPublishedArticleByPath(payload, {
      siteId: String(siteA.id),
      path,
    })
    expect(published.bodyText).toContain('Scheduled body released by the worker.')
  })

  it('#3 taxonomy: create → rename → reparent; cross-site references and parent cycles rejected', async () => {
    const categoryData = (site: Record<string, any>, publication: Record<string, any>) => ({
      site: site.id,
      publication: publication.id,
      scope: 'publication',
    })
    const parent = (await payload.create({
      collection: 'categories',
      data: {
        ...categoryData(siteA, publicationA),
        name: `RC404 Parent ${suffix}`,
        slug: `rc404-parent-${suffix}`,
      },
      overrideAccess: true,
    } as never)) as Record<string, any>
    const secondParent = (await payload.create({
      collection: 'categories',
      data: {
        ...categoryData(siteA, publicationA),
        name: `RC404 Parent Two ${suffix}`,
        slug: `rc404-parent-two-${suffix}`,
      },
      overrideAccess: true,
    } as never)) as Record<string, any>
    const child = (await payload.create({
      collection: 'categories',
      data: {
        ...categoryData(siteA, publicationA),
        parent: parent.id,
        name: `RC404 Child ${suffix}`,
        slug: `rc404-child-${suffix}`,
      },
      overrideAccess: true,
    } as never)) as Record<string, any>
    const foreignCategory = (await payload.create({
      collection: 'categories',
      data: {
        ...categoryData(siteB, publicationB),
        name: `RC404 Foreign ${suffix}`,
        slug: `rc404-foreign-${suffix}`,
      },
      overrideAccess: true,
    } as never)) as Record<string, any>

    // Content linked to the child term.
    const linked = (await payload.create({
      collection: 'content',
      data: {
        site: siteA.id,
        publication: publicationA.id,
        contentType: 'article',
        title: `RC404 Taxonomy Linked ${suffix}`,
        slug: `rc404-taxonomy-linked-${suffix}`,
        canonicalPath: `/articles/rc404-taxonomy-linked-${suffix}`,
        status: 'draft',
        body: lexicalBody('Taxonomy linked body.'),
        categories: [child.id],
      },
      overrideAccess: true,
    } as never)) as Record<string, any>

    // Rename: the linked content reflects the new name.
    await payload.update({
      collection: 'categories',
      id: child.id,
      data: { name: `RC404 Renamed ${suffix}` },
      overrideAccess: true,
    } as never)
    const renamed = (await payload.findByID({
      collection: 'categories',
      id: child.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as Record<string, any>
    expect(renamed.name).toBe(`RC404 Renamed ${suffix}`)
    const linkedReadback = (await payload.findByID({
      collection: 'content',
      id: linked.id,
      depth: 1,
      overrideAccess: true,
    } as never)) as Record<string, any>
    const linkedCategories = (linkedReadback.categories ?? []) as Record<string, any>[]
    expect(linkedCategories).toHaveLength(1)
    expect(String(linkedCategories[0]?.name)).toBe(`RC404 Renamed ${suffix}`)

    // Reparent: child moves under the second parent.
    await payload.update({
      collection: 'categories',
      id: child.id,
      data: { parent: secondParent.id },
      overrideAccess: true,
    } as never)
    const reparented = (await payload.findByID({
      collection: 'categories',
      id: child.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as Record<string, any>
    expect(idOf(reparented.parent)).toBe(String(secondParent.id))

    // Cross-site reference from site A content to site B's term: rejected.
    await expect(
      payload.create({
        collection: 'content',
        data: {
          site: siteA.id,
          publication: publicationA.id,
          contentType: 'article',
          title: `RC404 Cross Site ${suffix}`,
          slug: `rc404-cross-site-${suffix}`,
          canonicalPath: `/articles/rc404-cross-site-${suffix}`,
          status: 'draft',
          body: lexicalBody('Cross-site attempt body.'),
          categories: [foreignCategory.id],
        },
        overrideAccess: true,
      } as never),
    ).rejects.toThrow(/same site/i)

    // Cross-site parent for a site A category: rejected.
    await expect(
      payload.create({
        collection: 'categories',
        data: {
          ...categoryData(siteA, publicationA),
          parent: foreignCategory.id,
          name: `RC404 Cross Parent ${suffix}`,
          slug: `rc404-cross-parent-${suffix}`,
        },
        overrideAccess: true,
      } as never),
    ).rejects.toThrow(/same site/i)

    // Parent cycle: making the second parent a child of its own
    // descendant (the reparented child) is rejected.
    await expect(
      payload.update({
        collection: 'categories',
        id: secondParent.id,
        data: { parent: child.id },
        overrideAccess: true,
      } as never),
    ).rejects.toThrow(/own parent|descendant/i)

    // Self-parenting is rejected too.
    await expect(
      payload.update({
        collection: 'categories',
        id: parent.id,
        data: { parent: parent.id },
        overrideAccess: true,
      } as never),
    ).rejects.toThrow(/own parent|descendant/i)

    // The failed cycle attempts left the hierarchy untouched.
    const untouched = (await payload.findByID({
      collection: 'categories',
      id: secondParent.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as Record<string, any>
    expect(idOf(untouched.parent)).toBe('')
  })
})
