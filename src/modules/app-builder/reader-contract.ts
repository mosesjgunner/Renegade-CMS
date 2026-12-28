import { z } from 'zod'

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/)
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const origin = z.url({ protocol: /^https$/ }).refine((value) => {
  try {
    return new URL(value).origin === value
  } catch {
    return false
  }
})
const scope = { siteId: id, appId: id, origin, revision }
export type ReaderScope = z.infer<ReturnType<typeof z.object<typeof scope>>>
const reserved = new Set([
  'admin',
  'api',
  'builder',
  'login',
  'setup',
  'member-auth',
  'members',
  'media',
  'auth',
  'enroll',
])
/** A native link is a lookup intent only. Resolve its path through the
 * server's currently published index; it cannot become an arbitrary WebView. */
export function safeReaderPath(expectedOrigin: string, value: string): string | null {
  if (
    !origin.safeParse(expectedOrigin).success ||
    typeof value !== 'string' ||
    value.length > 512 ||
    /[?#%\\\s]/.test(value)
  )
    return null
  const path = value.startsWith(expectedOrigin + '/') ? value.slice(expectedOrigin.length) : value
  if (!path.startsWith('/') || path.startsWith('//')) return null
  const segments = path.slice(1).split('/')
  if (
    !segments.length ||
    segments.some((x) => !x || x === '.' || x === '..' || !/^[A-Za-z0-9._~-]+$/.test(x)) ||
    reserved.has(segments[0].toLowerCase())
  )
    return null
  return path
}
export const ReaderBlockSchema = z.strictObject({
  kind: z.enum(['heading', 'paragraph', 'quote', 'list-item', 'fallback']),
  text: z.string().min(1).max(4000),
})
export type ReaderBlock = z.infer<typeof ReaderBlockSchema>
export const ReaderArticleSchema = z
  .strictObject({
    ...scope,
    kind: z.literal('published-article'),
    visibility: z.literal('public'),
    resourceId: id,
    path: z.string().max(512),
    title: z.string().min(1).max(200),
    summary: z.string().max(2000),
    publishedRevision: id,
    blocks: z.array(ReaderBlockSchema).max(100),
    truncated: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (safeReaderPath(v.origin, v.path) !== v.path)
      ctx.addIssue({ code: 'custom', path: ['path'], message: 'Unsafe canonical path' })
    if (v.blocks.reduce((n, b) => n + b.text.length, 0) > 20000)
      ctx.addIssue({ code: 'custom', path: ['blocks'], message: 'Reader projection too large' })
  })
export type ReaderArticle = z.infer<typeof ReaderArticleSchema>

/** Protected responses are deliberately incompatible with the public offline cache. */
export const ReaderProtectedArticleSchema = z
  .strictObject({
    siteId: id,
    appId: id,
    origin,
    specRevision: revision,
    kind: z.literal('protected-article'),
    visibility: z.literal('entitlement-restricted'),
    offlineAllowed: z.literal(false),
    resourceId: id,
    path: z.string().max(512),
    title: z.string().min(1).max(200),
    summary: z.string().max(2000),
    publishedRevision: id,
    blocks: z.array(ReaderBlockSchema).max(100),
    truncated: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (safeReaderPath(v.origin, v.path) !== v.path)
      ctx.addIssue({ code: 'custom', path: ['path'], message: 'Unsafe canonical path' })
    if (v.blocks.reduce((n, b) => n + b.text.length, 0) > 20000)
      ctx.addIssue({ code: 'custom', path: ['blocks'], message: 'Reader projection too large' })
  })
export const ReaderPodcastSchema = z
  .strictObject({
    ...scope,
    kind: z.literal('public-podcast'),
    visibility: z.literal('public'),
    resourceId: id,
    title: z.string().min(1).max(200),
    path: z.string().max(512),
    audioPath: z.string().regex(/^\/media\/[0-9a-f-]{36}$/i),
    mimeType: z.enum(['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav']),
    sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .superRefine((v, ctx) => {
    if (safeReaderPath(v.origin, v.path) !== v.path)
      ctx.addIssue({ code: 'custom', path: ['path'], message: 'Unsafe canonical path' })
  })
type Node = { type?: unknown; text?: unknown; children?: unknown }
const node = (x: unknown): Node | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Node) : null
const fallback = 'Open this item on the website to view unsupported content.'
/** Never include opaque node data, HTML, URLs, source attributes, or embed
 * children. Text is a literal string intended for native text controls. */
export function projectSafeReaderBlocks(value: unknown): {
  blocks: ReaderBlock[]
  truncated: boolean
} {
  const root =
    node(value) && 'root' in (value as object) ? node((value as { root: unknown }).root) : null
  if (root?.type !== 'root' || !Array.isArray(root.children))
    return { blocks: [], truncated: false }
  let remaining = 20000,
    visits = 0,
    truncated = false
  const blocks: ReaderBlock[] = []
  const push = (kind: ReaderBlock['kind'], text: string) => {
    if (blocks.length >= 100 || remaining <= 0) {
      truncated = true
      return
    }
    const max = Math.min(4000, remaining)
    if (text.length > max) truncated = true
    const clipped = text.slice(0, max)
    if (clipped) {
      blocks.push({ kind, text: clipped })
      remaining -= clipped.length
    }
  }
  const inline = (value: unknown, depth: number): string => {
    if (++visits > 3000 || depth > 16) {
      truncated = true
      return ''
    }
    const n = node(value)
    if (!n) return ''
    if (n.type === 'text' && typeof n.text === 'string') return n.text.slice(0, 4001)
    if (n.type === 'linebreak') return '\n'
    if (n.type === 'link' || n.type === 'autolink')
      return Array.isArray(n.children)
        ? n.children
            .slice(0, 100)
            .map((x) => inline(x, depth + 1))
            .join('')
        : ''
    return ''
  }
  const block = (value: unknown, depth = 0) => {
    if (++visits > 3000 || depth > 16 || blocks.length >= 100) {
      truncated = true
      return
    }
    const n = node(value)
    if (!n) return
    if (n.type === 'list') {
      if (Array.isArray(n.children))
        for (const child of n.children.slice(0, 100)) block(child, depth + 1)
      return
    }
    const kind =
      n.type === 'heading'
        ? 'heading'
        : n.type === 'paragraph'
          ? 'paragraph'
          : n.type === 'quote'
            ? 'quote'
            : n.type === 'listitem'
              ? 'list-item'
              : null
    if (!kind) {
      push('fallback', fallback)
      return
    }
    const children = Array.isArray(n.children) ? n.children.slice(0, 100) : []
    push(
      kind,
      children
        .map((child) => inline(child, depth + 1))
        .join('')
        .trim(),
    )
  }
  for (const child of root.children.slice(0, 100)) block(child)
  if (root.children.length > 100) truncated = true
  return { blocks, truncated }
}

type Saved = {
  article: ReaderArticle
  etag: string
  savedAt: number
  checkedAt: number
  bytes: number
}
type Revalidation =
  | { status: 304; etag: string }
  | { status: 404 }
  | { status: 200; article: unknown; etag: string }
const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength
/** Reference cache state machine. Platform storage adapter must persist these
 * public-only receipts in its own bounded app-private store. No credentials
 * or private article shapes are accepted. */
export class ReaderCache {
  private items = new Map<string, Saved>()
  constructor(
    private readonly scope: ReaderScope,
    private readonly limit = 50,
    private readonly maxBytes = 2 * 1024 * 1024,
  ) {}
  private matching(article: ReaderArticle) {
    return (
      article.siteId === this.scope.siteId &&
      article.appId === this.scope.appId &&
      article.origin === this.scope.origin &&
      article.revision === this.scope.revision
    )
  }
  save(input: unknown, etag: string, optIn: boolean, now = Date.now()): boolean {
    if (
      !optIn ||
      !Number.isFinite(now) ||
      typeof etag !== 'string' ||
      etag.length === 0 ||
      etag.length > 128
    )
      return false
    const parsed = ReaderArticleSchema.safeParse(input)
    if (!parsed.success || !this.matching(parsed.data)) return false
    const article = parsed.data,
      bytes = size(article)
    if (bytes > this.maxBytes || this.limit < 1) return false
    this.items.delete(article.resourceId)
    this.items.set(article.resourceId, { article, etag, savedAt: now, checkedAt: now, bytes })
    while (
      this.items.size > this.limit ||
      [...this.items.values()].reduce((n, v) => n + v.bytes, 0) > this.maxBytes
    ) {
      const oldest = this.items.keys().next().value
      if (oldest === undefined) break
      this.items.delete(oldest)
    }
    return this.items.has(article.resourceId)
  }
  read(id: string, online: boolean) {
    const item = this.items.get(id)
    return item
      ? {
          article: item.article,
          etag: item.etag,
          savedAt: item.savedAt,
          checkedAt: item.checkedAt,
          stale: !online,
        }
      : null
  }
  reconcile(id: string, reply: Revalidation, now = Date.now()) {
    const item = this.items.get(id)
    if (!item) return false
    if (reply.status === 404) {
      this.items.delete(id)
      return false
    }
    if (reply.status === 304) {
      if (reply.etag !== item.etag) return false
      item.checkedAt = now
      return true
    }
    const parsed = ReaderArticleSchema.safeParse(reply.article)
    if (!parsed.success || parsed.data.resourceId !== id || !this.matching(parsed.data)) {
      this.items.delete(id)
      return false
    }
    return this.save(parsed.data, reply.etag, true, now)
  }
  clear() {
    this.items.clear()
  }
}
