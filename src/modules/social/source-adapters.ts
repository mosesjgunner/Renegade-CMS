/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-01 — canonical source adapters for social distribution.
 *
 * The charter contract (CSI-00 §3): the scheduler must accept native
 * content sources without forcing them to masquerade as articles or
 * duplicate content records. This module is the explicit registry of
 * supported sources. Each adapter declares its capabilities and knows
 * how to resolve its canonical source record, authorize it (site
 * binding), project ONLY the permitted public content, and produce a
 * stable link. There is deliberately no arbitrary collection-name
 * dispatch and no generic serialization: a source type exists here
 * only because an adapter was written for it. ACQ-01B added two
 * more: the podcast episode and the public video, so the repurpose
 * workbench can stage promotional drafts from every canonical
 * public source family the charter names.
 *
 * Baseline facts this is built on (CSI-00 audit §8/§9): downstream of
 * the social draft everything is already source-blind (variants,
 * approval hash, queue, worker, receipts); what was missing is this
 * contract plus the enqueue service in `./enqueue.ts`. A "Space" in
 * this codebase is a member's per-site profile home, NOT a venue
 * (audit §4.3, collision C-5) — no adapter may treat a Space as a
 * distributable venue. Registered adapters: the article (CSI-01,
 * wrapping the operator drafts route's behavior for `content`
 * documents) and the community announcement (CSI-02, a
 * forum discussion the operator designated with the `announcement`
 * flag — ordinary threads are never distributable). CSI-04 added
 * two more: the group post (a published room recap — see its own
 * comment for the adapter decision and the substrate gaps it
 * honestly reports) and the community digest (a closed activity
 * window aggregated from public forum discussions).
 */
import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import { executeDbQuery } from '../community/db-query'
import { resolvePublicUrl } from '../public/semantic-url'

/** The minimal Payload surface the adapters and the enqueue service use. */
export type SocialSourceStore = {
  find(args: any): Promise<{ docs: any[] }>
  findByID(args: any): Promise<any>
  create(args: any): Promise<any>
  update(args: any): Promise<any>
}

export const relationId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : value && typeof value === 'object' && 'id' in value
      ? String((value as { id: unknown }).id ?? '')
      : ''

/** The permitted public projection of a source: all a network may ever receive. */
export type SocialSourceProjection = {
  title: string
  text: string
  linkUrl: string
  /** Media-asset ids approved for distribution with this source. */
  attachments: string[]
}

/** A resolved, authorized view of one canonical source record. */
export type SocialSourceResolution = {
  sourceType: string
  sourceId: string
  siteId: string
  /**
   * Stable revision token for the source's current approved state.
   * It feeds the distribution idempotency key: re-enqueueing the same
   * revision is a no-op; a new revision is a new intent.
   */
  revision: string
  /** The revision-record id to pin on the draft, when the source has one. */
  sourceRevisionRecordId?: string
  canonicalUrl: string
  visibility: string
  moderationState: string
  published: boolean
  authorId?: string
  projection: SocialSourceProjection
}

export type SocialSourceAdapterCapabilities = {
  /** Resolve the canonical source record by id, bound to a site. */
  resolve: boolean
  /** Refuse sources outside the claimed site (tenant binding). */
  authorize: boolean
  /** Produce a permitted-public-content projection. */
  project: boolean
  /** Produce the source's stable canonical link. */
  stableLink: boolean
}

export type SocialSourceAdapter = {
  sourceType: string
  capabilities: SocialSourceAdapterCapabilities
  resolveSource(
    store: SocialSourceStore,
    ref: { siteId: string; sourceId: string },
  ): Promise<SocialSourceResolution | null>
  /**
   * The typed draft source link for sources that have one (the
   * article's `sourceContent`/`sourceRevision`). Sources without a
   * typed link return undefined and are linked by provenance only.
   */
  draftSourceLink?(resolution: SocialSourceResolution): {
    sourceContentId?: string
    sourceRevisionId?: string
  }
}

const ALL_CAPABILITIES: SocialSourceAdapterCapabilities = {
  resolve: true,
  authorize: true,
  project: true,
  stableLink: true,
}

/**
 * Deterministic distribution-intent key (CSI-00 §3/§10 A07). Unlike
 * the drafts route's `draft:<id>:<account>:<Date.now()>` variant keys,
 * this key is a pure function of the intent itself, so duplicate
 * events, scheduler replay and worker restarts converge on the same
 * intent instead of creating new ones.
 */
export function socialSourceIntentKey(input: {
  sourceType: string
  siteId: string
  sourceId: string
  revision: string
}): string {
  return `src:${input.sourceType}:${input.siteId}:${input.sourceId}:${input.revision}`
}

/** Per-destination variant key, unique-enforced by the collection. */
export function socialSourceVariantKey(intentKey: string, accountId: string): string {
  return `${intentKey}:${accountId}`
}

/**
 * Enqueue-time eligibility recheck (CSI-00 §3: "Recheck all
 * eligibility immediately before external delivery" — the enqueue
 * half; the executor's approval-hash recheck is the delivery half and
 * already exists). A source is distributable only when it is
 * published, public, moderation-clear, and carries a stable link and
 * non-empty projection. Anything else is refused with named reasons
 * and zero rows written.
 */
export function evaluateSocialSourceEligibility(resolution: SocialSourceResolution): {
  eligible: boolean
  reasons: string[]
} {
  const reasons: string[] = []
  if (!resolution.published) reasons.push('source-not-published')
  if (resolution.visibility !== 'public') reasons.push(`source-not-public:${resolution.visibility}`)
  if (resolution.moderationState !== 'clear')
    reasons.push(`source-moderation-held:${resolution.moderationState}`)
  if (!resolution.canonicalUrl || !resolution.projection.linkUrl)
    reasons.push('missing-canonical-link')
  if (!resolution.projection.text.trim()) reasons.push('empty-projection')
  return { eligible: reasons.length === 0, reasons }
}

const truncate = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`

/**
 * The article adapter — the existing producer, wrapped. It resolves a
 * `content` document exactly the way the drafts route's create-draft
 * action does (same-site check, canonical URL from the document),
 * and projects title + summary/excerpt + canonical link, with the
 * hero media as the single approved attachment.
 */
export const articleSourceAdapter: SocialSourceAdapter = {
  sourceType: 'article',
  capabilities: ALL_CAPABILITIES,
  async resolveSource(store, ref) {
    const doc = await store
      .findByID({
        collection: 'content',
        id: ref.sourceId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!doc) return null

    let canonicalUrl = typeof doc.canonicalUrl === 'string' ? doc.canonicalUrl : ''
    if (!canonicalUrl && doc.slug) {
      try {
        canonicalUrl = resolvePublicUrl({
          kind: 'article',
          slug: String(doc.slug),
          canonicalPath: typeof doc.canonicalPath === 'string' ? doc.canonicalPath : undefined,
        })
      } catch {
        canonicalUrl = ''
      }
    }

    const summary =
      (typeof doc.summary === 'string' && doc.summary) ||
      (typeof doc.excerpt === 'string' && doc.excerpt) ||
      ''
    const title = String(doc.title ?? '')
    const text = [title, truncate(summary.replace(/\s+/g, ' ').trim(), 500), canonicalUrl]
      .filter(Boolean)
      .join('\n\n')
    const heroMediaId = relationId(doc.heroMedia)
    const currentRevisionId = relationId(doc.currentRevision)
    const revision = currentRevisionId
      ? `rev:${currentRevisionId}`
      : typeof doc.currentRevisionSequence === 'number'
        ? `seq:${doc.currentRevisionSequence}`
        : `at:${String(doc.updatedAt ?? '')}`

    return {
      sourceType: 'article',
      sourceId: String(doc.id),
      siteId: relationId(doc.site),
      revision,
      ...(currentRevisionId ? { sourceRevisionRecordId: currentRevisionId } : {}),
      canonicalUrl,
      visibility: String(doc.visibility ?? 'public'),
      moderationState: String(doc.moderationState ?? 'clear'),
      published: doc.status === 'published',
      authorId: relationId((doc.authors as any[])?.[0]?.author) || undefined,
      projection: {
        title,
        text,
        linkUrl: canonicalUrl,
        attachments: heroMediaId ? [heroMediaId] : [],
      },
    }
  },
  draftSourceLink(resolution) {
    return {
      sourceContentId: resolution.sourceId,
      ...(resolution.sourceRevisionRecordId
        ? { sourceRevisionId: resolution.sourceRevisionRecordId }
        : {}),
    }
  },
}

/**
 * The community-announcement adapter (CSI-02) — the charter's first
 * source family, written against code semantics (audit §4.1, C-5):
 * an announcement is a forum thread (a `discussions` row of kind
 * 'thread') that the operator designated with the `announcement`
 * flag at publication. The discussion already carries the author
 * (`owner`), visibility, moderation state and the canonical public
 * URL (`canonicalPath`, `/forums/{forumSlug}/{topicSlug}`); the
 * first post (lowest displayOrder) carries the body and the approved
 * media. An ordinary, unflagged thread resolves as not published —
 * community content is distributable only by designation, never by
 * default (charter §4).
 *
 * Revision semantics are pinned: the revision token is a digest of
 * exactly the distributable content (title + first-post body +
 * canonical path), so editing the announcement is a new intent,
 * while unrelated record changes (a pin toggle, a reply) are not.
 * The effective moderation/visibility state folds in the first
 * post: a removed or non-public first post makes the announcement
 * ineligible even when the discussion row itself still reads clear.
 */
export const communityAnnouncementSourceAdapter: SocialSourceAdapter = {
  sourceType: 'community-announcement',
  capabilities: ALL_CAPABILITIES,
  async resolveSource(store, ref) {
    const doc = await store
      .findByID({
        collection: 'discussions',
        id: ref.sourceId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!doc) return null

    const posts = await store
      .find({
        collection: 'discussion-posts',
        where: { discussion: { equals: ref.sourceId } },
        sort: 'displayOrder',
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => ({ docs: [] as any[] }))
    const firstPost = (posts.docs as any[])
      .slice()
      .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))[0]

    const canonicalUrl = typeof doc.canonicalPath === 'string' ? doc.canonicalPath : ''
    const title = String(doc.title ?? '')
    const body =
      firstPost && typeof firstPost.body === 'string'
        ? firstPost.body.replace(/\s+/g, ' ').trim()
        : ''
    const revision = `sum:${createHash('sha256')
      .update(`${title}\n${body}\n${canonicalUrl}`)
      .digest('hex')
      .slice(0, 24)}`

    const designated = doc.announcement === true
    const retained = !['tombstone', 'manual-burn'].includes(String(doc.retentionMode ?? ''))
    const firstPostPublished = Boolean(firstPost) && firstPost.status === 'published'
    const published =
      designated && retained && firstPostPublished && String(doc.status ?? '') !== 'archived'

    let moderationState = String(doc.moderationState ?? 'clear')
    if (firstPost && String(firstPost.moderationState ?? 'clear') === 'removed')
      moderationState = 'removed'
    if (firstPost && firstPost.status === 'removed') moderationState = 'removed'

    let visibility = String(doc.visibility ?? 'public')
    if (visibility === 'public' && firstPost && typeof firstPost.visibility === 'string')
      visibility = firstPost.visibility

    const text = [title, truncate(body, 500), canonicalUrl].filter(Boolean).join('\n\n')
    const attachments = firstPost
      ? ((firstPost.attachments as unknown[]) ?? []).map(relationId).filter(Boolean)
      : []

    return {
      sourceType: 'community-announcement',
      sourceId: String(doc.id),
      siteId: relationId(doc.site),
      revision,
      canonicalUrl,
      visibility,
      moderationState,
      published,
      authorId: relationId(doc.owner) || undefined,
      projection: {
        title,
        text,
        linkUrl: canonicalUrl,
        attachments,
      },
    }
  },
}

/**
 * The group-post adapter (CSI-04) — the adapter decision CSI-02
 * deferred, made from substrate evidence (pass file has the full
 * record). There is no group-post record in the codebase: groups
 * are raw-SQL membership venues whose content is room chat, plus
 * **room recaps** — approval-gated excerpt objects that quote
 * messages by reference, require a group moderator or site staff
 * approval, and publish to a destination group or site-wide. The
 * recap is the only group-content object carrying an approval act,
 * an author-written title/body and a published state, so it is the
 * distributable unit this adapter resolves.
 *
 * What the substrate cannot honestly offer, the adapter does not
 * claim: group content has no public canonical surface (no route
 * kind, no permalink) and no anonymous audience — `room_audience`
 * gates group-room reads on active membership (public-privacy
 * groups add site-role guests), and recap reads require a member
 * viewer in the destination audience. Capabilities therefore
 * declare `project: false` and `stableLink: false`, the resolution
 * reports `visibility: 'members'` and an empty canonical URL, and
 * the CSI-01 eligibility evaluator refuses every group post today
 * with named reasons and zero rows written. That refusal is the
 * enforced, tested state of the substrate — the day a public
 * group/recap landing route with an anonymous-readable projection
 * exists, eligibility flips in this one adapter.
 *
 * The projection, for when it can ever be used, is the recap's own
 * title + author-written body ONLY. Quotes are never projected:
 * they are references into member chat that `getRecap` renders
 * solely for audience members under history-floor checks; copying
 * their text into an external post would leak member content.
 * Resolution is raw SQL through the community domain's
 * `executeDbQuery` leaf (the store is the Payload instance) —
 * groups/recaps are plain tables, not Payload collections.
 */
export const groupPostSourceAdapter: SocialSourceAdapter = {
  sourceType: 'group-post',
  capabilities: { resolve: true, authorize: true, project: false, stableLink: false },
  async resolveSource(store, ref) {
    const rows = await executeDbQuery<Record<string, unknown>>(
      store as unknown as Payload,
      'SELECT * FROM room_recaps WHERE id=$1 AND site_id=$2',
      [ref.sourceId, ref.siteId],
    ).catch(() => [] as Record<string, unknown>[])
    const recap = rows[0]
    if (!recap) return null

    const title = String(recap.title ?? '')
    const body = typeof recap.body === 'string' ? recap.body.replace(/\s+/g, ' ').trim() : ''
    const status = String(recap.status ?? '')
    const revision = `sum:${createHash('sha256')
      .update(`${title}\n${body}\n${status}\n${String(recap.published_at ?? '')}`)
      .digest('hex')
      .slice(0, 24)}`

    return {
      sourceType: 'group-post',
      sourceId: String(recap.id),
      siteId: String(recap.site_id),
      revision,
      canonicalUrl: '',
      // Recap audiences are member sets on every read path the
      // substrate has; nothing about a group post is anonymously
      // public today (see the adapter comment).
      visibility: 'members',
      moderationState: status === 'blocked' ? 'removed' : 'clear',
      published: status === 'published',
      authorId: recap.author_member_id ? String(recap.author_member_id) : undefined,
      projection: {
        title,
        text: [title, truncate(body, 500)].filter(Boolean).join('\n\n'),
        linkUrl: '',
        attachments: [],
      },
    }
  },
}

/** The digest window a `community-digest` source id encodes. */
export function parseDigestWindowSourceId(sourceId: string): { start: Date; end: Date } | null {
  const match = /^digest:(.+)\.\.(.+)$/.exec(sourceId)
  if (!match) return null
  const start = new Date(match[1])
  const end = new Date(match[2])
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return null
  return { start, end }
}

export function digestWindowSourceId(window: { start: Date; end: Date }): string {
  return `digest:${window.start.toISOString()}..${window.end.toISOString()}`
}

type DiscussionFacts = {
  includable: boolean
  announcement: boolean
  id: string
  title: string
  canonicalUrl: string
  contentDigest: string
}

/**
 * The community-digest adapter (CSI-04) — the charter §3 source
 * family "community milestone / weekly digest: approved highlights
 * and community landing link", as a source in its own right. The
 * source is a CLOSED activity window (the id encodes its bounds;
 * the digest service in `./digest.ts` computes them in the rule's
 * time zone, DST-correctly). Resolution aggregates the site's
 * forum discussions created in the window and keeps only items
 * that pass the announcement adapter's discipline — published,
 * exactly public (first-post folded), moderation-clear, retained,
 * stable canonical path, published first post. Designated
 * announcements are listed as announcements; other public threads
 * appear as highlights carrying title + link ONLY (member thread
 * bodies are never projected — the digest draft's own operator
 * review is the approval act for the highlight list).
 *
 * Revision is a digest of the included items (id + title + path):
 * the same window with the same contents converges on the same
 * intent (A07/A11 dedup); any change is a new intent. An empty
 * window resolves as unpublished — no empty digest drafts.
 */
export const communityDigestSourceAdapter: SocialSourceAdapter = {
  sourceType: 'community-digest',
  capabilities: ALL_CAPABILITIES,
  async resolveSource(store, ref) {
    const window = parseDigestWindowSourceId(ref.sourceId)
    if (!window) return null

    const found = await store
      .find({
        collection: 'discussions',
        where: {
          and: [
            { site: { equals: ref.siteId } },
            { kind: { equals: 'thread' } },
            { createdAt: { greater_than_equal: window.start.toISOString() } },
            { createdAt: { less_than: window.end.toISOString() } },
          ],
        },
        sort: 'createdAt',
        limit: 200,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => ({ docs: [] as any[] }))

    const facts: DiscussionFacts[] = []
    for (const doc of found.docs as any[]) {
      const posts = await store
        .find({
          collection: 'discussion-posts',
          where: { discussion: { equals: String(doc.id) } },
          sort: 'displayOrder',
          limit: 100,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => ({ docs: [] as any[] }))
      const firstPost = (posts.docs as any[])
        .slice()
        .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))[0]

      const canonicalUrl = typeof doc.canonicalPath === 'string' ? doc.canonicalPath : ''
      const title = String(doc.title ?? '')
      const retained = !['tombstone', 'manual-burn'].includes(String(doc.retentionMode ?? ''))
      const firstPostPublished = Boolean(firstPost) && firstPost.status === 'published'
      let moderationState = String(doc.moderationState ?? 'clear')
      if (firstPost && String(firstPost.moderationState ?? 'clear') === 'removed')
        moderationState = 'removed'
      if (firstPost && firstPost.status === 'removed') moderationState = 'removed'
      let visibility = String(doc.visibility ?? 'public')
      if (visibility === 'public' && firstPost && typeof firstPost.visibility === 'string')
        visibility = firstPost.visibility
      const includable =
        retained &&
        firstPostPublished &&
        String(doc.status ?? '') !== 'archived' &&
        visibility === 'public' &&
        moderationState === 'clear' &&
        Boolean(canonicalUrl) &&
        Boolean(title.trim())
      facts.push({
        includable,
        announcement: doc.announcement === true,
        id: String(doc.id),
        title,
        canonicalUrl,
        contentDigest: createHash('sha256')
          .update(`${title}\n${canonicalUrl}`)
          .digest('hex')
          .slice(0, 16),
      })
    }

    const included = facts.filter((fact) => fact.includable)
    const announcements = included.filter((fact) => fact.announcement)
    const discussions = included.filter((fact) => !fact.announcement)
    const revision = `sum:${createHash('sha256')
      .update(
        included
          .map((fact) => `${fact.id}:${fact.contentDigest}`)
          .sort()
          .join('|'),
      )
      .digest('hex')
      .slice(0, 24)}`

    const dayLabel = (date: Date) =>
      date.toLocaleDateString('en-US', {
        timeZone: 'UTC',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    const windowLabel = `${dayLabel(window.start)} – ${dayLabel(new Date(window.end.getTime() - 1))}`
    const title = `Community digest — ${windowLabel}`
    const lines: string[] = [title, '']
    if (announcements.length) {
      lines.push('Announcements')
      for (const fact of announcements.slice(0, 10))
        lines.push(`• ${fact.title}`, fact.canonicalUrl)
      if (announcements.length > 10) lines.push(`…and ${announcements.length - 10} more`)
      lines.push('')
    }
    if (discussions.length) {
      lines.push('Discussions')
      for (const fact of discussions.slice(0, 10)) lines.push(`• ${fact.title}`, fact.canonicalUrl)
      if (discussions.length > 10) lines.push(`…and ${discussions.length - 10} more`)
      lines.push('')
    }
    lines.push('More from the community: /forums')

    return {
      sourceType: 'community-digest',
      sourceId: ref.sourceId,
      siteId: ref.siteId,
      revision,
      canonicalUrl: '/forums',
      visibility: 'public',
      moderationState: 'clear',
      published: included.length > 0,
      projection: {
        title,
        text: lines.join('\n'),
        linkUrl: '/forums',
        attachments: [],
      },
    }
  },
}

/**
 * The podcast-episode adapter (ACQ-01B) — baseline row 5/§5: episode
 * promotion existed only as the bespoke POD-18 producer in
 * `podcast-studio/promotion.ts`, whose provenance shape, absolute
 * canonical URL and error codes are pinned by its own tests and by
 * production records. This adapter is the convergence at the
 * RESOLUTION layer: an episode is now a first-class canonical
 * source for the enqueue service and the repurpose workbench,
 * resolved with the registry's discipline (site binding, published +
 * public + moderation eligibility, digest revision, permitted
 * projection). The POD-18 publish-path producer keeps its own
 * persistence shape — see the ACQ-01B pass file for why the producer
 * itself was not replaced.
 *
 * Visibility folds the episode's own gates: a members-only episode
 * (POD-03) is absent from the public feed and is never public here;
 * a show whose feed visibility is anything but public makes its
 * episodes members-only regardless of the episode flag (POD-03).
 * The approved attachment is the episode artwork, else the show's —
 * the POD-18 chapter-artwork rule. Revision is a digest of exactly
 * the distributable content (title + description + canonical path +
 * status), so an edit is a new intent and unrelated record churn is
 * not.
 */
export const podcastEpisodeSourceAdapter: SocialSourceAdapter = {
  sourceType: 'podcast-episode',
  capabilities: ALL_CAPABILITIES,
  async resolveSource(store, ref) {
    const doc = await store
      .findByID({
        collection: 'podcast-episodes',
        id: ref.sourceId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!doc) return null

    const showId = relationId(doc.show)
    const show = showId
      ? await store
          .findByID({
            collection: 'podcast-shows',
            id: showId,
            depth: 0,
            overrideAccess: true,
          } as never)
          .catch(() => null)
      : null

    let canonicalUrl = typeof doc.canonicalPath === 'string' ? doc.canonicalPath : ''
    if (!canonicalUrl && doc.slug) {
      try {
        canonicalUrl = resolvePublicUrl({ kind: 'podcast-episode', slug: String(doc.slug) })
      } catch {
        canonicalUrl = ''
      }
    }

    const title = String(doc.title ?? '')
    const description =
      typeof doc.description === 'string' ? doc.description.replace(/\s+/g, ' ').trim() : ''
    const revision = `sum:${createHash('sha256')
      .update(`${title}\n${description}\n${canonicalUrl}\n${String(doc.status ?? '')}`)
      .digest('hex')
      .slice(0, 24)}`

    const showFeedVisibility =
      show && typeof show.feedVisibility === 'string' ? show.feedVisibility : 'public'
    const membersOnly = doc.membersOnly === true || showFeedVisibility !== 'public'
    const artworkId = relationId(doc.artwork) || relationId(show?.artwork)

    return {
      sourceType: 'podcast-episode',
      sourceId: String(doc.id),
      siteId: relationId(doc.site),
      revision,
      canonicalUrl,
      visibility: membersOnly ? 'members' : 'public',
      moderationState: String(doc.moderationState ?? 'clear'),
      published: ['published', 'updated'].includes(String(doc.status ?? '')),
      authorId: relationId((doc.authors as any[])?.[0]) || undefined,
      projection: {
        title,
        text: [title, truncate(description, 500), canonicalUrl].filter(Boolean).join('\n\n'),
        linkUrl: canonicalUrl,
        attachments: artworkId ? [artworkId] : [],
      },
    }
  },
}

/**
 * The video adapter (ACQ-01B) — baseline row 6: public video had NO
 * source adapter; a `contentType: 'video'` document through the
 * article adapter is an article-shaped page, not a video. The
 * canonical public video record is the `videos` collection (Video
 * Studio's published output surface): it carries its own site,
 * canonical path, visibility, availability and poster/thumbnail
 * media. This adapter resolves exactly that record.
 *
 * Publication requires BOTH a published status and
 * `availability: 'available'` — a removed or unavailable video is
 * not distributable even if its status field was never updated.
 * The projection is the video's own title + description + canonical
 * link; the approved attachments are its poster, then thumbnail —
 * the stills an operator approved for the video's public page. The
 * video file itself is never an attachment here: per-network media
 * rendering (clips, aspect presets) goes through the existing
 * editor/FFmpeg jobs, and the workbench marks automated clip
 * candidates blocked when that dependency cannot render (charter
 * §5) rather than attaching a raw source file.
 */
export const videoSourceAdapter: SocialSourceAdapter = {
  sourceType: 'video',
  capabilities: ALL_CAPABILITIES,
  async resolveSource(store, ref) {
    const doc = await store
      .findByID({
        collection: 'videos',
        id: ref.sourceId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!doc) return null

    let canonicalUrl = typeof doc.canonicalPath === 'string' ? doc.canonicalPath : ''
    if (!canonicalUrl && doc.slug) {
      try {
        canonicalUrl = resolvePublicUrl({ kind: 'video', slug: String(doc.slug) })
      } catch {
        canonicalUrl = ''
      }
    }

    const title = String(doc.title ?? '')
    const rawText =
      (typeof doc.description === 'string' && doc.description) ||
      (typeof doc.body === 'string' && doc.body) ||
      ''
    const description = rawText.replace(/\s+/g, ' ').trim()
    const revision = `sum:${createHash('sha256')
      .update(
        `${title}\n${description}\n${canonicalUrl}\n${String(doc.status ?? '')}\n${String(doc.availability ?? '')}`,
      )
      .digest('hex')
      .slice(0, 24)}`
    const attachments = [relationId(doc.poster), relationId(doc.thumbnail)].filter(Boolean)

    return {
      sourceType: 'video',
      sourceId: String(doc.id),
      siteId: relationId(doc.site),
      revision,
      canonicalUrl,
      visibility: String(doc.visibility ?? 'public'),
      moderationState: String(doc.moderationState ?? 'clear'),
      published:
        ['published', 'updated'].includes(String(doc.status ?? '')) &&
        String(doc.availability ?? 'available') === 'available',
      authorId: relationId((doc.creators as any[])?.[0]) || undefined,
      projection: {
        title,
        text: [title, truncate(description, 500), canonicalUrl].filter(Boolean).join('\n\n'),
        linkUrl: canonicalUrl,
        attachments,
      },
    }
  },
}

/** The explicit registry. A source type not listed here does not exist. */
export const SOCIAL_SOURCE_ADAPTERS: readonly SocialSourceAdapter[] = [
  articleSourceAdapter,
  communityAnnouncementSourceAdapter,
  groupPostSourceAdapter,
  communityDigestSourceAdapter,
  podcastEpisodeSourceAdapter,
  videoSourceAdapter,
]

const ADAPTERS_BY_TYPE = new Map(
  SOCIAL_SOURCE_ADAPTERS.map((adapter) => [adapter.sourceType, adapter]),
)

export function getSocialSourceAdapter(sourceType: string): SocialSourceAdapter | undefined {
  return ADAPTERS_BY_TYPE.get(sourceType)
}

export function listSocialSourceAdapters(): readonly SocialSourceAdapter[] {
  return SOCIAL_SOURCE_ADAPTERS
}
