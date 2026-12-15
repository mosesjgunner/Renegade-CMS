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
 * only because an adapter was written for it.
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
 * flag — ordinary threads are never distributable).
 */
import { createHash } from 'node:crypto'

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

/** The explicit registry. A source type not listed here does not exist. */
export const SOCIAL_SOURCE_ADAPTERS: readonly SocialSourceAdapter[] = [
  articleSourceAdapter,
  communityAnnouncementSourceAdapter,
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
