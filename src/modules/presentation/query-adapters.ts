import type { Payload } from 'payload'
import { canDiscoverPublic, canRenderPublic } from '../public/contracts'
import { isRegisteredCollection } from '../public/registered-collections'
import type { ContentQueryValue } from '../public/page-builder'
import type { HydratedPortfolioEntry, HydratedProductSlide, HydratedQueryItem } from './contracts'
import { publishedPortfolio } from '../creator-studio/portfolio-public'
import {
  catalogProductFromDocument,
  formatMinorMoney,
  resolveActiveOffer,
} from '../commerce/catalog'

/**
 * Typed public collection adapters behind the revision-R1 binding
 * vocabulary (SITE-02 PX-08). Every public query the presentation
 * pipeline executes — a component's `query` prop, a block's `binding`,
 * the product carousel, the portfolio grid — flows through this
 * module, so the bounds and the permission discipline live in exactly
 * one place:
 *
 * - The query vocabulary is the frozen CAT-01 §3 / R1 set
 *   (`ContentQueryValue`): collections {content, events, albums,
 *   discussions}, limit 1..24, sort {newest, oldest, title}, optional
 *   tag. Execution re-validates and clamps — hydration runs on stored
 *   layouts, so execution never trusts that authoring-time validation
 *   ran. Out-of-vocabulary input resolves to an explicit unavailable
 *   state, never a throw and never a guess. (Widening the set is
 *   R1.6's pending-counterparty item; PX-08's DESIGN records the one
 *   widening the evidence supports — products — as a proposed R2
 *   item, and builds the commerce adapter outside the vocabulary
 *   instead of widening it unilaterally.)
 * - Permission-aware projection: rows pass the public discovery
 *   filter (same site, `canDiscoverPublic`, no required entitlement,
 *   forum discoverability, canonical path present and site-relative)
 *   before anything is projected, and the projection carries only
 *   public fields. A members-gated record resolved as a single item
 *   projects locked — title only, no payload.
 * - Hard caps, no N+1: one `payload.find` per distinct query, with
 *   the fetch bounded at `limit * 4` (hard cap 96) because the
 *   permission filter is in-memory (Payload `where` cannot express
 *   `canDiscoverPublic`). Projection reads only fields of the
 *   already-fetched rows (depth 1), so result counts never multiply
 *   queries. A per-document cache keyed by the canonical query makes
 *   blocks carrying the identical query share one find.
 */

export const QUERY_RESULT_CAP = 24
const QUERY_FETCH_CAP = 96
const EXCERPT_CAP = 240
const TAG_PROJECTION_CAP = 8

export const BOUNDED_QUERY_COLLECTIONS = ['content', 'events', 'albums', 'discussions'] as const
export type BoundedQueryCollection = (typeof BOUNDED_QUERY_COLLECTIONS)[number]

export type PublicQueryOutcome =
  | { state: 'ok'; items: HydratedQueryItem[] }
  | { state: 'empty' }
  | { state: 'unavailable'; reason: string }

export type PublicReferenceOutcome =
  | { state: 'ok'; item: HydratedQueryItem }
  | { state: 'locked'; item: HydratedQueryItem }
  | { state: 'unavailable'; reason: string }

export type ProductQueryOutcome =
  | { state: 'ok'; items: HydratedProductSlide[] }
  | { state: 'empty' }
  | { state: 'unavailable'; reason: string }

export type PortfolioQueryOutcome =
  | { state: 'ok'; items: HydratedPortfolioEntry[] }
  | { state: 'empty' }
  | { state: 'unavailable'; reason: string }

type StoreDoc = Record<string, unknown>

/** Per-document adapter cache: canonical query key → in-flight outcome. */
export type QueryAdapterCache = Map<string, Promise<PublicQueryOutcome>>
export const createQueryAdapterCache = (): QueryAdapterCache => new Map()

const clampLimit = (value: unknown, fallback: number): number =>
  Math.min(QUERY_RESULT_CAP, Math.max(1, Math.trunc(Number(value)) || fallback))

/**
 * Re-validate a stored query value against the frozen vocabulary.
 * Returns the canonical query, or null when the value names something
 * outside the bounded set (an unknown collection is the only hard
 * failure; every other field clamps to its nearest legal value,
 * exactly as the authoring validator's bounds imply).
 */
export function normalizeBoundedQuery(raw: unknown): ContentQueryValue | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const query = raw as Partial<ContentQueryValue>
  if (!BOUNDED_QUERY_COLLECTIONS.includes(query.collection as BoundedQueryCollection)) return null
  return {
    collection: query.collection as ContentQueryValue['collection'],
    limit: clampLimit(query.limit, 6),
    sort: (['newest', 'oldest', 'title'].includes(String(query.sort))
      ? query.sort
      : 'newest') as ContentQueryValue['sort'],
    ...(typeof query.tag === 'string' && query.tag.trim() ? { tag: query.tag.trim() } : {}),
  }
}

const docSite = (doc: StoreDoc): string =>
  typeof doc.site === 'string' ? doc.site : String((doc.site as { id?: unknown })?.id ?? '')

const sanePath = (value: unknown): string | null =>
  typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : null

const tagNames = (doc: StoreDoc): string[] => {
  if (!Array.isArray(doc.tags)) return []
  const names: string[] = []
  for (const tag of doc.tags as unknown[]) {
    const name =
      typeof tag === 'string'
        ? tag
        : String(
            (tag as StoreDoc)?.name ?? (tag as StoreDoc)?.title ?? (tag as StoreDoc)?.slug ?? '',
          )
    if (name) names.push(name)
    if (names.length >= TAG_PROJECTION_CAP) break
  }
  return names
}

const projectQueryItem = (doc: StoreDoc): HydratedQueryItem | null => {
  const href = sanePath(doc.canonicalPath)
  if (!href) return null
  const excerptSource =
    typeof doc.excerpt === 'string' && doc.excerpt.trim()
      ? doc.excerpt
      : typeof doc.summary === 'string'
        ? doc.summary
        : ''
  const excerpt = excerptSource.trim().slice(0, EXCERPT_CAP)
  const dateISO =
    typeof doc.publishedAt === 'string' && doc.publishedAt
      ? doc.publishedAt
      : typeof doc.createdAt === 'string'
        ? doc.createdAt
        : undefined
  const tags = tagNames(doc)
  return {
    id: String(doc.id),
    title: String(doc.title ?? doc.name),
    href,
    ...(excerpt ? { excerpt } : {}),
    ...(dateISO ? { dateISO } : {}),
    ...(tags.length ? { tags } : {}),
  }
}

/** The public discovery filter, shared by the list and item adapters. */
const isPubliclyDiscoverable = (doc: StoreDoc, siteId: string): boolean => {
  const forum = doc.forum && typeof doc.forum === 'object' ? (doc.forum as StoreDoc) : undefined
  return (
    docSite(doc) === siteId &&
    canDiscoverPublic(doc as never) &&
    !doc.requiredEntitlement &&
    (!forum || canDiscoverPublic(forum as never)) &&
    sanePath(doc.canonicalPath) !== null
  )
}

const statusesFor = (collection: BoundedQueryCollection): string[] | undefined =>
  collection === 'content'
    ? ['published', 'updated', 'scheduled']
    : collection === 'events'
      ? ['published', 'scheduled']
      : collection === 'discussions'
        ? ['open']
        : undefined

export type PublicQueryOptions = {
  /** Component rule (article-list/article-grid): restrict content rows
   * to one content type. Not part of the query vocabulary. */
  contentType?: string
  cache?: QueryAdapterCache
}

async function executePublicQuery(
  payload: Payload,
  siteId: string,
  query: ContentQueryValue,
  options: PublicQueryOptions,
): Promise<PublicQueryOutcome> {
  const collection = query.collection as BoundedQueryCollection
  if (!isRegisteredCollection(payload, collection))
    return {
      state: 'unavailable',
      reason: 'That collection is not available on this site.',
    }
  const statuses = statusesFor(collection)
  const result = await payload.find({
    collection,
    where: {
      and: [
        { site: { equals: siteId } },
        ...(collection === 'content' && options.contentType
          ? [{ contentType: { equals: options.contentType } }]
          : []),
        ...(statuses ? [{ status: { in: statuses } }] : []),
      ],
    },
    limit: Math.min(QUERY_FETCH_CAP, query.limit * 4),
    sort: query.sort === 'oldest' ? 'createdAt' : query.sort === 'title' ? 'title' : '-createdAt',
    depth: 1,
    overrideAccess: true,
  } as never)
  const wantedTag = query.tag?.toLowerCase()
  const items: HydratedQueryItem[] = []
  for (const doc of result.docs as unknown as StoreDoc[]) {
    if (items.length >= query.limit) break
    if (!isPubliclyDiscoverable(doc, siteId)) continue
    if (wantedTag && !tagNames(doc).some((name) => name.toLowerCase() === wantedTag)) continue
    const item = projectQueryItem(doc)
    if (item) items.push(item)
  }
  return items.length ? { state: 'ok', items } : { state: 'empty' }
}

/**
 * Execute one bounded content query for a site's public surface.
 * Identical queries sharing a cache execute exactly once.
 */
export function runPublicQuery(
  payload: Payload,
  siteId: string,
  rawQuery: unknown,
  options: PublicQueryOptions = {},
): Promise<PublicQueryOutcome> {
  const query = normalizeBoundedQuery(rawQuery)
  if (!query)
    return Promise.resolve({
      state: 'unavailable',
      reason: 'That query is outside the supported public collections.',
    })
  const key = JSON.stringify([
    siteId,
    query.collection,
    query.limit,
    query.sort,
    query.tag ?? '',
    options.contentType ?? '',
  ])
  const cached = options.cache?.get(key)
  if (cached) return cached
  const outcome = executePublicQuery(payload, siteId, query, options).catch(
    () =>
      ({
        state: 'unavailable',
        reason: 'That query could not be run on this site.',
      }) as PublicQueryOutcome,
  )
  options.cache?.set(key, outcome)
  return outcome
}

/**
 * Resolve one record as a public item (the query-item adapter).
 * Existence is only ever confirmed for records on this site; a draft
 * confirms nothing, and an entitlement-gated record projects locked —
 * title only, no href, no excerpt, no date.
 */
export async function resolvePublicReference(
  payload: Payload,
  siteId: string,
  collection: string,
  id: string,
): Promise<PublicReferenceOutcome> {
  if (!BOUNDED_QUERY_COLLECTIONS.includes(collection as BoundedQueryCollection))
    return {
      state: 'unavailable',
      reason: 'That collection is not available for public queries.',
    }
  if (!isRegisteredCollection(payload, collection))
    return { state: 'unavailable', reason: 'That collection is not available on this site.' }
  if (!id) return { state: 'unavailable', reason: 'No item is selected.' }
  const result = await payload
    .find({
      collection,
      where: { and: [{ id: { equals: id } }, { site: { equals: siteId } }] },
      limit: 1,
      depth: 1,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  const doc = (result?.docs as unknown as StoreDoc[] | undefined)?.[0]
  if (!doc || docSite(doc) !== siteId)
    return { state: 'unavailable', reason: 'The selected item is not available on this site.' }
  if (!canRenderPublic(doc as never))
    return { state: 'unavailable', reason: 'The selected item is not published.' }
  if (doc.requiredEntitlement)
    return {
      state: 'locked',
      item: { id: String(doc.id), title: String(doc.title ?? doc.name), locked: true },
    }
  const item = projectQueryItem(doc)
  if (!item)
    return { state: 'unavailable', reason: 'The selected item is not available on this site.' }
  return { state: 'ok', item }
}

/**
 * The commerce adapter behind `commerce.product-carousel`: the
 * catalog's published, same-site products projected with the public
 * catalog route's own presentation rules (first active offer,
 * first purchasable variant, formatted minor-unit price). Products
 * sit outside the frozen query vocabulary, so this adapter speaks
 * the catalog contract directly (see DESIGN §5 for the R2 item this
 * evidence supports).
 */
export async function runProductQuery(
  payload: Payload,
  siteId: string,
  options: { limit?: unknown; featuredOnly?: boolean } = {},
): Promise<ProductQueryOutcome> {
  if (!isRegisteredCollection(payload, 'products'))
    return { state: 'unavailable', reason: 'The product catalog is not available on this site.' }
  const limit = clampLimit(options.limit, 8)
  const result = await payload
    .find({
      collection: 'products',
      where: {
        and: [
          { state: { equals: 'published' } },
          { site: { equals: siteId } },
          ...(options.featuredOnly ? [{ featured: { equals: true } }] : []),
        ],
      },
      limit: Math.min(QUERY_FETCH_CAP, limit * 4),
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  if (!result) return { state: 'unavailable', reason: 'The product catalog could not be read.' }
  const items: HydratedProductSlide[] = []
  for (const doc of result.docs as unknown as StoreDoc[]) {
    if (items.length >= limit) break
    if (docSite(doc) !== siteId) continue
    const product = catalogProductFromDocument(doc)
    const href = sanePath(product.canonicalPath)
    if (!href || !product.name) continue
    // The /api/catalog route's presentation rules, mirrored exactly.
    const currency = product.offers.find((offer) => offer.status === 'active')?.currency ?? 'USD'
    const variants = product.variants
      .filter((variant) => variant.status !== 'archived')
      .map((variant) => ({
        variant,
        offer: resolveActiveOffer(product, { variantSku: variant.sku, currency }),
      }))
    const offer = variants.find((option) => option.offer)?.offer
    const firstPurchasable = variants.find(
      ({ variant, offer: variantOffer }) =>
        variantOffer &&
        variant.status !== 'unavailable' &&
        (variant.inventory?.policy !== 'tracked' || Number(variant.inventory.quantity) > 0),
    )
    items.push({
      id: String(doc.id),
      name: product.name,
      href,
      price: offer ? formatMinorMoney(offer.amountMinor, offer.currency) : 'Price unavailable',
      available: Boolean(firstPurchasable),
      ...(product.summary ? { summary: product.summary.slice(0, EXCERPT_CAP) } : {}),
    })
  }
  return items.length ? { state: 'ok', items } : { state: 'empty' }
}

/**
 * The portfolio adapter behind `publisher.portfolio-grid`: the site's
 * albums and creator projects, each passed through the portfolio
 * module's own published gate WITHOUT request headers — so
 * members-visibility pages resolve to nothing and are excluded
 * rather than leaked — projecting only pages whose published
 * visibility is public.
 */
export async function runPortfolioQuery(
  payload: Payload,
  siteId: string,
  options: { limit?: unknown } = {},
): Promise<PortfolioQueryOutcome> {
  const kinds = (['albums', 'creator-projects'] as const).filter((collection) =>
    isRegisteredCollection(payload, collection),
  )
  if (!kinds.length)
    return { state: 'unavailable', reason: 'Portfolios are not available on this site.' }
  const limit = clampLimit(options.limit, 12)
  const candidates: Array<{ collection: (typeof kinds)[number]; doc: StoreDoc }> = []
  for (const collection of kinds) {
    const result = await payload
      .find({
        collection,
        where: { site: { equals: siteId } },
        limit: QUERY_RESULT_CAP,
        sort: '-createdAt',
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    for (const doc of (result?.docs as unknown as StoreDoc[] | undefined) ?? [])
      candidates.push({ collection, doc })
  }
  candidates.sort((a, b) =>
    String(b.doc.createdAt ?? '').localeCompare(String(a.doc.createdAt ?? '')),
  )
  const items: HydratedPortfolioEntry[] = []
  for (const { collection, doc } of candidates) {
    if (items.length >= limit) break
    if (docSite(doc) !== siteId) continue
    const href = sanePath(doc.canonicalPath)
    if (!href) continue
    const page = await publishedPortfolio(payload, collection, doc as never, siteId).catch(
      () => null,
    )
    if (!page || page.draft.visibility !== 'public') continue
    const summary = page.draft.summary?.trim().slice(0, EXCERPT_CAP)
    items.push({
      id: String(doc.id),
      title: page.draft.title || String(doc.title ?? doc.name ?? 'Portfolio'),
      href,
      kind: collection === 'albums' ? 'album' : 'project',
      ...(summary ? { summary } : {}),
    })
  }
  return items.length ? { state: 'ok', items } : { state: 'empty' }
}
