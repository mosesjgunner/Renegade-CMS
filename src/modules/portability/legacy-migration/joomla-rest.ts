import { parseContentAndArtifacts } from './parser'
import {
  boundedText,
  cycleCheck,
  fail,
  plain,
  publicUrl,
  record,
  slug,
  type Row,
} from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const JOOMLA_REST_SNAPSHOT = 'renegade-joomla-rest-snapshot-v1'
function sourceId(value: unknown): string {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof text !== 'string' || !/^[1-9][0-9]{0,14}$/.test(text))
    return fail('Invalid Joomla source ID.')
  return text
}
const isOne = (v: unknown) => v === 1 || v === '1'
function date(value: unknown): number {
  const text = boundedText(value, 30, 'Joomla UTC date')
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}Z?$/.test(text))
    return fail('Invalid Joomla UTC date.')
  const result = Date.parse(text.replace(' ', 'T').replace(/Z?$/, 'Z'))
  if (!Number.isFinite(result)) return fail('Invalid Joomla UTC date.')
  return result
}
type Resource = { id: string; attributes: Row; relationships: Row }
function relationshipId(value: unknown, type: string) {
  const node = record(value)
  if (node.type !== type) return fail('Unexpected Joomla relationship type.')
  return sourceId(node.id)
}
function categoryId(row: Resource) {
  const relation = row.relationships.category
  const declared = row.attributes.catid === undefined ? undefined : sourceId(row.attributes.catid)
  if (relation === undefined) return declared ?? fail('Missing Joomla category relationship.')
  const linked = relationshipId(record(relation).data, 'categories')
  if (declared !== undefined && declared !== linked)
    return fail('Conflicting Joomla category relationship.')
  return linked
}
function tagIds(row: Resource): string[] {
  const relation = row.relationships.tags
  const data = relation === undefined ? row.attributes.tags : record(relation).data
  if (!Array.isArray(data) || data.length > 100)
    return fail('Supply explicit Joomla tag relationships.')
  return [
    ...new Set(data.map((v) => (relation === undefined ? sourceId(v) : relationshipId(v, 'tags')))),
  ]
}
/** A page receipt contains the raw data array and declared offset/limit/total, not a remote URL to fetch. */
function resources(value: unknown, type: string, endpoint: string, origin: string): Resource[] {
  if (!Array.isArray(value) || !value.length || value.length > 10)
    return fail('Incomplete Joomla page receipts.')
  const result: Resource[] = []
  const seen = new Set<string>()
  let total: number | undefined
  let limit: number | undefined
  for (const [i, element] of value.entries()) {
    const page = record(element)
    if (
      typeof page.limit !== 'number' ||
      !Number.isInteger(page.limit) ||
      page.limit < 1 ||
      page.limit > 100 ||
      typeof page.total !== 'number' ||
      !Number.isInteger(page.total) ||
      page.total < 0 ||
      page.total > 1000
    )
      return fail('Invalid Joomla page receipt.')
    total ??= page.total
    limit ??= page.limit
    if (
      total !== page.total ||
      limit !== page.limit ||
      page.offset !== i * limit ||
      !Array.isArray(page.data) ||
      page.data.length !== Math.min(limit, Math.max(0, total - i * limit)) ||
      value.length !== Math.max(1, Math.ceil(total / limit))
    )
      return fail('Incomplete or inconsistent Joomla pagination.')
    if (page.next !== undefined && page.next !== null) {
      const next = publicUrl(page.next, origin)
      if (
        i === value.length - 1 ||
        next.pathname !== endpoint ||
        next.searchParams.get('page[offset]') !== String((i + 1) * limit) ||
        next.searchParams.get('page[limit]') !== String(limit) ||
        [...next.searchParams.keys()].some((k) => !['page[offset]', 'page[limit]'].includes(k))
      )
        return fail('Invalid Joomla next page.')
    }
    for (const entry of page.data) {
      const row = record(entry)
      if (row.type !== type) return fail('Unexpected Joomla resource type.')
      const id = sourceId(row.id)
      if (seen.has(id)) return fail('Duplicate Joomla source ID.')
      seen.add(id)
      result.push({
        id,
        attributes: record(row.attributes),
        relationships: row.relationships === undefined ? {} : record(row.relationships),
      })
    }
  }
  return result
}

/** Authorized local JSON:API receipts plus operator-supplied anonymous route/asset inventory.
 * Management API state alone is not public authorization. No network or credentials. */
export function parseJoomlaRestSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (root.format !== JOOMLA_REST_SNAPSHOT) return fail('Unsupported Joomla snapshot.')
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const title = plain(boundedText(root.siteTitle, 160, 'site title'))
  if (!title) return fail('Site title is required.')
  const captured = date(root.capturedAt)
  const version = boundedText(root.sourceVersion, 32, 'source version')
  if (!/^([56])\.\d+\.\d+$/.test(version))
    return fail('Only modern Joomla 5/6 export snapshots are supported.')
  if (
    !Array.isArray(root.anonymousViewLevelIds) ||
    root.anonymousViewLevelIds.length < 1 ||
    root.anonymousViewLevelIds.length > 30
  )
    return fail('Declare the source anonymous viewing access levels.')
  const publicLevels = new Set(root.anonymousViewLevelIds.map(sourceId))
  const isPublic = (a: Row) => {
    try {
      return publicLevels.has(sourceId(a.access))
    } catch {
      return false
    }
  }
  const collections = record(root.collections)
  const base = '/api/index.php/v1/'
  const articles = resources(
    collections.articles,
    'articles',
    base + 'content/articles',
    origin.origin,
  )
  const categoryRows = resources(
    collections.categories,
    'categories',
    base + 'content/categories',
    origin.origin,
  )
  const tagRows = resources(collections.tags, 'tags', base + 'tags', origin.origin)
  if (
    !Array.isArray(root.mediaInventory) ||
    root.mediaInventory.length > 250 ||
    articles.length + categoryRows.length + tagRows.length + root.mediaInventory.length > 1250
  )
    return fail('Joomla snapshot exceeds record or media limits.')
  const warnings = [
    'Local Joomla snapshot only; anonymous route and access-level receipts are operator-supplied, not independently verified. Menus, custom fields, modules, plugins, themes, identities and multilingual associations are not imported.',
  ]
  const categoryRoot = sourceId(root.categoryRootId)
  const tax = (input: Resource[], kind: 'category' | 'tag') => {
    const rows = input.filter(
      ({ attributes, id }) =>
        (kind !== 'category' || id !== categoryRoot) &&
        isOne(attributes.published) &&
        isPublic(attributes),
    )
    // For categories reject missing/nonpublic ancestors rather than flattening or revealing their labels.
    const edges = new Map(
      rows.map(({ id, attributes }) => {
        const parent = kind === 'category' ? sourceId(attributes.parent_id) : undefined
        return [id, parent === categoryRoot ? undefined : parent]
      }),
    )
    cycleCheck(edges)
    const slugs = new Map(rows.map(({ id, attributes }) => [id, slug(attributes.alias)]))
    if (new Set(slugs.values()).size !== slugs.size) return fail('Duplicate Joomla taxonomy alias.')
    const terms: NormalizedTaxonomy[] = rows.map(({ id, attributes }) => ({
      id,
      name: plain(boundedText(attributes.title, 200, 'term title')),
      slug: slugs.get(id)!,
      taxonomy: kind,
      parentSlug: slugs.get(edges.get(id) ?? ''),
    }))
    if (rows.length !== input.length)
      warnings.push(`${input.length - rows.length} unavailable ${kind} records excluded.`)
    return { slugs, terms }
  }
  const categories = tax(categoryRows, 'category'),
    tags = tax(tagRows, 'tag')
  const routes = record(root.anonymousArticleRoutes)
  const eligible = articles.filter((row) => {
    const { id, attributes: a } = row
    if (!isOne(a.state) || !isPublic(a) || !Object.hasOwn(routes, id)) return false
    if (!categories.slugs.has(categoryId(row))) return false
    const from = date(a.publish_up)
    const until =
      a.publish_down === null || a.publish_down === '0000-00-00 00:00:00'
        ? Infinity
        : date(a.publish_down)
    return from <= captured && until > captured
  })
  if (!eligible.length) return fail('No explicitly public Joomla articles.')
  if (eligible.length !== articles.length)
    warnings.push(
      `${articles.length - eligible.length} nonpublic or protection-unknown content records excluded without retaining their fields.`,
    )
  const publicIds = new Set(eligible.map(({ id }) => id))
  const media: NormalizedMedia[] = []
  const mediaIds = new Set<string>(),
    names = new Set<string>(),
    featured = new Map<string, string>()
  for (const row of root.mediaInventory.map(record)) {
    const id = sourceId(row.id),
      parent = sourceId(row.articleId)
    if (mediaIds.has(id)) return fail('Duplicate Joomla media ID.')
    mediaIds.add(id)
    if (row.anonymousRead !== true || !publicIds.has(parent)) continue
    const url = publicUrl(row.sourceUrl, origin.origin)
    if (url.search) return fail('Media source URL must not contain a query.')
    const name = url.pathname.split('/').pop() || ''
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(name) || names.has(name))
      return fail('Ambiguous media filename.')
    names.add(name)
    if (row.featured === true) {
      if (featured.has(parent)) return fail('Multiple featured media references.')
      featured.set(parent, id)
    }
    media.push({
      id,
      sourceUrl: url.href,
      fileName: name,
      title: name,
      altText: plain(boundedText(row.altText ?? '', 500, 'media alt text')),
    })
  }
  if (root.mediaInventory.length !== media.length)
    warnings.push(
      `${root.mediaInventory.length - media.length} nonpublic or parent-unknown media excluded.`,
    )
  const slugs = new Set<string>(),
    urls = new Set<string>()
  const items: NormalizedItem[] = eligible.map((row) => {
    const { id, attributes: a } = row
    const alias = slug(a.alias),
      url = publicUrl(routes[id], origin.origin)
    if (url.search || slugs.has(alias) || urls.has(url.href))
      return fail('Duplicate or unsupported Joomla public route.')
    slugs.add(alias)
    urls.add(url.href)
    const title = plain(boundedText(a.title, 250, 'article title'))
    if (!title) return fail('Article title is required.')
    // 5.4.12 renders combined text; later documented views may return separate intro/full text.
    const split = a.introtext !== undefined || a.fulltext !== undefined
    const intro = split
      ? boundedText(a.introtext, 256000, 'introtext')
      : boundedText(a.text, 256000, 'article text')
    const rawContent = split ? intro + '\n' + boundedText(a.fulltext, 256000, 'fulltext') : intro
    const parsed = parseContentAndArtifacts(rawContent, 'Joomla article ' + id)
    const tagSlugs = tagIds(row).map((v) => tags.slugs.get(v) ?? fail('Unresolved Joomla tag.'))
    return {
      id,
      postType: 'post',
      title,
      slug: alias,
      originalUrl: url.href,
      publishedAt: new Date(date(a.publish_up)).toISOString(),
      status: 'publish',
      authorLogin: '',
      excerpt: plain(intro).slice(0, 4000),
      rawContent,
      parsedBlocks: parsed.parsedBlocks,
      categories: [categories.slugs.get(categoryId(row))!],
      tags: tagSlugs,
      featuredMediaId: featured.get(id),
      seo: {},
      unsupported: parsed.unsupported,
    }
  })
  return {
    site: {
      title,
      link: origin.origin,
      baseSiteUrl: origin.origin,
      baseBlogUrl: origin.origin,
      description: '',
      language: '',
    },
    authors: [],
    categories: categories.terms,
    tags: tags.terms,
    menus: [],
    media,
    items,
    sourceWarnings: warnings,
    sourceFormat: 'joomla-rest-snapshot',
  }
}
