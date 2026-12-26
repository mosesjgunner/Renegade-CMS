import { parseContentAndArtifacts } from './parser'
import { boundedText, fail, plain, publicUrl, record, slug, type Row } from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const DRUPAL_JSONAPI_SNAPSHOT = 'renegade-drupal-jsonapi-snapshot-v1'
function uuid(value: unknown): string {
  const id = boundedText(value, 36, 'Drupal UUID')
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return fail('Invalid Drupal UUID.')
  return id
}
function link(value: unknown, origin: string): URL {
  return publicUrl(typeof value === 'string' ? value : record(value).href, origin)
}
function timestamp(value: unknown): string {
  const date = boundedText(value, 40, 'Drupal timestamp')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(date) ||
    !Number.isFinite(Date.parse(date))
  )
    return fail('Invalid Drupal timestamp.')
  return new Date(date).toISOString()
}
type Resource = { id: string; type: string; attributes: Row; relationships: Row }
function resource(value: unknown): Resource {
  const r = record(value)
  return {
    id: uuid(r.id),
    type: boundedText(r.type, 80, 'Drupal resource type'),
    attributes: record(r.attributes),
    relationships: record(r.relationships ?? {}),
  }
}
function relation(value: unknown, type: string): string {
  const r = record(value)
  if (r.type !== type) return fail('Unexpected Drupal relationship type.')
  return uuid(r.id)
}
function relatedData(r: Resource, field: string) {
  if (!Object.hasOwn(r.relationships, field)) return fail('Missing Drupal relationship receipt.')
  return record(r.relationships[field]).data
}
/** Read captured JSON:API pages. Drupal may return fewer rows than page[limit] due to
 * entity access checks. A next link, not row count, establishes capture completeness. */
function collection(
  value: unknown,
  bundle: string,
  origin: string,
  included: Map<string, Resource>,
): Resource[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 21)
    return fail('Incomplete Drupal collection capture.')
  const results: Resource[] = []
  const seen = new Set<string>()
  let previousNext: string | undefined
  let limit: number | undefined
  const endpoint = '/jsonapi/node/' + bundle
  for (const [index, entry] of value.entries()) {
    const doc = record(entry)
    const links = record(doc.links)
    const self = link(links.self, origin)
    const offset = Number(self.searchParams.get('page[offset]') ?? '0')
    const size = Number(self.searchParams.get('page[limit]') ?? '50')
    if (
      self.pathname !== endpoint ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 50 ||
      offset !== index * size ||
      (limit !== undefined && limit !== size) ||
      (index > 0 && previousNext !== self.href) ||
      !Array.isArray(doc.data) ||
      doc.data.length > size
    )
      return fail('Invalid or incomplete Drupal pagination.')
    limit ??= size
    const next = links.next == null ? undefined : link(links.next, origin)
    if (
      Boolean(next) !== index < value.length - 1 ||
      (next &&
        (next.pathname !== endpoint ||
          next.searchParams.get('page[offset]') !== String(offset + size) ||
          Number(next.searchParams.get('page[limit]') ?? '50') !== size))
    )
      return fail('Invalid Drupal next page.')
    // A snapshot captures a single query, with no changing filters or credentials.
    const stableQuery = (url: URL) =>
      [...url.searchParams.entries()]
        .filter(([k]) => !['page[offset]', 'page[limit]'].includes(k))
        .sort()
        .map((entry) => JSON.stringify(entry))
        .join('\n')
    if (
      [...self.searchParams.keys()].some(
        (k) => !['page[offset]', 'page[limit]', 'include'].includes(k),
      ) ||
      (next && stableQuery(next) !== stableQuery(self))
    )
      return fail('Unsupported Drupal capture query.')
    previousNext = next?.href
    for (const raw of doc.data) {
      const r = resource(raw)
      if (r.type !== 'node--' + bundle || seen.has(r.id))
        return fail('Unexpected or duplicate Drupal node.')
      seen.add(r.id)
      results.push(r)
    }
    const related = doc.included ?? []
    if (!Array.isArray(related) || related.length > 250)
      return fail('Invalid Drupal included records.')
    for (const raw of related) {
      const r = resource(raw)
      if (included.size >= 1250) return fail('Drupal included-record limit exceeded.')
      const key = r.type + ':' + r.id
      const old = included.get(key)
      if (old && JSON.stringify(old) !== JSON.stringify(r))
        return fail('Conflicting Drupal included resource.')
      included.set(key, r)
    }
  }
  return results
}
export function parseDrupalJsonApiSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (root.format !== DRUPAL_JSONAPI_SNAPSHOT) return fail('Unsupported Drupal snapshot.')
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  if (!/^11\.\d+\.\d+$/.test(boundedText(root.sourceVersion, 32, 'Drupal version')))
    return fail('Only modern Drupal 11 snapshots are supported.')
  timestamp(root.capturedAt)
  const title = plain(boundedText(root.siteTitle, 160, 'site title'))
  if (!title) return fail('Site title is required.')
  const warnings = [
    'Local Drupal snapshot only; operator-supplied anonymous route/media receipts are not independently verified. Custom fields, themes, menus, comments, identities, translations and non-core bundles are not imported.',
  ]
  const bundles = record(root.unsupportedBundles ?? {})
  if (Object.keys(bundles).length > 100) return fail('Unexpected Drupal bundle inventory.')
  for (const [bundle, count] of Object.entries(bundles)) {
    if (
      !/^[a-z][a-z0-9_]{0,63}$/.test(bundle) ||
      ['article', 'page'].includes(bundle) ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > 1000
    )
      return fail('Invalid unsupported bundle receipt.')
    warnings.push(`Unsupported Drupal bundle ${bundle}: ${count} records not imported.`)
  }
  const included = new Map<string, Resource>()
  const collections = record(root.collections)
  if (Object.keys(collections).some((k) => !['article', 'page'].includes(k)))
    return fail('Supply unsupported bundle counts separately.')
  const nodes = [
    ...collection(collections.article, 'article', origin.origin, included),
    ...collection(collections.page, 'page', origin.origin, included),
  ]
  if (
    nodes.length > 1000 ||
    nodes.length + included.size > 1250 ||
    new Set(nodes.map((n) => n.id)).size !== nodes.length
  )
    return fail('Drupal snapshot record limit or duplicate UUID.')
  const routes = record(root.anonymousNodeRoutes)
  const publicNodes = nodes.filter(
    (n) => n.attributes.status === true && Object.hasOwn(routes, n.id),
  )
  if (!publicNodes.length) return fail('No explicitly public Drupal content.')
  if (nodes.length !== publicNodes.length)
    warnings.push(
      `${nodes.length - publicNodes.length} nonpublic or protection-unknown content records excluded without retaining their fields.`,
    )
  const inventory = record(root.mediaInventory)
  if (Object.keys(inventory).length > 250) return fail('Drupal media inventory limit exceeded.')
  const tags = new Map<string, NormalizedTaxonomy>()
  const media = new Map<string, NormalizedMedia>()
  const usedSlugs = new Set<string>(),
    usedUrls = new Set<string>(),
    tagSlugs = new Set<string>(),
    fileNames = new Set<string>()
  const lookup = (type: string, id: string) =>
    included.get(type + ':' + id) ?? fail('Missing Drupal included relationship.')
  const items: NormalizedItem[] = publicNodes.map((n) => {
    const a = n.attributes
    const route = publicUrl(routes[n.id], origin.origin)
    const alias = record(a.path).alias
    if (typeof alias === 'string' && alias !== route.pathname)
      return fail('Drupal alias differs from anonymous route.')
    if (route.search || route.pathname === '/' || route.pathname.includes('%'))
      return fail('Unsupported Drupal public route.')
    const name = slug(route.pathname.replace(/\/$/, '').split('/').pop())
    if (usedSlugs.has(name) || usedUrls.has(route.href))
      return fail('Duplicate Drupal public route.')
    usedSlugs.add(name)
    usedUrls.add(route.href)
    const heading = plain(boundedText(a.title, 250, 'node title'))
    if (!heading) return fail('Node title is required.')
    const body = record(a.body)
    const content = boundedText(body.processed ?? body.value, 256000, 'node body')
    const parsed = parseContentAndArtifacts(content, 'Drupal node ' + n.id)
    let assignedTags: string[] = []
    let featuredMediaId: string | undefined
    if (n.type === 'node--article') {
      const data = relatedData(n, 'field_tags')
      if (!Array.isArray(data) || data.length > 100) return fail('Invalid Drupal tags.')
      assignedTags = [
        ...new Set(
          data.map((raw) => {
            const id = relation(raw, 'taxonomy_term--tags')
            if (!tags.has(id)) {
              const term = lookup('taxonomy_term--tags', id)
              if (term.attributes.status !== true) return fail('Unavailable Drupal tag.')
              const label = plain(boundedText(term.attributes.name, 200, 'tag name'))
              if (!label) return fail('Drupal tag name is required.')
              // Core tags have no slug; UUID is stable and avoids collisions between labels.
              const key = 'tag-' + id
              if (tagSlugs.has(key)) return fail('Duplicate Drupal tag.')
              tagSlugs.add(key)
              tags.set(id, { id, name: label, slug: key, taxonomy: 'tag' })
            }
            return tags.get(id)!.slug
          }),
        ),
      ]
      const image = Object.hasOwn(n.relationships, 'field_image')
        ? relatedData(n, 'field_image')
        : relatedData(n, 'field_media_image')
      if (image !== null) {
        const ref = record(image)
        let fileId: string
        let alt = record(ref.meta ?? {}).alt
        if (ref.type === 'media--image') {
          const img = lookup('media--image', relation(ref, 'media--image'))
          if (img.attributes.status !== true) return fail('Unavailable Drupal image media.')
          const file = record(relatedData(img, 'field_media_image'))
          fileId = relation(file, 'file--file')
          alt = record(file.meta ?? {}).alt
        } else fileId = relation(ref, 'file--file')
        const file = lookup('file--file', fileId)
        const receipt = record(inventory[fileId])
        if (receipt.anonymousRead !== true)
          return fail('Drupal image has no anonymous read receipt.')
        const uri = record(file.attributes.uri)
        const publicPath = boundedText(uri.url, 2048, 'Drupal public file path')
        if (
          typeof uri.value !== 'string' ||
          !uri.value.startsWith('public://') ||
          !publicPath.startsWith('/') ||
          publicPath.startsWith('//')
        )
          return fail('Drupal file is not a public file.')
        const url = publicUrl(receipt.sourceUrl, origin.origin)
        if (url.search || url.pathname !== publicPath)
          return fail('Drupal file receipt does not match source.')
        const filename = url.pathname.split('/').pop() ?? ''
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(filename))
          return fail('Unsupported Drupal filename.')
        const altText = plain(boundedText(alt ?? '', 500, 'Drupal image alt'))
        if (media.has(fileId)) {
          if (media.get(fileId)?.altText !== altText)
            return fail('Conflicting Drupal image alt receipt.')
        } else {
          if (fileNames.has(filename)) return fail('Ambiguous Drupal media filename.')
          fileNames.add(filename)
          media.set(fileId, {
            id: fileId,
            sourceUrl: url.href,
            fileName: filename,
            title: filename,
            altText,
          })
        }
        featuredMediaId = fileId
      }
    }
    return {
      id: n.id,
      postType: n.type === 'node--page' ? 'page' : 'post',
      title: heading,
      slug: name,
      originalUrl: route.href,
      publishedAt: timestamp(a.created),
      status: 'publish',
      authorLogin: '',
      excerpt: plain(boundedText(body.summary ?? '', 4000, 'node summary')),
      rawContent: content,
      parsedBlocks: parsed.parsedBlocks,
      categories: [],
      tags: assignedTags,
      featuredMediaId,
      seo: {},
      unsupported: parsed.unsupported,
    }
  })
  if (Object.keys(inventory).length !== media.size)
    warnings.push(
      `${Object.keys(inventory).length - media.size} unreferenced or nonpublic media receipts excluded.`,
    )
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
    categories: [],
    tags: [...tags.values()],
    menus: [],
    media: [...media.values()],
    items,
    sourceWarnings: warnings,
    sourceFormat: 'drupal-jsonapi-snapshot',
  }
}
