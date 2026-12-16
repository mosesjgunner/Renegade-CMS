import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { issueMagicLink } from '@/modules/identity/member-identity'
import { createForumThread } from '@/modules/community/service'
import { createPoll } from '@/modules/community/polls'
import { setFeedPlacement } from '@/modules/community/features'

/**
 * COMM-03 (RC4-05): the community overhaul in the browser — a
 * member's home feed aggregates the people they follow
 * chronologically, polls vote, bookmarks save and list, and the
 * admin-placed feed appears on the site's main page only while
 * placement is enabled.
 */
test('COMM-03 community feed, poll, bookmarks and placed feed journeys', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000)
  const payload = await getPayload({ config })
  const marker = randomUUID().slice(0, 8)
  const sites = await payload.find({
    collection: 'sites',
    where: { lifecycle: { equals: 'active' } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  expect(sites.docs.length).toBe(1)
  const siteId = String(sites.docs[0].id)

  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const original = settings.canonicalOriginsBySite
  const origins = Object.fromEntries(
    Object.entries((original ?? {}) as Record<string, string>).filter(
      ([, origin]) => origin !== 'http://localhost:3110',
    ),
  )

  const contexts = await Promise.all([browser.newContext(), browser.newContext()])
  const [authorPage, readerPage] = await Promise.all(contexts.map((context) => context.newPage()))
  const memberIds: string[] = []
  try {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: { ...origins, [siteId]: 'http://localhost:3110' } },
      overrideAccess: true,
    })
    const pages = [authorPage, readerPage]
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!
      const issued = await issueMagicLink(
        payload as never,
        `comm03-${marker}-${index}@example.test`,
      )
      expect(issued.token).toBeTruthy()
      await page.goto(`/member-auth/verify?token=${issued.token}`)
      // Generous timeout: a cold dev server compiles the verify
      // route on first hit; the production gate resolves in ms.
      await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 90_000 })
      const me = await page.request.get('/api/member-auth/me')
      expect(me.ok()).toBe(true)
      memberIds.push((await me.json()).memberId)
    }
    const [authorId, readerId] = memberIds

    // A forum + thread from the author, with a poll attached.
    const forums = await payload.find({
      collection: 'forums',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    let forumId: string
    if (forums.docs[0]) {
      forumId = String(forums.docs[0].id)
    } else {
      const section = (await payload.create({
        collection: 'forum-sections',
        data: { site: siteId, name: `General ${marker}`, slug: `general-${marker}` },
        overrideAccess: true,
      } as never)) as unknown as { id: string }
      const forum = (await payload.create({
        collection: 'forums',
        data: {
          site: siteId,
          section: section.id,
          name: `Public Square ${marker}`,
          slug: `public-square-${marker}`,
        },
        overrideAccess: true,
      } as never)) as unknown as { id: string }
      forumId = String(forum.id)
    }
    const memberCtx = (memberId: string) => ({
      siteId,
      actor: {
        kind: 'member' as const,
        memberId,
        status: 'active' as const,
        isStaff: false,
        isModerator: false,
      },
    })
    const staffCtx = {
      siteId,
      actor: {
        kind: 'user' as const,
        userId: 'comm03-staff',
        status: 'active' as const,
        isStaff: true,
        isModerator: true,
      },
    }
    const threadTitle = `Harbor cleanup planning ${marker}`
    const { discussion, firstPost } = await createForumThread(
      payload as never,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: threadTitle,
        body: `Planning thread body ${marker}`,
      },
      memberCtx(authorId) as never,
    )
    await createPoll(payload as never, memberCtx(authorId) as never, {
      postId: firstPost.id,
      question: `Cleanup on Saturday? ${marker}`,
      options: ['Yes', 'No'],
    })

    // The reader follows the author.
    await payload.create({
      collection: 'relationships',
      data: {
        site: siteId,
        subject: readerId,
        object: { relationTo: 'members', value: authorId },
        kind: 'follow',
        status: 'active',
      },
      overrideAccess: true,
    } as never)

    // 1. The existing feed survives a temporary outage and a failed older-page request.
    const feedUrl = '**/api/community/feed?*'
    const olderCursor = 'browser-test-older-cursor'
    const requestedCursors: (string | null)[] = []
    await readerPage.route(feedUrl, async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor')
      requestedCursors.push(cursor)
      if (requestedCursors.length === 1 || requestedCursors.length === 3) {
        await route.fulfill({ status: 503 })
      } else if (cursor === null) {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        await route.fulfill({
          response,
          json: { ...(await response.json()), nextCursor: olderCursor },
        })
      } else {
        await route.fulfill({ json: { entries: [], nextCursor: null } })
      }
    })
    await readerPage.goto('/community')
    await readerPage.getByRole('button', { name: 'Retry feed' }).click({ timeout: 90_000 })
    const feed = readerPage.getByTestId('community-feed')
    const threadLink = feed.getByRole('link', { name: threadTitle })
    await expect(threadLink).toBeVisible({ timeout: 30_000 })
    await feed.getByRole('button', { name: 'Load older posts' }).click()
    await expect(feed.getByRole('alert')).toHaveText('Older posts could not be loaded.')
    await expect(threadLink).toBeVisible()
    await feed.getByRole('button', { name: 'Retry loading older posts' }).click()
    await expect(feed.getByRole('alert')).toHaveCount(0)
    await expect(feed.getByRole('button', { name: /older posts/ })).toHaveCount(0)
    await expect(threadLink).toBeVisible()
    expect(requestedCursors).toEqual([null, null, olderCursor, olderCursor])
    await readerPage.unroute(feedUrl)
    await expect(readerPage.getByTestId('leaderboard')).toBeVisible({ timeout: 30_000 })

    // 2. On the thread page the reader votes in the poll.
    await feed.getByRole('link', { name: threadTitle }).click()
    await expect(readerPage.getByText(`Cleanup on Saturday? ${marker}`)).toBeVisible({
      timeout: 90_000,
    })
    await readerPage.getByRole('button', { name: /^Yes/ }).click()
    await expect(readerPage.getByRole('button', { name: /Yes 1 · 100%/ })).toBeVisible({
      timeout: 30_000,
    })

    // 3. The reader bookmarks the post and finds it in their list.
    await readerPage.getByRole('button', { name: 'Save', exact: true }).first().click()
    await expect(
      readerPage.getByRole('button', { name: 'Saved', exact: true }).first(),
    ).toBeVisible({ timeout: 30_000 })
    await readerPage.goto('/community/bookmarks')
    await expect(readerPage.getByText(threadTitle)).toBeVisible({ timeout: 60_000 })

    // 4. Placement OFF: the main page carries no community section.
    await setFeedPlacement(payload as never, staffCtx as never, { enabled: false })
    await readerPage.goto('/')
    await expect(readerPage.getByTestId('placed-feed')).toHaveCount(0)

    // 5. An admin places the feed on the main page; it appears.
    await setFeedPlacement(payload as never, staffCtx as never, {
      enabled: true,
      sources: ['forums'],
      limit: 10,
    })
    await readerPage.goto('/')
    const placed = readerPage.getByTestId('placed-feed')
    await expect(placed).toBeVisible({ timeout: 90_000 })
    await expect(placed.getByText(threadTitle)).toBeVisible()

    // 6. Placement disabled again: the section is gone.
    await setFeedPlacement(payload as never, staffCtx as never, { enabled: false })
    await readerPage.goto('/')
    await expect(readerPage.getByTestId('placed-feed')).toHaveCount(0)
  } finally {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: original ?? {} },
      overrideAccess: true,
    })
    await Promise.all(contexts.map((context) => context.close()))
    // getPayload caches this adapter for the rest of the Playwright worker.
    // Closing it here leaves the next spec with a destroyed database adapter.
  }
  void request
})
