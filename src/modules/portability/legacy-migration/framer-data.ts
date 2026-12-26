import { createHash } from 'node:crypto'
import { parseContentAndArtifacts } from './parser'
import { boundedText, fail, plain, publicUrl, record, slug, type Row } from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const FRAMER_DATA_SNAPSHOT = 'renegade-framer-cms-snapshot-v1'

function key(value: unknown, name: string): string {
  const v = boundedText(value, 128, name)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(v)) return fail('Invalid Framer identifier.')
  return v
}
function timestamp(value: unknown): string {
  const s = boundedText(value, 40, 'Framer timestamp')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) ||
    !Number.isFinite(Date.parse(s))
  )
    return fail('Invalid Framer timestamp.')
  return new Date(s).toISOString()
}
type Entry = { id: string; slug: string; values: Row; route: URL; publishedAt: string }
type Collection = {
  id: string
  role: 'post' | 'page' | 'tag'
  mapping: Row
  fields: Map<string, Row>
  entries: Map<string, Entry>
  count: number
}
function capturePacket(
  value: unknown,
  projectId: string,
  method: string,
  collectionId?: string,
): unknown {
  const packet = record(value)
  if (
    packet.projectId !== projectId ||
    packet.method !== method ||
    packet.collectionId !== collectionId
  )
    return fail('Foreign Framer project, collection or capture method.')
  return packet.response
}
function capture(raw: unknown, projectId: string, origin: string, id: string): Collection {
  const c = record(raw)
  const mapping = record(c.mapping)
  const role = mapping.role
  if (
    mapping.reviewedPublicContent !== true ||
    (role !== 'post' && role !== 'page' && role !== 'tag')
  )
    return fail('Framer collection requires reviewed public content mapping.')
  const schema = capturePacket(c.fields, projectId, 'Collection.getFields', id)
  if (!Array.isArray(schema) || schema.length > 100) return fail('Invalid Framer field schema.')
  const fields = new Map<string, Row>()
  for (const rawField of schema) {
    const field = record(rawField)
    const fieldId = key(field.id, 'Framer field ID')
    if (fields.has(fieldId)) return fail('Duplicate Framer field ID.')
    fields.set(fieldId, field)
  }
  const selected = new Set<string>()
  const field = (value: unknown, types: string[]) => {
    const fieldId = key(value, 'Framer mapped field')
    const f = fields.get(fieldId)
    if (!f || !types.includes(String(f.type)) || selected.has(fieldId))
      return fail('Framer mapped field is unavailable, duplicated or has changed type.')
    selected.add(fieldId)
  }
  field(mapping.title, ['string'])
  if (role !== 'tag') {
    field(mapping.body, ['formattedText'])
    if (mapping.summary !== undefined) field(mapping.summary, ['string'])
    if (mapping.date !== undefined) field(mapping.date, ['date'])
    if (mapping.image !== undefined) field(mapping.image, ['image'])
    if (mapping.tags !== undefined)
      field(mapping.tags, ['collectionReference', 'multiCollectionReference'])
  }
  const rawItems = capturePacket(c.items, projectId, 'Collection.getItems', id)
  if (!Array.isArray(rawItems) || rawItems.length > 1000 || c.capturedItemCount !== rawItems.length)
    return fail('Incomplete Framer item capture.')
  const receipts = record(c.anonymousItems)
  const entries = new Map<string, Entry>(),
    seen = new Set<string>(),
    itemSlugs = new Set<string>()
  for (const rawItem of rawItems) {
    const item = record(rawItem)
    const itemId = key(item.id, 'Framer item ID')
    if (seen.has(itemId)) return fail('Duplicate Framer item ID.')
    seen.add(itemId)
    if (item.draft !== false || !Object.hasOwn(receipts, itemId)) continue
    const receipt = record(receipts[itemId])
    if (
      receipt.anonymousRead !== true ||
      !Array.isArray(receipt.publicFields) ||
      ![...selected].every((k) => (receipt.publicFields as unknown[]).includes(k))
    )
      continue
    const name = slug(item.slug)
    const route = publicUrl(receipt.route, origin)
    if (
      route.search ||
      route.pathname.includes('%') ||
      route.pathname.replace(/\/$/, '').split('/').pop() !== name ||
      itemSlugs.has(name)
    )
      return fail('Framer anonymous route does not match unique item slug.')
    itemSlugs.add(name)
    const data = record(item.fieldData),
      values: Row = {}
    for (const fieldId of selected) {
      if (!Object.hasOwn(data, fieldId)) continue
      const value = record(data[fieldId])
      if (value.type !== fields.get(fieldId)?.type)
        return fail('Framer typed field value does not match schema.')
      // Copy only the explicitly reviewed default-locale value, never locale maps or other fields.
      values[fieldId] = value.value
    }
    entries.set(name, {
      id: itemId,
      slug: name,
      values,
      route,
      publishedAt:
        role === 'tag'
          ? ''
          : timestamp(mapping.date === undefined ? item.createdAt : values[String(mapping.date)]),
    })
  }
  return { id, role, mapping, fields, entries, count: rawItems.length }
}

export function parseFramerDataSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('REST snapshot exceeds 1 MiB.')
  const root = record(JSON.parse(source))
  if (
    root.format !== FRAMER_DATA_SNAPSHOT ||
    root.sdkVersion !== '5.2.1' ||
    root.authorizedContentExport !== true
  )
    return fail('Unsupported or unauthorized Framer snapshot.')
  timestamp(root.capturedAt)
  const origin = publicUrl(root.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const project = record(root.project)
  const projectId = key(project.id, 'Framer project ID')
  if (project.origin !== origin.origin) return fail('Framer project origin does not match receipt.')
  const info = record(capturePacket(root.projectInfo, projectId, 'getProjectInfo'))
  if (info.id !== projectId) return fail('Framer project info does not match project receipt.')
  const title = plain(boundedText(info.name, 160, 'Framer project title'))
  if (!title) return fail('Framer project title required.')
  const language = boundedText(project.language, 35, 'Framer source locale')
  const inventory = capturePacket(root.collections, projectId, 'getCollections')
  if (!Array.isArray(inventory) || inventory.length > 1000)
    return fail('Invalid Framer collection inventory.')
  const available = new Map<string, Row>()
  for (const raw of inventory) {
    const c = record(raw),
      id = key(c.id, 'Framer collection ID')
    if (available.has(id)) return fail('Duplicate Framer collection ID.')
    available.set(id, c)
  }
  const captures = record(root.captures)
  const ids = Object.keys(captures)
  if (!ids.length || ids.length > 20) return fail('Framer captured collection limit exceeded.')
  const mapped = new Map<string, Collection>()
  for (const id of ids) {
    if (
      available.get(id)?.managedBy !== 'user' ||
      /^(?:products?|orders?|customers?|members?)$/i.test(String(available.get(id)?.name))
    )
      return fail('Only reviewed user-managed Framer content collections are supported.')
    mapped.set(id, capture(captures[id], projectId, origin.origin, id))
  }
  if ([...mapped.values()].reduce((n, c) => n + c.count, 0) > 1000)
    return fail('Framer item limit exceeded.')
  const mediaInventory = record(root.mediaInventory)
  if (Object.keys(mediaInventory).length > 250)
    return fail('Framer media inventory limit exceeded.')
  const warnings = [
    'Local Framer CMS snapshot only; operator-supplied project authorization and anonymous route/field/media receipts are not independently verified. Only primary locale, mapped user-managed content, reviewed tag references and local images; layouts, plugin-managed content, translations, commerce, forms, scripts and member records are excluded. When no explicit date field is mapped, creation timestamp is used as the migrated content date, not proof of original publication time.',
    `${available.size - mapped.size} collections omitted and ${[...mapped.values()].reduce((n, c) => n + c.count - c.entries.size, 0)} draft or protection-unknown records excluded.`,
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
      const name = item.slug
      const title = plain(
        boundedText(item.values[String(c.mapping.title)], 250, 'Framer item title'),
      )
      if (!title || slugs.has(name) || routes.has(item.route.href))
        return fail('Duplicate Framer public route or missing title.')
      slugs.add(name)
      routes.add(item.route.href)
      const body = boundedText(item.values[String(c.mapping.body)], 256000, 'Framer formatted text')
      const parsed = parseContentAndArtifacts(body, 'Framer item ' + item.id)
      const assignedTags: string[] = []
      if (c.mapping.tags !== undefined) {
        const fieldName = String(c.mapping.tags),
          field = c.fields.get(fieldName)!
        const target = mapped.get(key(field.collectionId, 'Framer reference collection'))
        if (target?.role !== 'tag')
          return fail('Framer reference target is not a public mapped tag collection.')
        const v = item.values[fieldName]
        const refs = v == null ? [] : field.type === 'multiCollectionReference' ? v : [v]
        if (!Array.isArray(refs) || refs.length > 100 || new Set(refs).size !== refs.length)
          return fail('Invalid Framer reference list.')
        for (const ref of refs) {
          const term = target.entries.get(slug(ref))
          if (!term) return fail('Framer reference is not explicitly public.')
          const tagId = target.id + ':' + term.id
          if (!tags.has(tagId)) {
            const label = plain(
              boundedText(term.values[String(target.mapping.title)], 200, 'Framer tag label'),
            )
            if (!label) return fail('Missing Framer tag label.')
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
        c.mapping.image === undefined ? undefined : item.values[String(c.mapping.image)]
      if (imageValue != null) {
        const asset = record(imageValue)
        const id = key(asset.id, 'Framer image asset ID')
        const url = publicUrl(asset.url)
        const receipt = record(mediaInventory[id])
        if (
          receipt.assetId !== id ||
          receipt.sourceUrl !== url.href ||
          receipt.anonymousRead !== true ||
          receipt.rightsConfirmed !== true ||
          url.search
        )
          return fail('Framer image requires reviewed public HTTPS URL and rights receipt.')
        const filename = url.pathname.split('/').pop() ?? ''
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(filename))
          return fail('Unsupported Framer media filename.')
        const alt = plain(boundedText(asset.altText ?? '', 500, 'Framer image alt'))
        if (media.has(id) && media.get(id)?.sourceUrl !== url.href)
          return fail('Conflicting Framer image asset.')
        if (!media.has(id)) {
          if (filenames.has(filename)) return fail('Ambiguous Framer media filename.')
          filenames.add(filename)
          media.set(id, {
            id,
            sourceUrl: url.href,
            fileName: filename,
            title: filename,
            altText: alt,
          })
        }
        featuredMediaId = id
      }
      items.push({
        id: c.id + ':' + item.id,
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
            : plain(
                boundedText(item.values[String(c.mapping.summary)] ?? '', 4000, 'Framer summary'),
              ),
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
  if (!items.length) return fail('No explicitly public Framer content.')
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
    sourceFormat: 'framer-cms-snapshot',
  }
}
