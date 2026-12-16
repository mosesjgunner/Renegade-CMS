/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { ensureRenegadePartyDemo, type DemoEnvironment } from '../helpers/renegadeparty-demo'
import { issueMagicLink, consumeMagicLink } from '../../src/modules/identity/member-identity'
import {
  addComment,
  createForumThread,
  replyToForumThread,
  sendDirectMessage,
  startOrGetConversation,
  toggleCommunityReaction,
  queryDb,
} from '../../src/modules/community/service'
import type { CommunityActor, CommunityPolicyContext } from '../../src/modules/community/contracts'
import {
  getCommunityFeatures,
  setCommunityFeatures,
  setFeedPlacement,
} from '../../src/modules/community/features'
import { getMemberFeed, getPlacedFeed, getSpaceFeed } from '../../src/modules/community/feed'
import { getLeaderboard, getMemberXpSummary, awardXp } from '../../src/modules/community/xp'
import {
  closePoll,
  createPoll,
  getPollForPost,
  voteOnPoll,
} from '../../src/modules/community/polls'
import { listBookmarks, toggleBookmark } from '../../src/modules/community/bookmarks'
import { getReactionSummary } from '../../src/modules/community/reactions'
import { searchCommunityPosts } from '../../src/modules/community/discussion-operations'
import { purgeExpiredCommunityRecords } from '../../src/modules/community/retention'
import { joinSite } from '../../src/modules/community/site-standing'
import { SEARCH_INDEX_VERSION } from '../../src/modules/public/search-projection'

/**
 * RC4-05 deciding journeys for the community overhaul: feed, XP,
 * polls, bookmarks, finished reactions, full-text search, feature
 * off-switches, standing wiring (switch OFF), retention purge.
 */
describe('RC4-05: community overhaul journeys', () => {
  let payload: Payload
  let demo: DemoEnvironment
  let siteId: string
  let forumId: string
  let articleId: string
  const suffix = randomUUID().slice(0, 8)

  let aliceId: string
  let bobId: string
  let carolId: string
  let aliceCtx: CommunityPolicyContext
  let bobCtx: CommunityPolicyContext
  let carolCtx: CommunityPolicyContext
  let staffCtx: CommunityPolicyContext

  async function makeMember(name: string): Promise<{ id: string; ctx: CommunityPolicyContext }> {
    const issued = await issueMagicLink(payload as never, `${name}-${suffix}@renegadeparty.org`)
    const result = await consumeMagicLink(payload as never, issued.token!)
    const id = result!.memberId
    const actor: CommunityActor = {
      kind: 'member',
      memberId: id,
      status: 'active',
      isStaff: false,
      isModerator: false,
    }
    return { id, ctx: { siteId, actor } }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    demo = await ensureRenegadePartyDemo(payload)
    siteId = demo.siteId

    const forumRes = await payload.find({
      collection: 'forums',
      where: { site: { equals: siteId } },
      limit: 1,
      overrideAccess: true,
    } as never)
    if (forumRes.docs[0]) {
      forumId = String(forumRes.docs[0].id)
    } else {
      const section = (await payload.create({
        collection: 'forum-sections',
        data: { site: siteId, name: `General ${suffix}`, slug: `general-${suffix}` },
        overrideAccess: true,
      } as never)) as any
      const forum = (await payload.create({
        collection: 'forums',
        data: {
          site: siteId,
          section: section.id,
          name: `Public Square ${suffix}`,
          slug: `public-square-${suffix}`,
        },
        overrideAccess: true,
      } as never)) as any
      forumId = String(forum.id)
    }

    const contentRes = await payload.find({
      collection: 'content',
      where: {
        and: [{ site: { equals: siteId } }, { status: { in: ['published', 'updated'] } }],
      },
      sort: 'createdAt',
      limit: 1,
      overrideAccess: true,
    } as never)
    articleId = String(contentRes.docs[0].id)

    const alice = await makeMember('alice')
    aliceId = alice.id
    aliceCtx = alice.ctx
    const bob = await makeMember('bob')
    bobId = bob.id
    bobCtx = bob.ctx
    const carol = await makeMember('carol')
    carolId = carol.id
    carolCtx = carol.ctx

    staffCtx = {
      siteId,
      actor: {
        kind: 'user',
        userId: demo.userId,
        status: 'active',
        isStaff: true,
        isModerator: true,
      },
    }
  }, 180_000)

  afterAll(async () => {
    await payload?.db?.destroy?.()
  })

  it('feature settings default ON and only staff can change them', async () => {
    const features = await getCommunityFeatures(payload, siteId)
    expect(features).toEqual({
      feed: true,
      xp: true,
      polls: true,
      bookmarks: true,
      dmReactions: true,
    })
    await expect(setCommunityFeatures(payload, aliceCtx, { polls: false })).rejects.toMatchObject({
      code: 'FEATURE_SETTINGS_FORBIDDEN',
    })
  })

  let threadOneId: string
  let threadOneFirstPostId: string
  let threadTwoId: string

  it('XP: creating a thread awards points, level and first badges', async () => {
    const { discussion, firstPost } = await createForumThread(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: bobId,
        title: `Harbor cleanup day ${suffix}`,
        body: `Bring gloves and a zephyrquill mindset ${suffix}`,
      },
      bobCtx,
    )
    threadOneId = discussion.id
    threadOneFirstPostId = firstPost.id

    const summary = await getMemberXpSummary(payload, siteId, bobId)
    expect(summary.points).toBe(5)
    expect(summary.level.index).toBe(1)
    expect(summary.badges.map((b) => b.key)).toContain('first-thread')
    expect(summary.badges.map((b) => b.key)).toContain('first-post')
  })

  it('feed: followed member posts surface first, chronological, with source labels', async () => {
    // Alice follows Bob through the relationships collection.
    await payload.create({
      collection: 'relationships',
      data: {
        site: siteId,
        subject: aliceId,
        object: { relationTo: 'members', value: bobId },
        kind: 'follow',
        status: 'active',
      },
      overrideAccess: true,
    } as never)

    const { discussion } = await createForumThread(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: bobId,
        title: `Second thread ${suffix}`,
        body: `A newer post from Bob ${suffix}`,
      },
      bobCtx,
    )
    threadTwoId = discussion.id

    const feed = await getMemberFeed(payload, aliceCtx, { limit: 10 })
    const ids = feed.entries.map((e) => e.discussionId)
    expect(ids[0]).toBe(threadTwoId)
    expect(ids).toContain(threadOneId)
    const first = feed.entries.find((e) => e.discussionId === threadOneId)
    expect(first?.source).toBe('following')

    // Carol follows nobody: Bob's threads still arrive via the forums source.
    const carolFeed = await getMemberFeed(payload, carolCtx, { limit: 10 })
    const carolEntry = carolFeed.entries.find((e) => e.discussionId === threadOneId)
    expect(carolEntry?.source).toBe('forums')

    // The space feed is Bob's own posts — his Space as source.
    const space = await getSpaceFeed(payload, { siteId, memberId: bobId, limit: 10 })
    expect(space.entries.map((e) => e.discussionId)).toContain(threadOneId)
    expect(space.entries.every((e) => e.authorMemberId === bobId)).toBe(true)
  })

  it('feed: blocking an author removes them from every source', async () => {
    await payload.create({
      collection: 'relationships',
      data: {
        site: siteId,
        subject: aliceId,
        object: { relationTo: 'members', value: bobId },
        kind: 'block',
        status: 'active',
      },
      overrideAccess: true,
    } as never)
    const feed = await getMemberFeed(payload, aliceCtx, { limit: 20 })
    expect(feed.entries.some((e) => e.authorMemberId === bobId)).toBe(false)
    // Cleanup: remove the block so later journeys see Bob again.
    const blocks = await payload.find({
      collection: 'relationships',
      where: {
        and: [
          { site: { equals: siteId } },
          { subject: { equals: aliceId } },
          { kind: { equals: 'block' } },
        ],
      },
      limit: 5,
      overrideAccess: true,
    } as never)
    for (const doc of blocks.docs) {
      await payload.delete({
        collection: 'relationships',
        id: doc.id,
        overrideAccess: true,
      } as never)
    }
  })

  it('placed feed: nothing renders until an admin places it; sources are honored', async () => {
    const before = await getPlacedFeed(payload, siteId)
    expect(before.placementEnabled).toBe(false)
    expect(before.entries).toEqual([])

    await setFeedPlacement(payload, staffCtx, { enabled: true, sources: ['forums'], limit: 5 })
    const placed = await getPlacedFeed(payload, siteId)
    expect(placed.placementEnabled).toBe(true)
    expect(placed.entries.map((e) => e.discussionId)).toContain(threadTwoId)
    expect(placed.entries.every((e) => e.source === 'forums')).toBe(true)

    await setFeedPlacement(payload, staffCtx, { enabled: false })
    const after = await getPlacedFeed(payload, siteId)
    expect(after.entries).toEqual([])
  })

  it('placed feed pages through all public publications at the same publish time', async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `placed-${suffix}-${index}`)
    const privateId = `placed-${suffix}-private`
    const timestamp = '2070-01-01T12:00:00.000Z'
    await setFeedPlacement(payload, staffCtx, {
      enabled: true,
      sources: ['publications'],
      limit: 2,
    })
    try {
      for (const id of [...ids, privateId]) {
        await queryDb(
          payload,
          `INSERT INTO search_documents (
             site_id, collection, canonical_id, canonical_url, path, content_type,
             title, published_at, visibility, index_version
           ) VALUES ($1, 'content', $2, $3, $4, 'article', $8, $5, $6, $7)`,
          [
            siteId,
            id,
            `https://example.test/${id}`,
            `/${id}`,
            timestamp,
            id === privateId ? 'private' : 'public',
            SEARCH_INDEX_VERSION,
            id,
          ],
        )
      }
      let cursor: string | undefined
      const seen: string[] = []
      for (let index = 0; index < 4; index++) {
        const page = await getPlacedFeed(payload, siteId, { cursor })
        expect(page.entries).toHaveLength(2)
        expect(page.entries.every((entry) => entry.source === 'publications')).toBe(true)
        seen.push(...page.entries.map((entry) => entry.id))
        if (index < 3) expect(page.nextCursor).toBeTruthy()
        cursor = page.nextCursor ?? undefined
      }
      expect(seen).toEqual([...ids].reverse())
    } finally {
      await queryDb(
        payload,
        "DELETE FROM search_documents WHERE site_id = $1 AND collection = 'content' AND canonical_id = ANY($2::varchar[])",
        [siteId, [...ids, privateId]],
      )
      await setFeedPlacement(payload, staffCtx, { enabled: false })
    }
  })

  it('XP: replies and received reactions award; awards are idempotent; leaderboard ranks', async () => {
    const reply = await replyToForumThread(
      payload,
      { siteId, discussionId: threadOneId, authorMemberId: aliceId, body: `I am in ${suffix}` },
      aliceCtx,
    )
    expect(reply.id).toBeTruthy()
    const aliceXp = await getMemberXpSummary(payload, siteId, aliceId)
    expect(aliceXp.points).toBe(2)

    await toggleCommunityReaction(
      payload,
      {
        siteId,
        memberId: aliceId,
        targetType: 'post',
        targetId: threadOneFirstPostId,
        emoji: '👍',
      },
      aliceCtx,
    )
    const bobXp = await getMemberXpSummary(payload, siteId, bobId)
    expect(bobXp.points).toBe(11) // 5 + 5 (two threads) + 1 reaction

    // Re-awarding the same action key never double-counts.
    const again = await awardXp(payload, {
      siteId,
      memberId: bobId,
      reason: 'thread_created',
      sourceType: 'post',
      sourceId: threadOneFirstPostId,
      idempotencyKey: `xp:thread:${threadOneFirstPostId}`,
    })
    expect(again.awarded).toBe(false)
    expect((await getMemberXpSummary(payload, siteId, bobId)).points).toBe(11)

    // The board is site-wide (other suites' members earn too); Bob
    // must outrank Alice by their exact totals.
    const board = await getLeaderboard(payload, { siteId, window: 'all', limit: 100 })
    const bobRank = board.findIndex((e) => e.memberId === bobId)
    const aliceRank = board.findIndex((e) => e.memberId === aliceId)
    expect(board[bobRank]?.points).toBe(11)
    expect(board[aliceRank]?.points).toBe(2)
    expect(bobRank).toBeLessThan(aliceRank)
  })

  it('reactions: one vocabulary — emoji input stores the code; summary agrees', async () => {
    const rows = await queryDb(
      payload,
      `SELECT emoji FROM community_reactions WHERE site_id=$1 AND target_id=$2`,
      [siteId, threadOneFirstPostId],
    )
    expect(rows.rows.map((r: any) => r.emoji)).toContain('thumbs_up')
    expect(rows.rows.map((r: any) => r.emoji)).not.toContain('👍')

    const summary = await getReactionSummary(payload, {
      siteId,
      targetType: 'post',
      targetId: threadOneFirstPostId,
      viewerMemberId: aliceId,
    })
    const thumbs = summary.find((e) => e.code === 'thumbs_up')
    expect(thumbs?.count).toBe(1)
    expect(thumbs?.viewerReacted).toBe(true)
    expect(thumbs?.emoji).toBe('👍')

    await expect(
      toggleCommunityReaction(
        payload,
        {
          siteId,
          memberId: aliceId,
          targetType: 'post',
          targetId: threadOneFirstPostId,
          emoji: 'banana',
        },
        aliceCtx,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REACTION' })
  })

  it('polls: author creates, members vote and change votes, close ends voting', async () => {
    const poll = await createPoll(payload, bobCtx, {
      postId: threadOneFirstPostId,
      question: `Best cleanup day? ${suffix}`,
      options: ['Saturday', 'Sunday'],
    })
    expect(poll.options).toHaveLength(2)
    expect(poll.totalVotes).toBe(0)

    // A non-author cannot attach a poll to Bob's other post.
    const { firstPost: otherPost } = await createForumThread(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: bobId,
        title: `Poll guard thread ${suffix}`,
        body: `Guard body ${suffix}`,
      },
      bobCtx,
    )
    await expect(
      createPoll(payload, aliceCtx, {
        postId: otherPost.id,
        question: 'Not yours?',
        options: ['A', 'B'],
      }),
    ).rejects.toMatchObject({ code: 'POLL_AUTHOR_ONLY' })

    const saturday = poll.options.find((o) => o.label === 'Saturday')!
    const sunday = poll.options.find((o) => o.label === 'Sunday')!
    await voteOnPoll(payload, aliceCtx, { pollId: poll.id, optionId: saturday.id })
    let view = await voteOnPoll(payload, carolCtx, { pollId: poll.id, optionId: sunday.id })
    expect(view.totalVotes).toBe(2)
    expect(view.options.find((o) => o.id === saturday.id)?.percentage).toBe(50)

    // Changing a vote moves it; the total does not grow.
    view = await voteOnPoll(payload, aliceCtx, { pollId: poll.id, optionId: sunday.id })
    expect(view.totalVotes).toBe(2)
    expect(view.options.find((o) => o.id === sunday.id)?.votes).toBe(2)
    expect(view.viewerOptionId).toBe(sunday.id)

    await closePoll(payload, bobCtx, { pollId: poll.id })
    await expect(
      voteOnPoll(payload, aliceCtx, { pollId: poll.id, optionId: saturday.id }),
    ).rejects.toMatchObject({ code: 'POLL_CLOSED' })

    const fetched = await getPollForPost(payload, { postId: threadOneFirstPostId })
    expect(fetched?.closed).toBe(true)
  })

  it('bookmarks: private per member; toggle on and off', async () => {
    const on = await toggleBookmark(payload, aliceCtx, {
      targetType: 'post',
      targetId: threadOneFirstPostId,
    })
    expect(on.saved).toBe(true)
    const aliceList = await listBookmarks(payload, aliceCtx)
    expect(aliceList.total).toBe(1)
    expect(aliceList.entries[0]?.targetId).toBe(threadOneFirstPostId)
    expect(aliceList.entries[0]?.title).toContain('Harbor cleanup day')

    // Bob's list is his own — Alice's save is invisible to him.
    const bobList = await listBookmarks(payload, bobCtx)
    expect(bobList.total).toBe(0)

    await expect(
      toggleBookmark(payload, aliceCtx, { targetType: 'post', targetId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' })

    const off = await toggleBookmark(payload, aliceCtx, {
      targetType: 'post',
      targetId: threadOneFirstPostId,
    })
    expect(off.saved).toBe(false)
    expect((await listBookmarks(payload, aliceCtx)).total).toBe(0)
  })

  it('DM reactions: participants only, and the site switch gates them', async () => {
    const conversation = await startOrGetConversation(
      payload,
      { siteId, initiatorMemberId: aliceId, recipientMemberId: bobId },
      aliceCtx,
    )
    const message = await sendDirectMessage(
      payload,
      {
        siteId,
        conversationId: conversation.id,
        senderMemberId: bobId,
        body: `Meet at the harbor at seven ${suffix}`,
      },
      bobCtx,
    )
    const reacted = await toggleCommunityReaction(
      payload,
      { siteId, memberId: aliceId, targetType: 'message', targetId: message.id, emoji: 'heart' },
      aliceCtx,
    )
    expect(reacted.added).toBe(true)
    // Stored canonically as the code; the API returns the emoji character.
    expect(reacted.emoji).toBe('❤️')
    const dmRows = await queryDb(
      payload,
      `SELECT emoji FROM community_reactions WHERE site_id=$1 AND target_type='message' AND target_id=$2`,
      [siteId, message.id],
    )
    expect(dmRows.rows.map((r: any) => r.emoji)).toEqual(['heart'])

    // Carol is not a participant.
    await expect(
      toggleCommunityReaction(
        payload,
        { siteId, memberId: carolId, targetType: 'message', targetId: message.id, emoji: 'heart' },
        carolCtx,
      ),
    ).rejects.toMatchObject({ code: 'NOT_PARTICIPANT' })

    await setCommunityFeatures(payload, staffCtx, { dmReactions: false })
    await expect(
      toggleCommunityReaction(
        payload,
        { siteId, memberId: aliceId, targetType: 'message', targetId: message.id, emoji: 'fire' },
        aliceCtx,
      ),
    ).rejects.toMatchObject({ code: 'FEATURE_DISABLED' })
    await setCommunityFeatures(payload, staffCtx, { dmReactions: true })
  })

  it('search: post bodies are searchable; private and hidden content never surfaces', async () => {
    const hits = await searchCommunityPosts(payload, { siteId, query: 'zephyrquill' })
    expect(hits.hits.map((h) => h.discussionId)).toContain(threadOneId)

    // A private discussion carrying the same word must not leak.
    const privateDiscussion = (await payload.create({
      collection: 'discussions',
      data: {
        site: siteId,
        kind: 'thread',
        title: `Secret zephyrquill club ${suffix}`,
        forum: forumId,
        canonicalPath: `/forums/secret-${suffix}`,
        status: 'open',
        visibility: 'private',
        moderationState: 'clear',
        commentsPolicy: 'members',
      },
      overrideAccess: true,
    } as never)) as any
    await payload.create({
      collection: 'discussion-posts',
      data: {
        discussion: privateDiscussion.id,
        authorMember: bobId,
        body: `zephyrquill secrets ${suffix}`,
        displayOrder: 1,
        permalink: `/forums/secret-${suffix}#post-1`,
        paginationAnchor: 'post-1',
        status: 'published',
        visibility: 'public',
        moderationState: 'clear',
      },
      overrideAccess: true,
    } as never)
    const after = await searchCommunityPosts(payload, { siteId, query: 'zephyrquill' })
    expect(after.hits.map((h) => h.discussionId)).not.toContain(String(privateDiscussion.id))
    expect(after.hits.map((h) => h.discussionId)).toContain(threadOneId)
  })

  it('standing wiring: a non-joined member still posts (switch OFF), and the preview is recorded', async () => {
    // Carol has never joined the site: no member-site-roles row.
    const roles = await payload.find({
      collection: 'member-site-roles',
      where: {
        and: [{ site: { equals: siteId } }, { member: { equals: carolId } }],
      },
      limit: 1,
      overrideAccess: true,
    } as never)
    expect(roles.docs).toHaveLength(0)

    const reply = await replyToForumThread(
      payload,
      {
        siteId,
        discussionId: threadOneId,
        authorMemberId: carolId,
        body: `Carol can still post ${suffix}`,
      },
      carolCtx,
    )
    expect(reply.id).toBeTruthy()

    const events = await payload.find({
      collection: 'realtime-events',
      where: {
        and: [{ site: { equals: siteId } }, { kind: { equals: 'community.reply_created' } }],
      },
      sort: '-occurredAt',
      limit: 25,
      depth: 0,
      overrideAccess: true,
    } as never)
    const mine = (events.docs as any[]).find(
      (doc) => doc.payload?.postId === reply.id && doc.payload?.standingPreview,
    )
    expect(mine).toBeTruthy()
    expect(mine.payload.standingPreview.enforcementEnabled).toBe(false)
    expect(mine.payload.standingPreview.wouldRequireJoin).toBe(true)
    expect(mine.payload.standingPreview.decision).toBe('owner-decision-required')

    // And joining flips the preview's joined flag, still without enforcement.
    await joinSite(payload, siteId, carolId)
    const reply2 = await replyToForumThread(
      payload,
      {
        siteId,
        discussionId: threadOneId,
        authorMemberId: carolId,
        body: `Carol after joining ${suffix}`,
      },
      carolCtx,
    )
    const events2 = await payload.find({
      collection: 'realtime-events',
      where: {
        and: [{ site: { equals: siteId } }, { kind: { equals: 'community.reply_created' } }],
      },
      sort: '-occurredAt',
      limit: 25,
      depth: 0,
      overrideAccess: true,
    } as never)
    const mine2 = (events2.docs as any[]).find((doc) => doc.payload?.postId === reply2.id)
    expect(mine2.payload.standingPreview.joined).toBe(true)
    expect(mine2.payload.standingPreview.wouldRequireJoin).toBe(false)
  })

  it('feature switches bite: polls off blocks creation, xp off stops accrual, feed off empties the member feed', async () => {
    await setCommunityFeatures(payload, staffCtx, { polls: false })
    await expect(
      createPoll(payload, bobCtx, {
        postId: threadOneFirstPostId,
        question: 'Blocked?',
        options: ['A', 'B'],
      }),
    ).rejects.toMatchObject({ code: 'FEATURE_DISABLED' })
    await setCommunityFeatures(payload, staffCtx, { polls: true })

    const before = (await getMemberXpSummary(payload, siteId, bobId)).points
    await setCommunityFeatures(payload, staffCtx, { xp: false })
    await createForumThread(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: bobId,
        title: `No points thread ${suffix}`,
        body: `This earns nothing while XP is off ${suffix}`,
      },
      bobCtx,
    )
    expect((await getMemberXpSummary(payload, siteId, bobId)).points).toBe(before)
    await setCommunityFeatures(payload, staffCtx, { xp: true })

    await setCommunityFeatures(payload, staffCtx, { feed: false })
    await expect(getMemberFeed(payload, aliceCtx, {})).rejects.toMatchObject({
      code: 'FEATURE_DISABLED',
    })
    await setCommunityFeatures(payload, staffCtx, { feed: true })
  })

  it('retention purge: expired records are physically deleted; holds are never purged', async () => {
    const mkDiscussion = async (hold: string, path: string) =>
      (await payload.create({
        collection: 'discussions',
        data: {
          site: siteId,
          kind: 'thread',
          title: `Expiring ${path} ${suffix}`,
          forum: forumId,
          canonicalPath: path,
          status: 'open',
          visibility: 'public',
          moderationState: 'clear',
          commentsPolicy: 'open',
          retentionMode: 'expire-at',
          retentionExpiresAt: new Date(Date.now() - 60_000).toISOString(),
          retentionHold: hold,
        },
        overrideAccess: true,
      } as never)) as any

    const expired = await mkDiscussion('none', `/forums/expiring-${suffix}`)
    const held = await mkDiscussion('legal', `/forums/held-${suffix}`)
    for (const disc of [expired, held]) {
      await payload.create({
        collection: 'discussion-posts',
        data: {
          discussion: disc.id,
          authorMember: bobId,
          body: `Short-lived body ${suffix}`,
          displayOrder: 1,
          permalink: `${disc.canonicalPath}#post-1`,
          paginationAnchor: 'post-1',
          status: 'published',
          visibility: 'public',
          moderationState: 'clear',
        },
        overrideAccess: true,
      } as never)
    }

    await expect(purgeExpiredCommunityRecords(payload, aliceCtx)).rejects.toMatchObject({
      code: 'RETENTION_FORBIDDEN',
    })

    const dry = await purgeExpiredCommunityRecords(payload, staffCtx, { dryRun: true })
    expect(dry.discussions).toBe(1)
    expect(dry.posts).toBe(1)

    const result = await purgeExpiredCommunityRecords(payload, staffCtx)
    expect(result.discussions).toBe(1)
    expect(result.posts).toBe(1)

    const goneDiscussion = await payload
      .findByID({ collection: 'discussions', id: expired.id, depth: 0, overrideAccess: true })
      .catch(() => null)
    expect(goneDiscussion).toBeNull()
    const keptDiscussion = await payload.findByID({
      collection: 'discussions',
      id: held.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(keptDiscussion).toBeTruthy()
    const keptPosts = await payload.find({
      collection: 'discussion-posts',
      where: { discussion: { equals: held.id } },
      limit: 5,
      overrideAccess: true,
    } as never)
    expect(keptPosts.docs).toHaveLength(1)
  })

  it('attached comments still flow through the same write path (addComment + XP)', async () => {
    const before = (await getMemberXpSummary(payload, siteId, aliceId)).points
    const post = await addComment(
      payload,
      {
        siteId,
        attachedToCollection: 'content',
        attachedToId: articleId,
        title: `Manifesto Discussion ${suffix}`,
        canonicalPath: `/articles/${articleId}`,
        authorMemberId: aliceId,
        body: `Manifesto comment ${suffix}`,
      },
      aliceCtx,
    )
    expect(post.id).toBeTruthy()
    expect((await getMemberXpSummary(payload, siteId, aliceId)).points).toBe(before + 2)
  })
})
