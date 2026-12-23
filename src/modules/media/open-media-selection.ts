import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

import { OpenMediaError, searchOpenMedia, type OpenMediaResult } from './open-media'

type Context = { actorId: string; siteId: string; secret: string }
type Search = Parameters<typeof searchOpenMedia>[0]
type Selection = {
  actorId: string
  siteId: string
  expiresAt: number
  search: Pick<Search, 'provider' | 'query' | 'page'>
  providerId: string
  revision: string
}

const sign = (encoded: string, secret: string) =>
  createHmac('sha256', secret).update('open-media-selection:v1:').update(encoded).digest()

// Compare fields that affect the imported asset or the user's rights review.
const revision = (result: OpenMediaResult) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        result.provider,
        result.providerId,
        result.title,
        result.creator,
        result.license,
        result.licenseUrl,
        result.sourcePageUrl,
        result.directUrl,
        result.mimeType,
        result.width,
        result.height,
      ]),
    )
    .digest('base64url')

export function issueOpenMediaSelection(
  result: OpenMediaResult,
  search: Selection['search'],
  context: Context,
  now = Date.now(),
): string {
  const data: Selection = {
    actorId: context.actorId,
    siteId: context.siteId,
    expiresAt: now + 5 * 60_000,
    search,
    providerId: result.providerId,
    revision: revision(result),
  }
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url')
  return `${encoded}.${sign(encoded, context.secret).toString('base64url')}`
}

export async function resolveOpenMediaSelection(
  token: unknown,
  context: Context,
  search: typeof searchOpenMedia = searchOpenMedia,
  now = Date.now(),
): Promise<OpenMediaResult> {
  const invalid = () => new OpenMediaError('Search again to select this image.', 409)
  if (typeof token !== 'string' || token.length > 4096) throw invalid()
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token)
  if (!match) throw invalid()
  const signature = Buffer.from(match[2], 'base64url')
  if (signature.length !== 32 || !timingSafeEqual(signature, sign(match[1], context.secret)))
    throw invalid()
  const data = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as Selection
  if (
    !context.actorId ||
    !context.siteId ||
    context.actorId !== data.actorId ||
    context.siteId !== data.siteId ||
    now >= data.expiresAt
  )
    throw invalid()
  const { results } = await search(data.search)
  const result = results.find((item) => item.providerId === data.providerId)
  if (!result || revision(result) !== data.revision)
    throw new OpenMediaError('The source changed. Search again and review the new details.', 409)
  return result
}
