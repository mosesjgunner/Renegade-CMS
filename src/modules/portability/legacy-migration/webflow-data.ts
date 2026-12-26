import { parseContentAndArtifacts } from './parser'
import { boundedText, fail, plain, publicUrl, record, slug, type Row } from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const WEBFLOW_DATA_SNAPSHOT = 'renegade-webflow-data-v2-snapshot-v1'
function objectId(value: unknown): string {
  const s = boundedText(value, 24, 'Webflow object ID')
  if (!/^[a-f0-9]{24}$/.test(s)) return fail('Invalid Webflow object ID.')
  return s
}
function timestamp(value: unknown): string {
  const s = boundedText(value, 40, 'Webflow timestamp')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) ||
    !Number.isFinite(Date.parse(s))
  )
    return fail('Invalid Webflow timestamp.')
  return new Date(s).toISOString()
}
type Entry = { id: string; data: Row; route: URL; publishedAt: string }
type Field = { type: string; validations: Row }
type Collection = {
  id: string
  role: 'post' | 'page' | 'tag'
  entries: Map<string, Entry>
  fields: Map<string, Field>
  mapping: Row
  count: number
}

function capture(
  value: unknown,
  collection: Row,
  locale: string,
  sourceOrigin: string,
): Collection {
  const id = objectId(collection.id)
  const entry = record(value)
  const schema = record(entry.schema)
  if (
    schema.id !== id ||
    schema.slug !== collection.slug ||
    !Array.isArray(schema.fields) ||
    schema.fields.length > 100
  )
    return fail('Webflow collection schema differs from inventory.')
  const mapping = record(entry.mapping)
  if (
    mapping.reviewedPublicContent !== true ||
    /^(?:products?|skus?|ecommerce|orders?|customers?|members?)$/i.test(String(collection.slug))
  )
    return fail('Webflow collection requires reviewed public non-commerce content.')
  const role = mapping.role
  if (role !== 'post' && role !== 'page' && role !== 'tag')
    return fail('Unsupported Webflow mapping.')
  const fields = new Map<string, Field>()
  for (const raw of schema.fields) {
    const f = record(raw)
    const key = slug(f.slug)
    if (fields.has(key)) return fail('Duplicate Webflow field.')
    fields.set(key, {
      type: boundedText(f.type, 40, 'Webflow field type'),
      validations: record(f.validations ?? {}),
    })
  }
  const field = (key: unknown, allowed: string[]) => {
    if (typeof key !== 'string' || !allowed.includes(fields.get(key)?.type ?? ''))
      return fail('Webflow mapping does not match collection field type.')
  }
  field('name', ['PlainText'])
  field('slug', ['PlainText'])
  if (role !== 'tag') {
    field(mapping.body, ['RichText'])
    if (mapping.summary !== undefined) field(mapping.summary, ['PlainText'])
    if (mapping.image !== undefined) field(mapping.image, ['Image'])
    if (mapping.tags !== undefined) field(mapping.tags, ['Reference', 'MultiReference'])
  }
  const pages = entry.pages
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 21)
    return fail('Incomplete Webflow collection capture.')
  const receipts = record(entry.anonymousRoutes)
  const entries = new Map<string, Entry>()
  const seen = new Set<string>()
  let offset = 0
  let total: number | undefined
  for (const page of pages) {
    const packet = record(page)
    const url = publicUrl(packet.requestUrl, 'https://api.webflow.com')
    if (
      url.pathname !== '/v2/collections/' + id + '/items/live' ||
      [...url.searchParams.keys()].some((k) => !['offset', 'limit', 'cmsLocaleId'].includes(k)) ||
      url.searchParams.get('cmsLocaleId') !== locale ||
      ['offset', 'limit', 'cmsLocaleId'].some((k) => url.searchParams.getAll(k).length !== 1)
    )
      return fail('Webflow capture must be the selected collection and locale, live endpoint only.')
    const doc = record(packet.response)
    const p = record(doc.pagination)
    const limit = p.limit
    if (
      typeof limit !== 'number' ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      p.offset !== offset ||
      url.searchParams.get('offset') !== String(offset) ||
      url.searchParams.get('limit') !== String(limit) ||
      typeof p.total !== 'number' ||
      !Number.isSafeInteger(p.total) ||
      p.total < 0 ||
      p.total > 1000 ||
      (total !== undefined && total !== p.total) ||
      !Array.isArray(doc.items) ||
      doc.items.length !== Math.min(limit, p.total - offset)
    )
      return fail('Invalid or incomplete Webflow pagination.')
    total ??= p.total
    for (const raw of doc.items) {
      const item = record(raw)
      const itemId = objectId(item.id)
      if (seen.has(itemId) || item.cmsLocaleId !== locale)
        return fail('Duplicate or foreign-locale Webflow item.')
      seen.add(itemId)
      if (item.isDraft !== false || item.isArchived !== false || !Object.hasOwn(receipts, itemId))
        continue
      const route = publicUrl(receipts[itemId], sourceOrigin)
      const data = record(item.fieldData)
      const itemSlug = slug(data.slug)
      if (
        route.search ||
        route.pathname.includes('%') ||
        route.pathname.replace(/\/$/, '').split('/').pop() !== itemSlug
      )
        return fail('Webflow public route does not match item slug.')
      entries.set(itemId, { id: itemId, data, route, publishedAt: timestamp(item.lastPublished) })
    }
    offset += doc.items.length
    if (offset === total && page !== pages.at(-1)) return fail('Unexpected trailing Webflow page.')
  }
  if (total !== offset) return fail('Incomplete Webflow collection capture.')
  return { id, role, entries, fields, mapping, count: offset }
}

/** Offline receipt envelope around documented Data v2 responses. No API transport. */
export function parseWebflowDataSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (root.format !== WEBFLOW_DATA_SNAPSHOT || root.apiVersion !== 'v2')
    return fail('Unsupported Webflow snapshot.')
  timestamp(root.capturedAt)
  if (root.authorizedContentExport !== true)
    return fail('Webflow authorized content export receipt required.')
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const site = record(root.site)
  const siteId = objectId(site.id)
  const title = plain(boundedText(site.displayName, 160, 'Webflow site title'))
  if (!title) return fail('Webflow site title is required.')
  const domains = site.customDomains
  if (
    !Array.isArray(domains) ||
    domains.length > 100 ||
    !(
      domains.some((d) => record(d).url === origin.hostname) ||
      origin.hostname === slug(site.shortName) + '.webflow.io'
    )
  )
    return fail('Webflow source origin is not in the site receipt.')
  const locale = record(record(site.locales).primary)
  const localeId = objectId(locale.cmsLocaleId)
  const language = boundedText(locale.tag, 35, 'Webflow locale')
  if (root.cmsLocaleId !== localeId)
    return fail('Only the reviewed primary Webflow locale is supported.')
  const list = record(root.collectionInventory)
  if (list.requestUrl !== 'https://api.webflow.com/v2/sites/' + siteId + '/collections')
    return fail('Webflow inventory is bound to another site.')
  const rows = record(list.response).collections
  if (!Array.isArray(rows) || rows.length > 100)
    return fail('Invalid Webflow collection inventory.')
  const supplied = record(root.captures)
  const mapped = new Map<string, Collection>(),
    seen = new Set<string>()
  const warnings = [
    'Local Webflow Data v2 snapshot only; operator-supplied authorization and anonymous route/media receipts are not independently verified. Secondary locales, layouts, forms, custom scripts, commerce, members and nonmapped fields are not imported.',
  ]
  for (const raw of rows) {
    const c = record(raw)
    const id = objectId(c.id)
    if (seen.has(id)) return fail('Duplicate Webflow collection inventory.')
    seen.add(id)
    if (!Object.hasOwn(supplied, id)) continue
    mapped.set(id, capture(supplied[id], c, localeId, origin.origin))
  }
  if (
    Object.keys(supplied).length !== mapped.size ||
    mapped.size > 20 ||
    [...mapped.values()].reduce((n, c) => n + c.count, 0) > 1000
  )
    return fail('Unknown collection or Webflow capture limit exceeded.')
  warnings.push(
    `${seen.size - mapped.size} collections not mapped; excluded without importing their rows.`,
  )
  warnings.push(
    `${[...mapped.values()].reduce((n, c) => n + c.count - c.entries.size, 0)} draft, archived or protection-unknown records excluded.`,
  )
  const inventory = record(root.mediaInventory)
  if (Object.keys(inventory).length > 250) return fail('Webflow media inventory limit exceeded.')
  const tags = new Map<string, NormalizedTaxonomy>(),
    media = new Map<string, NormalizedMedia>()
  const filenames = new Set<string>(),
    slugs = new Set<string>(),
    routes = new Set<string>()
  const items: NormalizedItem[] = []
  for (const c of mapped.values()) {
    if (c.role === 'tag') continue
    for (const item of c.entries.values()) {
      const data = item.data
      const name = slug(data.slug)
      const title = plain(boundedText(data.name, 250, 'Webflow item title'))
      if (!title || slugs.has(name) || routes.has(item.route.href))
        return fail('Duplicate Webflow public route or missing title.')
      slugs.add(name)
      routes.add(item.route.href)
      const body = boundedText(data[String(c.mapping.body)], 256000, 'Webflow rich text')
      const parsed = parseContentAndArtifacts(body, 'Webflow item ' + item.id)
      const assignedTags: string[] = []
      if (c.mapping.tags !== undefined) {
        const key = String(c.mapping.tags)
        const f = c.fields.get(key)!
        const target = mapped.get(objectId(f.validations.collectionId))
        if (target?.role !== 'tag')
          return fail('Webflow reference collection is not a mapped tag collection.')
        const refs = data[key] == null ? [] : f.type === 'Reference' ? [data[key]] : data[key]
        if (!Array.isArray(refs) || refs.length > 100) return fail('Invalid Webflow references.')
        for (const ref of new Set(refs.map(objectId))) {
          const term = target.entries.get(ref)
          if (!term) return fail('Webflow reference is missing or not explicitly public.')
          const tagId = target.id + '-' + term.id
          if (!tags.has(tagId)) {
            const label = plain(boundedText(term.data.name, 200, 'Webflow tag label'))
            if (!label) return fail('Missing Webflow tag label.')
            tags.set(tagId, { id: tagId, slug: 'tag-' + tagId, name: label, taxonomy: 'tag' })
          }
          assignedTags.push(tags.get(tagId)!.slug)
        }
      }
      let featuredMediaId: string | undefined
      if (c.mapping.image !== undefined && data[String(c.mapping.image)] != null) {
        const image = record(data[String(c.mapping.image)])
        const imageId = objectId(image.fileId)
        const receipt = record(inventory[imageId])
        const url = publicUrl(image.url)
        if (
          receipt.anonymousRead !== true ||
          receipt.sourceUrl !== url.href ||
          url.search ||
          receipt.rightsConfirmed !== true
        )
          return fail('Webflow image requires public URL and rights receipt.')
        const filename = url.pathname.split('/').pop() ?? ''
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(filename))
          return fail('Unsupported Webflow media filename.')
        const altText = plain(boundedText(image.alt ?? '', 500, 'Webflow image alt'))
        if (media.has(imageId)) {
          if (media.get(imageId)?.sourceUrl !== url.href || media.get(imageId)?.altText !== altText)
            return fail('Conflicting Webflow image receipt.')
        } else {
          if (filenames.has(filename)) return fail('Ambiguous Webflow media filename.')
          filenames.add(filename)
          media.set(imageId, {
            id: imageId,
            sourceUrl: url.href,
            fileName: filename,
            title: filename,
            altText,
          })
        }
        featuredMediaId = imageId
      }
      items.push({
        id: c.id + '-' + item.id,
        postType: c.role,
        title,
        slug: name,
        originalUrl: item.route.href,
        publishedAt: item.publishedAt,
        status: 'publish',
        authorLogin: '',
        excerpt:
          c.mapping.summary === undefined
            ? ''
            : plain(boundedText(data[String(c.mapping.summary)] ?? '', 4000, 'Webflow summary')),
        rawContent: body,
        parsedBlocks: parsed.parsedBlocks,
        categories: [],
        tags: assignedTags,
        featuredMediaId,
        seo: {},
        unsupported: parsed.unsupported,
      })
    }
  }
  if (!items.length) return fail('No explicitly public Webflow content.')
  return {
    site: {
      title,
      link: origin.origin,
      baseSiteUrl: origin.origin,
      baseBlogUrl: origin.origin,
      description: '',
      language,
    },
    authors: [],
    categories: [],
    tags: [...tags.values()],
    menus: [],
    media: [...media.values()],
    items,
    sourceWarnings: warnings,
    sourceFormat: 'webflow-data-snapshot',
  }
}
