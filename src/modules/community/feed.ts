import type { Payload } from 'payload'

import type { CommunityPolicyContext } from './contracts'
import {
  assertCommunityFeature,
  getCommunityFeatures,
  getFeedPlacement,
  type FeedSource,
} from './features'
import { SEARCH_INDEX_VERSION } from '../public/search-projection'
import { CommunityError, queryDb } from './service'

/**
 * RC4-05: the feed — the hallway the house was missing.
 *
 * Owner's shape (Nov 30, 2026): a Space/profile is a SOURCE, the
 * feed is the AGGREGATION layer; the website is the website and the
 * community is the community; the feed is an admin-placed bridge
 * between them. Ordering is chronological — newest first — with no
 * ranking, recommendation, or engagement weighting anywhere in this
 * module. That refusal is deliberate and is part of the product.
 *
 * One engine, three readers:
 *  - the member feed (your people: followed members + your own
 *    posts + newest public forum threads),
 *  - the placed feed (admin-chosen sources, anonymous-safe),
 *  - the space feed (one member's own posts — their Space as a
 *    publishing source, rendered on their profile).
 *
 * Privacy is enforced in the query, not the presentation: hidden,
 * removed, moderated, private, and blocked/muted authors' posts
 * cannot surface in any mode.
 */

export interface FeedEntry {
  kind: 'post' | 'publication'
  id: string
  source: FeedSource | 'following' | 'own'
  authorMemberId: string | null
  body: string
  discussionId: string | null
  discussionTitle: string | null
  canonicalPath: string | null
  createdAt: string
}

export interface FeedPage {
  entries: FeedEntry[]
  nextCursor: string | null
}

interface Cursor {
  createdAt: string
  id: string
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor
    if (typeof parsed.createdAt === 'string' && typeof parsed.id === 'string') return parsed
    return null
  } catch {
    return null
  }
}

function excerpt(body: string): string {
  const text = body.replace(/\s+/g, ' ').trim()
  return text.length > 280 ? `${text.slice(0, 277)}…` : text
}

interface RelationshipSets {
  following: Set<string>
  hidden: Set<string>
}

function relatedMemberId(doc: Record<string, unknown>, key: 'subject' | 'object'): string | null {
  const value = doc[key] as { value?: unknown; id?: unknown } | string | null | undefined
  if (!value) return null
  if (typeof value === 'string') return value
  const inner = (value as { value?: unknown }).value
  if (typeof inner === 'string') return inner
  if (inner && typeof inner === 'object' && 'id' in inner)
    return String((inner as { id?: unknown }).id ?? '') || null
  if ('id' in value) return String(value.id ?? '') || null
  return null
}

/** Follow graph + block/mute exclusions for one viewer, from the relationships collection. */
export async function getViewerRelationshipSets(
  payload: Payload,
  siteId: string,
  viewerMemberId: string,
): Promise<RelationshipSets> {
  const following = new Set<string>()
  const hidden = new Set<string>()
  const mine = await payload.find({
    collection: 'relationships',
    where: {
      and: [
        { site: { equals: siteId } },
        { subject: { equals: viewerMemberId } },
        { kind: { in: ['follow', 'block', 'mute'] } },
        { status: { equals: 'active' } },
      ],
    },
    depth: 0,
    limit: 500,
    overrideAccess: true,
  })
  for (const doc of mine.docs as unknown as Record<string, unknown>[]) {
    const objectId = relatedMemberId(doc, 'object')
    if (!objectId) continue
    if (doc.kind === 'follow') following.add(objectId)
    if (doc.kind === 'block' || doc.kind === 'mute') hidden.add(objectId)
  }
  // Members who blocked the viewer disappear from the viewer's feed too.
  const blockedBy = await payload
    .find({
      collection: 'relationships',
      where: {
        and: [
          { site: { equals: siteId } },
          { kind: { equals: 'block' } },
          { status: { equals: 'active' } },
          { object: { equals: viewerMemberId } },
        ],
      },
      depth: 0,
      limit: 500,
      overrideAccess: true,
    })
    .catch(() => ({ docs: [] as unknown[] }))
  for (const doc of blockedBy.docs as unknown as Record<string, unknown>[]) {
    const subjectId = relatedMemberId(doc, 'subject')
    if (subjectId) hidden.add(subjectId)
  }
  return { following, hidden }
}

const POST_GUARDS = `
  p.status = 'published'
  AND p.moderation_state = 'clear'
  AND p.visibility = 'public'
  AND d.moderation_state = 'clear'
  AND d.status IN ('open', 'locked')
  AND d.remove_from_discovery IS NOT TRUE
`

interface PostRow {
  id: string
  discussion_id: string
  author_member_id: string | null
  body: string
  created_at: string
  title: string
  canonical_path: string
  space_id: string | null
  forum_id: string | null
  parent_id: string | null
  kind: string
}

function postRowToEntry(row: PostRow, source: FeedEntry['source']): FeedEntry {
  return {
    kind: 'post',
    id: row.id,
    source,
    authorMemberId: row.author_member_id,
    body: excerpt(row.body),
    discussionId: row.discussion_id,
    discussionTitle: row.title,
    canonicalPath: row.canonical_path,
    createdAt: new Date(row.created_at).toISOString(),
  }
}

function pageFromRows<T extends { createdAt: string; id: string }>(
  entries: T[],
  limit: number,
): { entries: T[]; nextCursor: string | null } {
  const hasMore = entries.length > limit
  const page = hasMore ? entries.slice(0, limit) : entries
  const last = page[page.length - 1]
  return {
    entries: page,
    nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
  }
}

/**
 * The member feed: the signed-in member's people. Chronological,
 * cursor-paged. Requires the feed feature; anonymous callers get
 * the placed feed instead (see getPlacedFeed).
 */
export async function getMemberFeed(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { cursor?: string; limit?: number } = {},
): Promise<FeedPage> {
  await assertCommunityFeature(payload, context.siteId, 'feed')
  const viewerId = context.actor.memberId
  if (context.actor.kind !== 'member' || !viewerId) {
    throw new CommunityError('Sign-in required for the member feed', 401, 'SIGN_IN_REQUIRED')
  }
  const limit = Math.min(50, Math.max(1, input.limit ?? 20))
  const cursor = decodeCursor(input.cursor)
  const { following, hidden } = await getViewerRelationshipSets(payload, context.siteId, viewerId)
  const visibleAuthors = [...following].filter((id) => !hidden.has(id))
  const values: unknown[] = [context.siteId, viewerId, visibleAuthors, [...hidden]]
  let cursorClause = ''
  if (cursor) {
    values.push(cursor.createdAt, cursor.id)
    cursorClause = `AND (p.created_at, p.id) < ($${values.length - 1}, $${values.length})`
  }
  const rows = await queryDb<PostRow>(
    payload,
    `SELECT p.id, p.discussion_id, p.author_member_id, p.body, p.created_at,
            d.title, d.canonical_path, d.space_id, d.forum_id, p.parent_id, d.kind
     FROM discussion_posts p
     JOIN discussions d ON d.id = p.discussion_id
     WHERE d.site_id = $1
       AND ${POST_GUARDS}
       AND d.visibility IN ('public', 'unlisted', 'members')
       AND p.author_member_id IS NOT NULL
       AND p.author_member_id <> ALL($4::uuid[])
       AND (
         p.author_member_id = $2
         OR p.author_member_id = ANY($3::uuid[])
         OR (d.kind = 'thread' AND d.forum_id IS NOT NULL AND p.parent_id IS NULL)
       )
       ${cursorClause}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ${limit + 1}`,
    values,
  )
  const entries = rows.rows.map((row) =>
    postRowToEntry(
      row,
      row.author_member_id === viewerId
        ? 'own'
        : following.has(row.author_member_id!)
          ? 'following'
          : 'forums',
    ),
  )
  return pageFromRows(entries, limit)
}

/**
 * The placed feed: what an admin chose to bridge onto a public
 * surface. Anonymous-safe (public visibility only in the query) and
 * source-selectable. Returns an empty page when placement is off —
 * no placement, no feed.
 */
export async function getPlacedFeed(
  payload: Payload,
  siteId: string,
  input: { cursor?: string } = {},
): Promise<FeedPage & { placementEnabled: boolean }> {
  const features = await getCommunityFeatures(payload, siteId)
  if (!features.feed) return { entries: [], nextCursor: null, placementEnabled: false }
  const placement = await getFeedPlacement(payload, siteId)
  if (!placement.enabled) return { entries: [], nextCursor: null, placementEnabled: false }
  const limit = placement.limit
  const cursor = decodeCursor(input.cursor)
  const entries: FeedEntry[] = []

  const wantsPosts = placement.sources.includes('forums') || placement.sources.includes('spaces')
  if (wantsPosts) {
    const sourceClauses: string[] = []
    if (placement.sources.includes('forums'))
      sourceClauses.push(`(d.kind = 'thread' AND d.forum_id IS NOT NULL AND p.parent_id IS NULL)`)
    if (placement.sources.includes('spaces')) sourceClauses.push(`(d.space_id IS NOT NULL)`)
    const values: unknown[] = [siteId]
    let cursorClause = ''
    if (cursor) {
      values.push(cursor.createdAt, cursor.id)
      cursorClause = `AND (p.created_at, p.id) < ($${values.length - 1}, $${values.length})`
    }
    const rows = await queryDb<PostRow>(
      payload,
      `SELECT p.id, p.discussion_id, p.author_member_id, p.body, p.created_at,
              d.title, d.canonical_path, d.space_id, d.forum_id, p.parent_id, d.kind
       FROM discussion_posts p
       JOIN discussions d ON d.id = p.discussion_id
       WHERE d.site_id = $1
         AND ${POST_GUARDS}
         AND d.visibility = 'public'
         AND (${sourceClauses.join(' OR ')})
         ${cursorClause}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ${limit + 1}`,
      values,
    )
    for (const row of rows.rows) {
      entries.push(postRowToEntry(row, row.space_id ? 'spaces' : 'forums'))
    }
  }

  if (placement.sources.includes('publications')) {
    const values: unknown[] = [siteId, SEARCH_INDEX_VERSION]
    let cursorClause = ''
    if (cursor) {
      values.push(cursor.createdAt, cursor.id)
      cursorClause = 'AND (published_at, canonical_id COLLATE "C") < ($3, $4)'
    }
    const rows = await queryDb<{
      canonical_id: string
      title: string
      excerpt: string | null
      path: string
      published_at: string
    }>(
      payload,
      `SELECT canonical_id, title, excerpt, path, published_at
       FROM search_documents
       WHERE site_id = $1 AND visibility = 'public' AND index_version = $2
         AND collection = 'content'
         AND published_at IS NOT NULL
         ${cursorClause}
       ORDER BY published_at DESC, canonical_id COLLATE "C" DESC
       LIMIT ${limit + 1}`,
      values,
    ).catch(() => ({
      rows: [] as {
        canonical_id: string
        title: string
        excerpt: string | null
        path: string
        published_at: string
      }[],
    }))
    for (const row of rows.rows) {
      entries.push({
        kind: 'publication',
        id: row.canonical_id,
        source: 'publications',
        authorMemberId: null,
        body: excerpt(row.excerpt ?? row.title),
        discussionId: null,
        discussionTitle: row.title,
        canonicalPath: row.path,
        createdAt: new Date(row.published_at).toISOString(),
      })
    }
  }

  // Chronological across sources: newest first, always. A stable
  // id tiebreak keeps pages from overlapping.
  entries.sort((a, b) =>
    a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1,
  )
  const filtered = cursor
    ? entries.filter(
        (e) =>
          e.createdAt < cursor.createdAt || (e.createdAt === cursor.createdAt && e.id < cursor.id),
      )
    : entries
  const page = pageFromRows(filtered, limit)
  return { ...page, placementEnabled: true }
}

/**
 * The space feed: one member's own posts — their Space as the
 * source surface. Public posts only; used on the member profile.
 */
export async function getSpaceFeed(
  payload: Payload,
  input: { siteId: string; memberId: string; cursor?: string; limit?: number },
): Promise<FeedPage> {
  await assertCommunityFeature(payload, input.siteId, 'feed')
  const limit = Math.min(50, Math.max(1, input.limit ?? 20))
  const cursor = decodeCursor(input.cursor)
  const values: unknown[] = [input.siteId, input.memberId]
  let cursorClause = ''
  if (cursor) {
    values.push(cursor.createdAt, cursor.id)
    cursorClause = `AND (p.created_at, p.id) < ($${values.length - 1}, $${values.length})`
  }
  const rows = await queryDb<PostRow>(
    payload,
    `SELECT p.id, p.discussion_id, p.author_member_id, p.body, p.created_at,
            d.title, d.canonical_path, d.space_id, d.forum_id, p.parent_id, d.kind
     FROM discussion_posts p
     JOIN discussions d ON d.id = p.discussion_id
     WHERE d.site_id = $1
       AND ${POST_GUARDS}
       AND d.visibility = 'public'
       AND p.author_member_id = $2
       ${cursorClause}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ${limit + 1}`,
    values,
  )
  return pageFromRows(
    rows.rows.map((row) => postRowToEntry(row, 'spaces')),
    limit,
  )
}
