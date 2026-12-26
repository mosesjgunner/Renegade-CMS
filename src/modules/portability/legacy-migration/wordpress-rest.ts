import { parseContentAndArtifacts } from './parser'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const WORDPRESS_REST_SNAPSHOT = 'renegade-wordpress-rest-snapshot-v1'
export const MAX_WORDPRESS_REST_BYTES = 1024 * 1024
type Row = Record<string, unknown>
const fail = (message: string): never => {
  throw new Error(message)
}
const record = (v: unknown): Row => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('Expected a REST object.')
  return v as Row
}
function boundedText(v: unknown, max: number, name: string): string {
  if (typeof v !== 'string' || v.length > max) return fail('Invalid ' + name + '.')
  return v
}
function id(v: unknown): string {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) return fail('Invalid source ID.')
  return String(v)
}
function optionalId(v: unknown): string | undefined {
  return v === undefined || v === 0 ? undefined : id(v)
}
function slug(v: unknown): string {
  const s = boundedText(v, 160, 'source slug')
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return fail('Unsupported source slug.')
  return s
}
const plain = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
function rendered(v: unknown, label: string): string {
  return boundedText(record(v).rendered, 256_000, label)
}
function publicUrl(v: unknown, origin?: string): URL {
  let url: URL
  try {
    url = new URL(boundedText(v, 2048, 'source URL'))
  } catch {
    return fail('Invalid source URL.')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (origin && url.origin !== origin) ||
    !url.hostname.includes('.') ||
    /^(?:\d+\.|localhost\.|.*\.local$)/i.test(url.hostname)
  )
    return fail('Source URL must be same-origin public HTTPS.')
  return url
}
function pages(input: unknown, key: string, origin: string): Row[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 10)
    return fail('Incomplete REST pages: ' + key)
  const rows: Row[] = []
  for (let i = 0; i < input.length; i++) {
    const page = record(input[i])
    if (
      page.page !== i + 1 ||
      page.totalPages !== input.length ||
      !Array.isArray(page.records) ||
      page.records.length > 100
    )
      return fail('Invalid REST pagination: ' + key)
    // Snapshot pages are supplied locally and never fetched. Validate any recorded next URL.
    if (page.next !== undefined && page.next !== null) {
      const next = publicUrl(page.next, origin)
      if (
        i === input.length - 1 ||
        next.pathname !== '/wp-json/wp/v2/' + key ||
        next.searchParams.get('page') !== String(i + 2) ||
        [...next.searchParams.keys()].some((k) => !['page', 'per_page'].includes(k))
      )
        return fail('Invalid REST next page: ' + key)
    }
    rows.push(...page.records.map(record))
  }
  const ids = new Set<string>()
  for (const row of rows) {
    const key = id(row.id)
    if (ids.has(key)) return fail('Duplicate source ID.')
    ids.add(key)
  }
  return rows
}
function cycleCheck(edges: Map<string, string | undefined>) {
  for (const key of edges.keys()) {
    const seen = new Set<string>()
    let cursor: string | undefined = key
    while (cursor) {
      if (seen.has(cursor)) return fail('Cyclic source hierarchy.')
      if (!edges.has(cursor)) return fail('Missing source parent.')
      seen.add(cursor)
      cursor = edges.get(cursor)
    }
  }
}

/** Local, authorized snapshot of wp/v2 list responses. No HTTP, credentials, or source writes.
 * Only explicit public posts/pages and their attached public media are accepted. */
export function parseWordpressRestSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > MAX_WORDPRESS_REST_BYTES)
    return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (root.format !== WORDPRESS_REST_SNAPSHOT) return fail('Unsupported REST snapshot format.')
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const siteTitle = plain(boundedText(root.siteTitle, 160, 'site title'))
  if (!siteTitle) return fail('Site title is required.')
  const collections = record(root.collections)
  const posts = pages(collections.posts, 'posts', origin.origin)
  const pageRows = pages(collections.pages, 'pages', origin.origin)
  const categoryRows = pages(collections.categories, 'categories', origin.origin)
  const tagRows = pages(collections.tags, 'tags', origin.origin)
  const mediaRows = pages(collections.media, 'media', origin.origin)
  if (
    posts.length + pageRows.length + categoryRows.length + tagRows.length + mediaRows.length >
    1250
  )
    return fail('REST snapshot exceeds 1250 records.')
  if (mediaRows.length > 250) return fail('REST snapshot exceeds 250 media records.')
  const warnings: string[] = [
    'Local REST snapshot only; source authorization, live completeness, plugin fields, comments, authors, menus and theme behavior are not verified or imported. Pages become editable native content, not competing page layouts.',
  ]
  const taxonomy = (rows: Row[], kind: 'category' | 'tag') => {
    const slugs = new Map(rows.map((row) => [id(row.id), slug(row.slug)]))
    if (new Set(slugs.values()).size !== slugs.size) return fail('Duplicate taxonomy slug.')
    const edges = new Map(
      rows.map((row) => [id(row.id), kind === 'category' ? optionalId(row.parent) : undefined]),
    )
    cycleCheck(edges)
    const terms: NormalizedTaxonomy[] = rows.map((row) => ({
      id: id(row.id),
      slug: slugs.get(id(row.id))!,
      name: plain(boundedText(row.name, 200, 'term name')),
      taxonomy: kind,
      parentSlug: slugs.get(edges.get(id(row.id)) ?? ''),
    }))
    return { slugs, terms }
  }
  const categories = taxonomy(categoryRows, 'category')
  const tags = taxonomy(tagRows, 'tag')
  const visible = (row: Row) =>
    row.status === 'publish' &&
    (row.password === undefined || row.password === '') &&
    record(row.content).protected === false &&
    record(row.excerpt).protected === false
  const raw = [
    ...posts.map((row) => ({ row, type: 'post' as const })),
    ...pageRows.map((row) => ({ row, type: 'page' as const })),
  ]
  if (new Set(raw.map(({ row }) => id(row.id))).size !== raw.length)
    return fail('Duplicate post/page source ID.')
  const publicRows = raw.filter(({ row }) => visible(row))
  if (raw.length !== publicRows.length)
    warnings.push(
      `${raw.length - publicRows.length} nonpublic or protection-unknown content records excluded without retaining their fields.`,
    )
  if (publicRows.length === 0) return fail('No explicitly public source content.')
  const publicIds = new Set(publicRows.map(({ row }) => id(row.id)))
  const media: NormalizedMedia[] = []
  const mediaNames = new Set<string>()
  for (const row of mediaRows) {
    if (
      !(
        (row.status === 'inherit' || row.status === 'publish') &&
        publicIds.has(String(row.post)) &&
        (row.password === undefined || row.password === '')
      )
    )
      continue
    const url = publicUrl(row.source_url, origin.origin)
    if (url.search) return fail('Media source URL must not contain a query.')
    const name = url.pathname.split('/').pop() || ''
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(name) || mediaNames.has(name))
      return fail('Ambiguous media filename.')
    mediaNames.add(name)
    media.push({
      id: id(row.id),
      sourceUrl: url.href,
      fileName: name,
      title: name,
      altText: plain(boundedText(row.alt_text ?? '', 500, 'media alt text')),
    })
  }
  if (mediaRows.length !== media.length)
    warnings.push(
      `${mediaRows.length - media.length} media records excluded because public parent or visibility was not established.`,
    )
  const mediaIds = new Set(media.map((m) => m.id))
  const itemSlugs = new Set<string>()
  const itemUrls = new Set<string>()
  function terms(value: unknown, map: Map<string, string>): string[] {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 100) return fail('Invalid taxonomy references.')
    return [...new Set(value.map((v) => map.get(id(v)) ?? fail('Unresolved taxonomy reference.')))]
  }
  const items: NormalizedItem[] = publicRows.map(({ row, type }) => {
    const itemId = id(row.id)
    const itemSlug = slug(row.slug)
    const link = publicUrl(row.link, origin.origin)
    if (
      [...link.searchParams].some(
        ([key, value]) => !['p', 'page_id'].includes(key) || !/^\d+$/.test(value),
      )
    )
      return fail('Unsupported source URL query.')
    const originalUrl = link.href
    if (itemSlugs.has(itemSlug) || itemUrls.has(originalUrl))
      return fail('Duplicate content slug or source URL.')
    itemSlugs.add(itemSlug)
    itemUrls.add(originalUrl)
    const title = plain(rendered(row.title, 'title'))
    if (!title || title.length > 250) return fail('Invalid title.')
    const excerpt = plain(rendered(row.excerpt, 'excerpt')).slice(0, 4000)
    const rawContent = rendered(row.content, 'content')
    const date = boundedText(row.date_gmt, 30, 'publication date')
    const parsedDate = new Date(date.endsWith('Z') ? date : date + 'Z')
    if (!Number.isFinite(parsedDate.getTime())) return fail('Invalid publication date.')
    const parsed = parseContentAndArtifacts(rawContent, 'REST item ' + itemId)
    const feature = optionalId(row.featured_media)
    if (feature && !mediaIds.has(feature))
      warnings.push('Source item ' + itemId + ' has an unavailable featured media reference.')
    return {
      id: itemId,
      postType: type,
      title,
      slug: itemSlug,
      originalUrl,
      publishedAt: parsedDate.toISOString(),
      status: 'publish',
      authorLogin: '',
      excerpt,
      rawContent,
      parsedBlocks: parsed.parsedBlocks,
      categories: terms(row.categories, categories.slugs),
      tags: terms(row.tags, tags.slugs),
      parentId: type === 'page' ? optionalId(row.parent) : undefined,
      featuredMediaId: feature && mediaIds.has(feature) ? feature : undefined,
      seo: {},
      unsupported: parsed.unsupported,
    }
  })
  cycleCheck(new Map(items.filter((i) => i.postType === 'page').map((i) => [i.id, i.parentId])))
  return {
    site: {
      title: siteTitle,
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
    sourceFormat: 'wordpress-rest-snapshot',
  }
}
