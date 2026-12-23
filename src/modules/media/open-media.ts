import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import type { AppConfig } from '../core/config'
import { readBoundedJson, safeFetch, type Lookup } from '../core/external-boundary'
import type { TeamScope } from '../collaboration/service'
import { tryWithExecutionLock } from '../operations/execution-lock'
import {
  assertMediaPermission,
  mediaRightsIssue,
  uploadOpenMedia,
  type DamMetadata,
} from './workflow'

/**
 * WS-7 (RC4-06): open-media library access.
 *
 * Server-side search/import against two account-free, openly-licensed
 * libraries — Openverse (api.openverse.org) and Wikimedia Commons
 * (commons.wikimedia.org). Neither provider needs an account or API key and
 * neither sets tracking on the user: every call originates from the CMS
 * server with a descriptive User-Agent, and imported bytes are re-hosted in
 * the site's own DAM through the exact funnel normal uploads use
 * (`uploadMedia` → magic-byte inspection), so a spoofed file is denied the
 * same way a spoofed upload is. GIF libraries that require API keys and
 * phone home (Giphy/Tenor) are deliberately NOT integrated; openly-licensed
 * GIFs arrive through Commons search instead.
 *
 * The registered `media-import` Payload task has no runnable import shape —
 * its handler is the generic media task factory, which only runs variant
 * generation for an asset that already exists (and persistMediaUpload
 * already queues that). Import is therefore synchronous here rather than
 * inventing a parallel task system.
 */

type Doc = Record<string, unknown>

export type OpenMediaProvider = 'openverse' | 'wikimedia'

export type OpenMediaResult = {
  provider: OpenMediaProvider
  providerId: string
  title: string
  creator: string
  license: string
  licenseUrl: string
  sourcePageUrl: string
  directUrl: string
  thumbnailUrl: string
  mimeType?: string
  width?: number
  height?: number
}

export class OpenMediaError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export const OPEN_MEDIA_USER_AGENT =
  'RenegadeCMS/1.0 (open-media library import; self-hosted CMS media library)'
export const OPEN_MEDIA_MAX_BYTES = 25 * 1024 * 1024
export const OPEN_MEDIA_PAGE_SIZE = 20
const SEARCH_TIMEOUT_MS = 10_000
const SEARCH_MAX_BYTES = 1024 * 1024
const SEARCH_ORIGINS: Record<OpenMediaProvider, string> = {
  openverse: 'https://api.openverse.org',
  wikimedia: 'https://commons.wikimedia.org',
}
const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 3

export type OpenMediaFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Pick<Response, 'ok' | 'status' | 'headers' | 'json' | 'body' | 'arrayBuffer'>>

type Deps = { fetchImpl?: OpenMediaFetch; resolve?: Lookup }

/** Strip HTML markup (Commons Artist/ImageDescription arrive as HTML). */
export function stripHtml(value: string | undefined | null): string {
  if (!value) return ''
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Metadata classification only. Use openMediaImportDecision for import authorization.
 *
 * License mapping — the only two DAM license types an open-media import may
 * land with. Anything else (GFDL, "all rights reserved", unknown strings,
 * Openverse non-commercial sampling variants we cannot classify, …) maps to
 * null and the import is refused before any bytes are fetched.
 *
 * | Provider signal                                   | DAM licenseType   |
 * |---------------------------------------------------|-------------------|
 * | CC0, "public domain", PDM, "pd", CC0 1.0          | 'public-domain'   |
 * | CC BY / BY-SA / BY-NC / BY-ND (+ -NC-SA/-NC-ND), | 'creative-commons'|
 * | any version, "Creative Commons …" long form       |                   |
 * | anything else / empty                             | refuse (null)     |
 */
export function mapLicenseToType(
  license: string | undefined | null,
): 'public-domain' | 'creative-commons' | null {
  const raw = (license ?? '').trim().toLowerCase()
  if (!raw) return null
  const compact = raw.replace(/[\s_]+/g, '-')
  // Drop a trailing version token ("by-sa 4.0", "CC BY-SA 3.0", "CC0 1.0").
  const core = compact.replace(/-\d+(\.\d+)*$/, '')
  if (
    core === 'cc0' ||
    core.startsWith('cc0-') ||
    core === 'pdm' ||
    core === 'pd' ||
    core.startsWith('public-domain') ||
    raw.includes('public domain')
  )
    return 'public-domain'
  // Openverse short codes: by, by-sa, by-nc, by-nd, by-nc-sa, by-nc-nd
  // (optionally cc- prefixed). Commons/Openverse long forms: "CC BY 4.0",
  // "CC BY-SA 3.0", "Creative Commons Attribution …".
  if (/^(cc-)?by(-(sa|nc|nd|nc-sa|nc-nd))?$/.test(core)) return 'creative-commons'
  if (/^cc-by(-(sa|nc|nd|nc-sa|nc-nd))?$/.test(core)) return 'creative-commons'
  if (raw.startsWith('creative commons')) return 'creative-commons'
  return null
}

// This picker immediately enters a workflow that can transform and publish
// media. It cannot yet keep restrictions attached through all downstream uses.
export function openMediaImportDecision(
  result: Pick<OpenMediaResult, 'license' | 'licenseUrl'>,
):
  | { licenseType: 'public-domain' | 'creative-commons'; reason?: never }
  | { reason: string; licenseType?: never } {
  const label = (result.license ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
  const withoutVersion = label.replace(/-\d+(\.\d+)*$/, '')
  let linkedTerms = ''
  try {
    const url = new URL(result.licenseUrl)
    if (url.hostname === 'creativecommons.org')
      linkedTerms = url.pathname.toLowerCase().match(/^\/licenses\/([^/]+)\//)?.[1] ?? ''
  } catch {
    // Missing or malformed URLs are not authority to override the label.
  }
  const terms = [withoutVersion, linkedTerms].join(' ')
  const limits = [
    [/(?:^|[- ])nc(?:[- ]|$)|non-?commercial/, 'noncommercial use only'],
    [/(?:^|[- ])nd(?:[- ]|$)|no-?deriv/, 'no sharing adaptations'],
    [/(?:^|[- ])sa(?:[- ]|$)|share-?alike/, 'share-alike obligations'],
  ] as const
  const restrictions = limits.filter(([pattern]) => pattern.test(terms)).map(([, name]) => name)
  if (restrictions.length)
    return {
      reason: `Import unavailable: this workflow cannot enforce ${restrictions.join(', ')}.`,
    }
  if (['by', 'cc-by', 'creative-commons-attribution'].includes(withoutVersion))
    return { licenseType: 'creative-commons' }
  if (['cc0', 'pdm', 'pd', 'public-domain'].includes(withoutVersion) && !linkedTerms)
    return { licenseType: 'public-domain' }
  return {
    reason:
      'Import unavailable: not a Creative Commons or public-domain license supported by this workflow.',
  }
}

const providerLabel = (provider: OpenMediaProvider) =>
  provider === 'openverse' ? 'Openverse' : 'Wikimedia Commons'

async function fetchJson(deps: Deps, provider: OpenMediaProvider, url: string): Promise<unknown> {
  let response
  try {
    response = await safeFetch(
      url,
      { headers: { 'User-Agent': OPEN_MEDIA_USER_AGENT, Accept: 'application/json' } },
      {
        allowedOrigins: SEARCH_ORIGINS[provider],
        resolve: deps.resolve,
        timeoutMs: SEARCH_TIMEOUT_MS,
        maxBytes: SEARCH_MAX_BYTES,
        maxRedirects: MAX_REDIRECTS,
        fetcher: deps.fetchImpl
          ? ((async (input: string | URL, init?: RequestInit) =>
              deps.fetchImpl!(input.toString(), init)) as unknown as typeof fetch)
          : undefined,
      },
    )
  } catch {
    throw new OpenMediaError(`${providerLabel(provider)} could not be reached for search.`, 502)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new OpenMediaError(
      `${providerLabel(provider)} search failed with HTTP ${response.status}.`,
      502,
    )
  }
  try {
    const body = await readBoundedJson(response, SEARCH_MAX_BYTES)
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new Error('Invalid open-library response')
    return body
  } catch {
    throw new OpenMediaError(`${providerLabel(provider)} returned an unreadable response.`, 502)
  }
}

type OpenverseRaw = {
  id?: string
  title?: string
  creator?: string
  url?: string
  foreign_landing_url?: string
  license?: string
  license_version?: string
  license_url?: string
  thumbnail?: string
  width?: number
  height?: number
  filetype?: string
}

export function normalizeOpenverseResult(raw: OpenverseRaw): OpenMediaResult | null {
  if (!raw.id || !raw.url) return null
  const license = [raw.license, raw.license_version].filter(Boolean).join(' ').trim()
  return {
    provider: 'openverse',
    providerId: String(raw.id),
    title: stripHtml(raw.title) || 'Untitled',
    creator: stripHtml(raw.creator),
    license,
    licenseUrl: raw.license_url ?? '',
    sourcePageUrl: raw.foreign_landing_url ?? raw.url,
    directUrl: raw.url,
    thumbnailUrl: raw.thumbnail ?? raw.url,
    mimeType: raw.filetype ? `image/${raw.filetype.replace('jpg', 'jpeg')}` : undefined,
    width: typeof raw.width === 'number' ? raw.width : undefined,
    height: typeof raw.height === 'number' ? raw.height : undefined,
  }
}

type CommonsExtMetadata = Record<string, { value?: string } | undefined>
type CommonsRawPage = {
  pageid?: number
  title?: string
  imageinfo?: Array<{
    url?: string
    thumburl?: string
    descriptionurl?: string
    width?: number
    height?: number
    mime?: string
    extmetadata?: CommonsExtMetadata
  }>
}

export function normalizeWikimediaPage(raw: CommonsRawPage): OpenMediaResult | null {
  const info = raw.imageinfo?.[0]
  if (!info?.url) return null
  const meta = info.extmetadata ?? {}
  const license = stripHtml(meta.LicenseShortName?.value)
  return {
    provider: 'wikimedia',
    providerId: String(raw.pageid ?? raw.title ?? info.url),
    title: stripHtml((raw.title ?? '').replace(/^File:/, '')) || 'Untitled',
    creator: stripHtml(meta.Artist?.value),
    license,
    licenseUrl: stripHtml(meta.LicenseUrl?.value),
    sourcePageUrl: info.descriptionurl ?? info.url,
    directUrl: info.url,
    thumbnailUrl: info.thumburl ?? info.url,
    mimeType: info.mime,
    width: typeof info.width === 'number' ? info.width : undefined,
    height: typeof info.height === 'number' ? info.height : undefined,
  }
}

export async function searchOpenMedia(
  input: {
    provider: OpenMediaProvider
    query: string
    mediaType?: 'image' | 'all'
    page?: number
  },
  deps: Deps = {},
): Promise<{ provider: OpenMediaProvider; page: number; results: OpenMediaResult[] }> {
  const query = (input.query ?? '').trim()
  if (!query) throw new OpenMediaError('A search query is required.')
  if (query.length > 200) throw new OpenMediaError('Use 200 characters or fewer for search.')
  if (input.provider !== 'openverse' && input.provider !== 'wikimedia')
    throw new OpenMediaError('Unknown open-media provider.')
  const page = Math.min(1000, Math.max(1, Math.floor(input.page ?? 1) || 1))

  if (input.provider === 'openverse') {
    const params = new URLSearchParams({
      q: query,
      page: String(page),
      page_size: String(OPEN_MEDIA_PAGE_SIZE),
    })
    const body = (await fetchJson(
      deps,
      'openverse',
      `https://api.openverse.org/v1/images/?${params.toString()}`,
    )) as { results?: OpenverseRaw[] }
    const results = (body.results ?? [])
      .map(normalizeOpenverseResult)
      .filter((item): item is OpenMediaResult => item !== null)
    return { provider: 'openverse', page, results }
  }

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: query,
    gsrnamespace: '6',
    gsrlimit: String(OPEN_MEDIA_PAGE_SIZE),
    gsroffset: String((page - 1) * OPEN_MEDIA_PAGE_SIZE),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '400',
  })
  const body = (await fetchJson(
    deps,
    'wikimedia',
    `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
  )) as { query?: { pages?: CommonsRawPage[] } }
  const results = (body.query?.pages ?? [])
    .map(normalizeWikimediaPage)
    .filter((item): item is OpenMediaResult => item !== null)
    // Commons file search can surface non-image media (audio/video/PDF);
    // this library is image-only — openly-licensed GIFs included.
    .filter((item) => !item.mimeType || item.mimeType.startsWith('image/'))
  return { provider: 'wikimedia', page, results }
}

/**
 * Fetch one result's bytes server-side. HARD-05 / F-2: the download
 * goes through the shared safeFetch boundary — the provider-supplied
 * URL (and every redirect hop) is validated with DNS resolution and
 * private/loopback/link-local destinations are refused before any
 * request is issued, and the socket itself is pinned to the checked
 * addresses. On top of that this function keeps its own contract: a
 * hard 25 MB cap enforced on Content-Length AND while streaming, and
 * an image/* Content-Type allowlist when the provider sends one. The
 * magic bytes are NOT trusted here — the persist funnel re-inspects
 * them.
 */
export async function fetchOpenMediaBytes(
  directUrl: string,
  deps: Deps = {},
): Promise<{ bytes: Uint8Array; contentType: string }> {
  let response: Response
  try {
    response = await safeFetch(
      directUrl,
      { headers: { 'User-Agent': OPEN_MEDIA_USER_AGENT } },
      {
        // An injected fetchImpl is a test seam: safeFetch still runs
        // the full URL/DNS validation around it (with the caller's
        // resolve stub when one is supplied).
        fetcher: deps.fetchImpl
          ? ((async (url: string | URL, init?: RequestInit) =>
              deps.fetchImpl!(url.toString(), init)) as unknown as typeof fetch)
          : undefined,
        resolve: deps.resolve,
        maxBytes: OPEN_MEDIA_MAX_BYTES,
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        maxRedirects: MAX_REDIRECTS,
      },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'network error'
    if (message.includes('size limit'))
      throw new OpenMediaError('The selected file exceeds the 25 MB import limit.', 413)
    throw new OpenMediaError(`Could not download the selected file: ${message}.`, 502)
  }
  if (!response.ok)
    throw new OpenMediaError(`Could not download the selected file (HTTP ${response.status}).`, 502)
  const contentType = (response.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (contentType && !contentType.startsWith('image/'))
    throw new OpenMediaError(
      `The selected file is not an image (Content-Type: ${contentType}).`,
      415,
    )
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > OPEN_MEDIA_MAX_BYTES)
    throw new OpenMediaError('The selected file exceeds the 25 MB import limit.', 413)

  const reader = response.body?.getReader?.()
  if (reader) {
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > OPEN_MEDIA_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new OpenMediaError('The selected file exceeds the 25 MB import limit.', 413)
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { bytes, contentType }
  }
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > OPEN_MEDIA_MAX_BYTES)
    throw new OpenMediaError('The selected file exceeds the 25 MB import limit.', 413)
  return { bytes: new Uint8Array(buffer), contentType }
}

const filenameFromUrl = (directUrl: string, title: string, contentType: string) => {
  try {
    const base = decodeURIComponent(new URL(directUrl).pathname.split('/').pop() ?? '')
    if (base && /\.[a-z0-9]{2,5}$/i.test(base)) return base.slice(0, 255)
  } catch {
    // fall through to the synthesized name
  }
  const ext =
    contentType === 'image/jpeg'
      ? 'jpg'
      : contentType.startsWith('image/')
        ? contentType.slice('image/'.length).replace('svg+xml', 'svg')
        : 'img'
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'open-media'
  return `${slug}.${ext}`
}

/**
 * Import one open-media result into the DAM. License is validated BEFORE
 * any bytes move; non-CC/non-PD material is refused outright. Returns the
 * created media-assets doc (with rights fields applied).
 */
export async function importOpenMedia(
  payload: Payload,
  config: AppConfig,
  input: {
    result: OpenMediaResult
    user: Doc | null | undefined
    scope: TeamScope
    copyrightOwner?: string
  },
  deps: Deps = {},
): Promise<Doc> {
  const { result } = input
  if (result.provider !== 'openverse' && result.provider !== 'wikimedia')
    throw new OpenMediaError('Unknown open-media provider.')
  if (!result.directUrl) throw new OpenMediaError('The selected result has no file to import.')
  const decision = openMediaImportDecision(result)
  if (!decision.licenseType) throw new OpenMediaError(decision.reason, 422)
  const { licenseType } = decision

  const siteId = input.scope.siteId
  if (!siteId || input.scope.kind !== 'site')
    throw new OpenMediaError('Open library imports require a site scope.')
  await assertMediaPermission(payload, input.user, input.scope, 'content.edit')
  const source = providerLabel(result.provider)
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        result.provider,
        result.providerId,
        result.directUrl,
        result.sourcePageUrl,
        result.license,
        result.licenseUrl,
        result.creator,
        result.title,
        input.copyrightOwner ?? null,
      ]),
    )
    .digest('hex')
  const sourcePage = result.sourcePageUrl.trim()
  if (!sourcePage || sourcePage.length > 2000)
    throw new OpenMediaError('A valid source page is required for attribution.', 422)

  const attempt = await tryWithExecutionLock(payload, `open-media-import:${siteId}`, async () => {
    // Reuse the editorial asset for the exact reviewed result, not merely a
    // shared blob. Byte-identical images may carry different provenance.
    let page = 1
    for (;;) {
      const candidates = await payload.find({
        collection: 'media-assets',
        where: {
          and: [
            { site: { equals: siteId } },
            { source: { equals: source } },
            { rightsSourceUrl: { equals: sourcePage } },
          ],
        },
        limit: 50,
        page,
        depth: 0,
        overrideAccess: true,
      } as never)
      for (const candidate of candidates.docs as unknown as Doc[]) {
        const metadata = candidate.customMetadata as Doc | null
        if (metadata?.openMediaImportFingerprint !== fingerprint) continue
        if (
          candidate.processingState !== 'ready' ||
          candidate.retentionMode === 'tombstone' ||
          candidate.removeFromDiscovery ||
          mediaRightsIssue(candidate as DamMetadata)
        ) {
          throw new OpenMediaError('This imported asset needs review in the Media Library.', 409)
        }
        return candidate
      }
      if (!candidates.hasNextPage) break
      if (page === 10)
        throw new OpenMediaError('Review existing imports in the Media Library.', 409)
      page++
    }
    const { bytes, contentType } = await fetchOpenMediaBytes(result.directUrl, deps)
    const creatorCredit = stripHtml(result.creator).slice(0, 500)

    return (await uploadOpenMedia(
      payload,
      config,
      {
        user: input.user,
        scope: input.scope,
        title: result.title.slice(0, 180) || 'Untitled',
        caption: creatorCredit ? `By ${creatorCredit} — ${result.license}` : undefined,
        originalFilename: filenameFromUrl(result.directUrl, result.title, contentType),
        bytes,
      },
      {
        source,
        creatorCredit: creatorCredit || undefined,
        copyrightOwner: input.copyrightOwner ?? (creatorCredit || undefined),
        license: result.license,
        licenseType,
        licenseUrl: result.licenseUrl || undefined,
        rightsSourceUrl: sourcePage,
        fingerprint,
      },
    )) as unknown as Doc
  })
  if (!attempt.acquired)
    throw new OpenMediaError('Another image is importing for this site. Try again shortly.', 409)
  return attempt.value
}
