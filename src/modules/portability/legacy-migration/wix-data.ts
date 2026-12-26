import { createHash } from 'node:crypto'
import { parseContentAndArtifacts } from './parser'
import { boundedText, fail, plain, publicUrl, record, slug, type Row } from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const WIX_DATA_SNAPSHOT = 'renegade-wix-data-v2-snapshot-v1'
const endpoint = 'https://www.wixapis.com/wix-data/v2/items/'
const key = (value: unknown, name: string) => {
  const v = boundedText(value, 128, name)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(v)) return fail('Invalid Wix identifier.')
  return v
}
function timestamp(value: unknown): string {
  const s = boundedText(
    typeof value === 'string' ? value : record(value).$date,
    40,
    'Wix timestamp',
  )
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) ||
    !Number.isFinite(Date.parse(s))
  )
    return fail('Invalid Wix timestamp.')
  return new Date(s).toISOString()
}
function only(value: Row, names: string[]) {
  if (Object.keys(value).some((k) => !names.includes(k)))
    return fail('Unexpected Wix capture request parameter.')
}
type Entry = { id: string; data: Row; route: URL; created: string }
type Collection = {
  id: string
  role: 'post' | 'page' | 'tag'
  mapping: Row
  fields: Map<string, Row>
  entries: Map<string, Entry>
  references: Row
  count: number
}
function packet(value: unknown, siteId: string, url: string) {
  const r = record(value)
  // Site binding is an operator-supplied capture receipt, not a verified provider authorization.
  if (r.siteId !== siteId || r.requestUrl !== url)
    return fail('Foreign Wix site or capture endpoint.')
  const request = record(r.request)
  if (
    request.returnTotalCount !== true ||
    record(request.publishPluginOptions).includeDraftItems !== false
  )
    return fail('Wix capture requires total count and published-only query.')
  only(record(request.publishPluginOptions), ['includeDraftItems'])
  return { request, response: record(r.response) }
}
function pageSize(
  paging: Row,
  meta: Row,
  count: number,
  offset: number,
  total: number | undefined,
) {
  only(paging, ['limit', 'offset'])
  const limit = paging.limit
  const expectedTotal = meta.total
  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    paging.offset !== offset ||
    meta.offset !== offset ||
    meta.count !== count ||
    meta.tooManyToCount === true ||
    meta.cursors != null ||
    typeof expectedTotal !== 'number' ||
    !Number.isSafeInteger(expectedTotal) ||
    expectedTotal < 0 ||
    expectedTotal > 1000 ||
    (total !== undefined && total !== expectedTotal) ||
    count !== Math.min(limit, expectedTotal - offset)
  )
    return fail('Incomplete or inconsistent Wix offset capture.')
  return expectedTotal
}
function capture(value: unknown, siteId: string, origin: string, id: string): Collection {
  const c = record(value)
  if (id.includes('__') || /^(?:products?|skus?|orders?|customers?|members?|stores?)$/i.test(id))
    return fail('Wix draft, app or commerce collection is not supported.')
  const schemaPacket = record(c.schema)
  if (
    schemaPacket.siteId !== siteId ||
    ![
      'https://www.wixapis.com/wix-data/v2/collections/' + id,
      'https://www.wixapis.com/data/v2/collections/' + id,
    ].includes(String(schemaPacket.requestUrl))
  )
    return fail('Wix schema receipt is bound to another site or collection.')
  const schema = record(record(schemaPacket.response).collection)
  if (
    schema.id !== id ||
    schema.collectionType !== 'NATIVE' ||
    schema.ownerAppId != null ||
    record(schema.permissions).read !== 'ANYONE' ||
    !Array.isArray(schema.plugins) ||
    schema.plugins.length > 100 ||
    schema.plugins.some((p) => ['CATALOG', 'SHARED'].includes(String(record(p).type))) ||
    !Array.isArray(schema.fields) ||
    schema.fields.length > 100
  )
    return fail(
      'Only reviewed publicly readable native Wix collections are supported; catalog, shared and draft-shadow collections are excluded.',
    )
  const hasPublish = schema.plugins.some((p) => record(p).type === 'PUBLISH')
  const mapping = record(c.mapping)
  const role = mapping.role
  if (
    mapping.reviewedPublicContent !== true ||
    (role !== 'post' && role !== 'page' && role !== 'tag')
  )
    return fail('Wix collection requires reviewed public content mapping.')
  const fields = new Map<string, Row>()
  for (const raw of schema.fields) {
    const f = record(raw)
    const k = boundedText(f.key, 128, 'Wix field key')
    if (fields.has(k)) return fail('Duplicate Wix field.')
    fields.set(k, f)
  }
  const selected = new Set<string>()
  const field = (v: unknown, types: string[]) => {
    const k = key(v, 'Wix mapped field')
    const f = fields.get(k)
    if (
      !f ||
      !types.includes(String(f.type)) ||
      f.encrypted === true ||
      f.systemField === true ||
      (f.condition != null &&
        (record(f.condition).permission !== 'ANYONE' || record(f.condition).groupName != null))
    )
      return fail('Wix mapped field is unavailable, restricted or has changed type.')
    selected.add(k)
  }
  field(mapping.title, ['TEXT'])
  field(mapping.slug, ['TEXT', 'SLUG'])
  if (role !== 'tag') {
    field(mapping.body, ['RICH_TEXT'])
    if (mapping.summary !== undefined) field(mapping.summary, ['TEXT'])
    if (mapping.image !== undefined) field(mapping.image, ['IMAGE'])
    if (mapping.tags !== undefined) field(mapping.tags, ['REFERENCE', 'MULTI_REFERENCE'])
  }
  // Multi-reference Wix fields are not necessarily in query results: require separate complete receipts.
  const multi =
    mapping.tags !== undefined && fields.get(String(mapping.tags))?.type === 'MULTI_REFERENCE'
  const projection = [...selected]
    .filter((x) => !multi || x !== mapping.tags)
    .concat('_id', '_createdDate', ...(hasPublish ? ['_publishStatus'] : []))
  const pages = c.pages
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 21)
    return fail('Incomplete Wix collection capture.')
  const anonymous = record(c.anonymousItems)
  const entries = new Map<string, Entry>(),
    seen = new Set<string>()
  let offset = 0,
    total: number | undefined
  for (const [index, value] of pages.entries()) {
    const { request, response } = packet(value, siteId, endpoint + 'query')
    only(request, [
      'dataCollectionId',
      'query',
      'returnTotalCount',
      'publishPluginOptions',
      'consistentRead',
    ])
    if (request.dataCollectionId !== id) return fail('Wix query collection does not match schema.')
    const query = record(request.query)
    only(query, ['paging', 'sort', 'fields'])
    const projected = query.fields
    if (
      JSON.stringify(query.sort) !== JSON.stringify([{ fieldName: '_id', order: 'ASC' }]) ||
      !Array.isArray(projected) ||
      projected.length !== projection.length ||
      new Set(projected).size !== projection.length ||
      !projection.every((k) => projected.includes(k))
    )
      return fail('Wix query must use stable order and only reviewed fields.')
    if (!Array.isArray(response.dataItems)) return fail('Invalid Wix collection response.')
    total = pageSize(
      record(query.paging),
      record(response.pagingMetadata),
      response.dataItems.length,
      offset,
      total,
    )
    for (const raw of response.dataItems) {
      const item = record(raw)
      const itemId = key(item.id, 'Wix item ID')
      const data = record(item.data)
      if (item.dataCollectionId !== id || data._id !== itemId || seen.has(itemId))
        return fail('Duplicate or foreign Wix item.')
      seen.add(itemId)
      if (
        (hasPublish && data._publishStatus !== 'PUBLISHED') ||
        (data._publishStatus != null && data._publishStatus !== 'PUBLISHED') ||
        !Object.hasOwn(anonymous, itemId)
      )
        continue
      const receipt = record(anonymous[itemId])
      const publicFields = receipt.publicFields
      if (
        receipt.anonymousRead !== true ||
        !Array.isArray(publicFields) ||
        ![...selected].every((k) => publicFields.includes(k))
      )
        continue
      const route = publicUrl(receipt.route, origin)
      const name = slug(data[String(mapping.slug)])
      if (
        route.search ||
        route.pathname.includes('%') ||
        route.pathname.replace(/\/$/, '').split('/').pop() !== name
      )
        return fail('Wix anonymous route does not match mapped slug.')
      // Keep only mapped fields; owner, email and unknown fields never enter normalized data.
      const reviewed = Object.fromEntries(
        [...selected].filter((k) => Object.hasOwn(data, k)).map((k) => [k, data[k]]),
      )
      entries.set(itemId, {
        id: itemId,
        data: reviewed,
        route,
        created: timestamp(data._createdDate),
      })
    }
    offset += response.dataItems.length
    if (offset === total && index !== pages.length - 1) return fail('Unexpected trailing Wix page.')
  }
  if (offset !== total) return fail('Incomplete Wix collection capture.')
  return {
    id,
    role,
    mapping,
    fields,
    entries,
    references: record(c.references ?? {}),
    count: offset,
  }
}
function referenceIds(
  c: Collection,
  item: Entry,
  fieldName: string,
  target: Collection,
  siteId: string,
): string[] {
  const field = c.fields.get(fieldName)!
  const meta = record(field.typeMetadata)
  const multi = field.type === 'MULTI_REFERENCE'
  const declared = record(multi ? meta.multiReference : meta.reference)
  if (declared.referencedCollectionId !== target.id)
    return fail('Invalid Wix reference collection.')
  if (!multi)
    return item.data[fieldName] == null ? [] : [key(item.data[fieldName], 'Wix reference')]
  const pages = c.references[item.id]
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 21)
    return fail('Missing Wix multi-reference capture.')
  const seen = new Set<string>()
  let offset = 0,
    total: number | undefined
  for (const [index, value] of pages.entries()) {
    const { request, response } = packet(value, siteId, endpoint + 'query-referenced')
    only(request, [
      'dataCollectionId',
      'referringItemId',
      'referringItemFieldName',
      'returnTotalCount',
      'publishPluginOptions',
      'paging',
      'fields',
      'order',
      'consistentRead',
    ])
    if (
      request.dataCollectionId !== c.id ||
      request.referringItemId !== item.id ||
      request.referringItemFieldName !== fieldName ||
      JSON.stringify(request.fields) !== JSON.stringify(['_id']) ||
      request.order !== 'ASC' ||
      !Array.isArray(response.results)
    )
      return fail('Wix references must be captured for the exact reviewed item and field.')
    total = pageSize(
      record(request.paging),
      record(response.pagingMetadata),
      response.results.length,
      offset,
      total,
    )
    if (total > 100) return fail('Wix reference limit exceeded.')
    for (const raw of response.results) {
      const result = record(raw)
      if (result.referringItemId !== item.id || result.unresolvedReference != null)
        return fail('Unresolved or foreign Wix reference.')
      const ref = record(result.dataItem)
      const id = key(ref.id, 'Wix reference ID')
      if (ref.dataCollectionId !== target.id || record(ref.data)._id !== id || seen.has(id))
        return fail('Duplicate or foreign Wix reference.')
      seen.add(id)
    }
    offset += response.results.length
    if (offset === total && index !== pages.length - 1)
      return fail('Unexpected trailing Wix reference page.')
  }
  if (offset !== total) return fail('Incomplete Wix reference capture.')
  return [...seen]
}

export function parseWixDataSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (
    root.format !== WIX_DATA_SNAPSHOT ||
    root.apiVersion !== 'v2' ||
    root.authorizedContentExport !== true
  )
    return fail('Unsupported or unauthorized Wix snapshot.')
  timestamp(root.capturedAt)
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const site = record(root.site)
  const siteId = key(site.id, 'Wix site ID')
  if (site.origin !== origin.origin) return fail('Wix source origin does not match site receipt.')
  const title = plain(boundedText(site.title, 160, 'Wix site title'))
  if (!title) return fail('Wix site title is required.')
  const language = boundedText(site.language, 35, 'Wix source locale')
  const captures = record(root.captures)
  const ids = Object.keys(captures)
  if (!ids.length || ids.length > 20) return fail('Wix captured collection limit exceeded.')
  const mapped = new Map(
    ids.map((id) => [
      key(id, 'Wix collection ID'),
      capture(captures[id], siteId, origin.origin, id),
    ]),
  )
  if ([...mapped.values()].reduce((n, c) => n + c.count, 0) > 1000)
    return fail('Wix item limit exceeded.')
  const omitted = root.omittedCollections
  if (
    typeof omitted !== 'number' ||
    !Number.isSafeInteger(omitted) ||
    omitted < 0 ||
    omitted > 1000
  )
    return fail('Wix omitted collection count required.')
  const inventory = record(root.mediaInventory)
  if (Object.keys(inventory).length > 250) return fail('Wix media inventory limit exceeded.')
  const warnings = [
    'Local Wix CMS snapshot only; operator-supplied site authorization, public item/field/media receipts are not independently verified. Only source locale, mapped native content, tag references and reviewed local images; layouts, rich content documents, translations, commerce, customer data, app collections, shared or draft-shadow collections, forms and scripts are not migrated.',
    `${omitted} collections omitted and ${[...mapped.values()].reduce((n, c) => n + c.count - c.entries.size, 0)} draft or protection-unknown records excluded.`,
  ]
  const tags = new Map<string, NormalizedTaxonomy>(),
    media = new Map<string, NormalizedMedia>()
  const filenames = new Set<string>(),
    slugs = new Set<string>(),
    routes = new Set<string>()
  const items: NormalizedItem[] = []
  for (const c of mapped.values()) {
    if (c.role === 'tag') continue
    for (const item of c.entries.values()) {
      const name = slug(item.data[String(c.mapping.slug)])
      const title = plain(boundedText(item.data[String(c.mapping.title)], 250, 'Wix item title'))
      if (!title || slugs.has(name) || routes.has(item.route.href))
        return fail('Duplicate Wix public route or missing title.')
      slugs.add(name)
      routes.add(item.route.href)
      const body = boundedText(item.data[String(c.mapping.body)], 256000, 'Wix rich text')
      const parsed = parseContentAndArtifacts(body, 'Wix item ' + item.id)
      const assignedTags: string[] = []
      if (c.mapping.tags !== undefined) {
        const fieldName = String(c.mapping.tags),
          field = c.fields.get(fieldName)!
        const meta = record(field.typeMetadata)
        const targetId = key(
          record(field.type === 'MULTI_REFERENCE' ? meta.multiReference : meta.reference)
            .referencedCollectionId,
          'Wix reference target',
        )
        const target = mapped.get(targetId)
        if (target?.role !== 'tag')
          return fail('Wix reference target is not a public mapped tag collection.')
        for (const id of referenceIds(c, item, fieldName, target, siteId)) {
          const term = target.entries.get(id)
          if (!term) return fail('Wix reference is not explicitly public.')
          const tagId = target.id + ':' + id
          if (!tags.has(tagId)) {
            const label = plain(
              boundedText(term.data[String(target.mapping.title)], 200, 'Wix tag label'),
            )
            if (!label) return fail('Missing Wix tag label.')
            tags.set(tagId, {
              id: tagId,
              slug: 'tag-' + createHash('sha256').update(tagId).digest('hex'),
              name: label,
              taxonomy: 'tag',
            })
          }
          assignedTags.push(tags.get(tagId)!.slug)
        }
      }
      let featuredMediaId: string | undefined
      const imageValue =
        c.mapping.image === undefined ? undefined : item.data[String(c.mapping.image)]
      if (imageValue != null && imageValue !== '') {
        const sourceValue = boundedText(imageValue, 2048, 'Wix image field')
        const receiptKey = createHash('sha256').update(sourceValue).digest('hex')
        const receipt = record(inventory[receiptKey])
        const url = publicUrl(receipt.sourceUrl)
        if (
          receipt.sourceValue !== sourceValue ||
          receipt.anonymousRead !== true ||
          receipt.rightsConfirmed !== true ||
          url.search ||
          (sourceValue.startsWith('https://')
            ? sourceValue !== url.href
            : !/^wix:image:\/\/v1\/[A-Za-z0-9_.~-]+\//.test(sourceValue))
        )
          return fail('Wix image requires reviewed public HTTPS URL and rights receipt.')
        const filename = url.pathname.split('/').pop() ?? ''
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(filename))
          return fail('Unsupported Wix media filename.')
        const altText = plain(boundedText(receipt.alt ?? '', 500, 'Wix image alt'))
        if (!media.has(receiptKey)) {
          if (filenames.has(filename)) return fail('Ambiguous Wix media filename.')
          filenames.add(filename)
          media.set(receiptKey, {
            id: receiptKey,
            sourceUrl: url.href,
            fileName: filename,
            title: filename,
            altText,
          })
        }
        featuredMediaId = receiptKey
      }
      items.push({
        id: c.id + ':' + item.id,
        postType: c.role,
        title,
        slug: name,
        originalUrl: item.route.href,
        publishedAt: item.created,
        status: 'publish',
        authorLogin: '',
        excerpt:
          c.mapping.summary === undefined
            ? ''
            : plain(boundedText(item.data[String(c.mapping.summary)] ?? '', 4000, 'Wix summary')),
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
  if (!items.length) return fail('No explicitly public Wix content.')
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
    sourceFormat: 'wix-data-snapshot',
  }
}
