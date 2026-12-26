import { parser } from 'sax'
import { parseContentAndArtifacts } from './parser'
import { boundedText, fail, plain, publicUrl, record, slug } from './snapshot-fields'
import type { NormalizedItem, NormalizedMedia, NormalizedTaxonomy, NormalizedWxr } from './types'

export const SQUARESPACE_WXR_SNAPSHOT = 'renegade-squarespace-wxr-snapshot-v1'

type Element = {
  local: string
  uri: string
  text: string
  children: Element[]
  attributes: Record<string, string>
}
const WP = /^http:\/\/wordpress\.org\/export\/1\.[012]\/$/
const CONTENT = 'http://purl.org/rss/1.0/modules/content/'
const EXCERPT = /^http:\/\/wordpress\.org\/export\/1\.[012]\/excerpt\/$/
const is = (element: Element, name: string, ns: string | RegExp = '') =>
  element.local === name && (typeof ns === 'string' ? element.uri === ns : ns.test(element.uri))
function children(element: Element, name: string, ns: string | RegExp = '') {
  return element.children.filter((child) => is(child, name, ns))
}
function scalar(element: Element, name: string, ns: string | RegExp = '', required = true): string {
  const matches = children(element, name, ns)
  if (matches.length > 1 || (required && matches.length !== 1) || matches[0]?.children.length)
    return fail('Missing or ambiguous Squarespace WXR field: ' + name + '.')
  return matches[0]?.text.trim() ?? ''
}
function protectedItem(element: Element): boolean {
  const fields = element.children.filter((child) => child.local === 'post_password')
  // Do not trim a password or accept a namespace-spoofed or nested protection field.
  return (
    fields.length > 1 ||
    fields.some(
      (field) => !WP.test(field.uri) || field.children.length > 0 || field.text.length > 0,
    )
  )
}
function sourceId(value: string): string {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) return fail('Invalid Squarespace WXR post ID.')
  return value
}
// Reuse the already locked sax dependency: strict namespace-aware tokenization,
// not the generic WXR reader's regex fallbacks. DTDs and custom entities are rejected.
function parseXml(xml: string): Element {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    return fail('Squarespace WXR DTDs and entities are forbidden.')
  const reader = parser(true, { xmlns: true, strictEntities: true })
  const stack: Element[] = []
  let root: Element | undefined
  let nodes = 0
  reader.onerror = () => fail('Malformed Squarespace WXR XML.')
  reader.ondoctype = () => fail('Squarespace WXR DTDs are forbidden.')
  reader.onopentag = (tag) => {
    if (++nodes > 50_000 || stack.length >= 32) return fail('Squarespace WXR XML limits exceeded.')
    const attributes: Record<string, string> = Object.create(null)
    for (const attr of Object.values(tag.attributes))
      if (!attr.uri) attributes[attr.local] = attr.value
    const next: Element = { local: tag.local, uri: tag.uri, text: '', children: [], attributes }
    const parent = stack.at(-1)
    if (parent) parent.children.push(next)
    else if (root) return fail('Multiple Squarespace WXR roots.')
    else root = next
    stack.push(next)
  }
  reader.onclosetag = () => {
    stack.pop()
  }
  reader.ontext = reader.oncdata = (value) => {
    const top = stack.at(-1)
    if (top) top.text += value
    else if (value.trim()) return fail('Unexpected Squarespace WXR text.')
  }
  reader.write(xml).close()
  if (!root || stack.length || !is(root, 'rss') || root.attributes.version !== '2.0')
    return fail('Expected complete Squarespace RSS 2.0 WXR.')
  return root
}
function publicationDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))
    return fail('Explicit GMT publication date required.')
  const date = new Date(value.replace(' ', 'T') + 'Z')
  if (
    !Number.isFinite(date.valueOf()) ||
    date.toISOString().slice(0, 19).replace('T', ' ') !== value
  )
    return fail('Invalid Squarespace WXR date.')
  return date.toISOString()
}

export function parseSquarespaceWxrSnapshot(source: string): NormalizedWxr {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return fail('Snapshot exceeds 1 MiB.')
  const snapshot = record(JSON.parse(source))
  if (snapshot.format !== SQUARESPACE_WXR_SNAPSHOT || snapshot.authorizedContentExport !== true)
    return fail('Unsupported or unauthorized Squarespace snapshot.')
  const origin = publicUrl(snapshot.sourceOrigin)
  if (origin.pathname !== '/' || origin.search) return fail('Specify the source HTTPS origin only.')
  const xml = parseXml(boundedText(snapshot.wxr, 1024 * 1024, 'Squarespace XML'))
  const channels = children(xml, 'channel')
  if (channels.length !== 1) return fail('Expected exactly one Squarespace WXR channel.')
  const channel = channels[0]
  if (!/^1\.[012]$/.test(scalar(channel, 'wxr_version', WP)))
    return fail('Unsupported Squarespace WXR version.')
  for (const field of ['base_site_url', 'base_blog_url'])
    if (publicUrl(scalar(channel, field, WP)).origin !== origin.origin)
      return fail('Squarespace WXR source origin mismatch.')
  if (publicUrl(scalar(channel, 'link')).origin !== origin.origin)
    return fail('Squarespace WXR channel origin mismatch.')
  const title = plain(boundedText(scalar(channel, 'title'), 160, 'channel title'))
  if (!title) return fail('Squarespace title required.')
  const routes = record(snapshot.anonymousItems),
    mediaReceipts = record(snapshot.media)
  const all = children(channel, 'item')
  if (
    all.length > 1000 ||
    Object.keys(routes).length > 1000 ||
    Object.keys(mediaReceipts).length > 250
  )
    return fail('Squarespace snapshot item limit exceeded.')
  const byId = new Map<string, Element>()
  for (const item of all) {
    const id = sourceId(scalar(item, 'post_id', WP))
    if (byId.has(id)) return fail('Duplicate Squarespace WXR post ID.')
    byId.set(id, item)
  }
  const media = new Map<string, NormalizedMedia>()
  const tags = new Map<string, NormalizedTaxonomy>()
  const categories = new Map<string, NormalizedTaxonomy>()
  const usedNames = new Set<string>(),
    usedRoutes = new Set<string>(),
    filenames = new Set<string>()
  const items: NormalizedItem[] = []
  function reviewedMedia(id: string): NormalizedMedia {
    const known = media.get(id)
    if (known) return known
    const source = byId.get(id)
    const receipt = record(mediaReceipts[id])
    if (
      !source ||
      scalar(source, 'post_type', WP) !== 'attachment' ||
      !['inherit', 'publish'].includes(scalar(source, 'status', WP)) ||
      protectedItem(source) ||
      receipt.anonymousRead !== true ||
      receipt.rightsConfirmed !== true
    )
      return fail('Squarespace image requires a reviewed public attachment and rights receipt.')
    const url = publicUrl(scalar(source, 'attachment_url', WP))
    if (receipt.sourceUrl !== url.href || url.search)
      return fail('Squarespace image URL receipt mismatch.')
    const fileName = url.pathname.split('/').pop() ?? ''
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}\.(?:png|jpe?g|webp|gif)$/i.test(fileName) ||
      filenames.has(fileName)
    )
      return fail('Unsupported or ambiguous Squarespace image filename.')
    filenames.add(fileName)
    const entry = {
      id,
      sourceUrl: url.href,
      fileName,
      title: fileName,
      altText: plain(boundedText(receipt.altText ?? '', 500, 'image alt')),
    }
    media.set(id, entry)
    return entry
  }
  for (const [id, item] of byId) {
    const type = scalar(item, 'post_type', WP)
    if (type !== 'post' && type !== 'page') continue
    if (
      scalar(item, 'status', WP) !== 'publish' ||
      protectedItem(item) ||
      !Object.hasOwn(routes, id)
    )
      continue
    const receipt = record(routes[id])
    if (
      receipt.anonymousRead !== true ||
      receipt.passwordProtected !== false ||
      !Array.isArray(receipt.publicFields) ||
      !['title', 'content', 'excerpt', 'date', 'terms', 'media'].every((field) =>
        (receipt.publicFields as unknown[]).includes(field),
      )
    )
      continue
    const name = slug(scalar(item, 'post_name', WP))
    const route = publicUrl(scalar(item, 'link'), origin.origin)
    if (
      route.search ||
      route.pathname.includes('%') ||
      route.href !== receipt.route ||
      route.pathname.replace(/\/$/, '').split('/').pop() !== name ||
      usedNames.has(name) ||
      usedRoutes.has(route.href)
    )
      return fail('Squarespace public route is ambiguous or does not match receipt.')
    usedNames.add(name)
    usedRoutes.add(route.href)
    const contentTitle = plain(boundedText(scalar(item, 'title'), 250, 'item title'))
    if (!contentTitle) return fail('Squarespace item title required.')
    const body = boundedText(scalar(item, 'encoded', CONTENT), 256000, 'item content')
    const terms = { category: [] as string[], tag: [] as string[] }
    for (const term of children(item, 'category')) {
      const domain = term.attributes.domain
      if (domain !== 'category' && domain !== 'post_tag') continue
      const taxonomy = domain === 'category' ? 'category' : 'tag'
      const key = slug(term.attributes.nicename)
      if (term.children.length || !term.text.trim()) return fail('Invalid Squarespace term.')
      const label = plain(boundedText(term.text, 200, 'term label'))
      const map = taxonomy === 'category' ? categories : tags
      if (map.has(key) && map.get(key)?.name !== label) return fail('Conflicting Squarespace term.')
      map.set(key, { id: taxonomy + ':' + key, name: label, slug: key, taxonomy })
      if (!terms[taxonomy].includes(key)) terms[taxonomy].push(key)
    }
    const thumbs = children(item, 'postmeta', WP).filter(
      (meta) => scalar(meta, 'meta_key', WP) === '_thumbnail_id',
    )
    if (thumbs.length > 1) return fail('Ambiguous Squarespace featured image.')
    const featuredMediaId = thumbs.length
      ? sourceId(scalar(thumbs[0], 'meta_value', WP))
      : undefined
    if (featuredMediaId) reviewedMedia(featuredMediaId)
    if (!Array.isArray(receipt.mediaIds) || receipt.mediaIds.length > 100)
      return fail('Missing reviewed Squarespace media list.')
    for (const raw of receipt.mediaIds) {
      const ref = sourceId(boundedText(raw, 16, 'media ID'))
      const image = reviewedMedia(ref)
      if (ref !== featuredMediaId && !body.includes(image.sourceUrl))
        return fail('Squarespace media must be linked to the reviewed post.')
    }
    const parsed = parseContentAndArtifacts(body, 'Squarespace item ' + id)
    items.push({
      id,
      postType: type,
      title: contentTitle,
      slug: name,
      originalUrl: route.href,
      publishedAt: publicationDate(scalar(item, 'post_date_gmt', WP)),
      status: 'publish',
      authorLogin: '',
      excerpt: plain(boundedText(scalar(item, 'encoded', EXCERPT, false), 4000, 'excerpt')),
      rawContent: body,
      parsedBlocks: parsed.parsedBlocks,
      categories: terms.category,
      tags: terms.tag,
      featuredMediaId,
      seo: {},
      unsupported: parsed.unsupported,
    })
  }
  if (!items.length) return fail('No explicitly public Squarespace posts or pages.')
  return {
    site: {
      title,
      link: origin.origin,
      description: '',
      language: 'en',
      baseSiteUrl: origin.origin,
      baseBlogUrl: origin.origin,
    },
    authors: [],
    categories: [...categories.values()],
    tags: [...tags.values()],
    menus: [],
    media: [...media.values()],
    items,
    sourceFormat: 'squarespace-wxr-snapshot',
    sourceWarnings: [
      'Local reviewed Squarespace WXR snapshot only; live export, authorization and anonymous field/media receipts are NOT VERIFIED. Only public posts/pages, referenced terms and reviewed local images are selected; author accounts, comments, layouts, styles, commerce, members and unreviewed media are excluded.',
      `${all.length - items.length} non-content, draft or protection-unknown records excluded from the content import.`,
    ],
  }
}
