import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

import { STOCK_POLICY_VERSION, type StockCandidate } from './stock-media-contract'
import {
  searchStockMedia,
  StockSearchError,
  type StockSearchDependencies,
  type StockSearchInput,
} from './stock-media-search'

type Context = { actorId: string; siteId: string; secret: string }
type Selection = {
  actorId: string
  policy: string
  expiresAt: number
  search: StockSearchInput
  providerId: string
  revision: string
}
const TTL = 5 * 60_000
const invalid = () => new StockSearchError('Search again and review this stock-media item.', 409)
const sign = (encoded: string, secret: string) =>
  createHmac('sha256', secret).update('stock-media-selection:v1:').update(encoded).digest()
const revision = (candidate: StockCandidate, binding: string) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        STOCK_POLICY_VERSION,
        binding,
        candidate.provider,
        candidate.kind,
        candidate.providerId,
        candidate.title,
        candidate.creator,
        candidate.sourcePageUrl,
        candidate.directUrl,
        candidate.thumbnailUrl,
      ]),
    )
    .digest('base64url')
function validContext(context: Context, siteId: string) {
  return Boolean(
    context.actorId &&
      context.actorId.length <= 128 &&
      context.siteId &&
      context.siteId === siteId &&
      context.secret.length >= 32,
  )
}

/** Server-only picker projection. The caller supplies authenticated actor and authorized
 * site, not a browser credential. No browser download URLs, external thumbnail loads,
 * or connection binding may escape. A thumbnail transport is a separate reviewed step. */
export async function searchStockPicker(
  input: StockSearchInput,
  context: Context,
  deps: StockSearchDependencies,
  now = Date.now(),
) {
  if (!validContext(context, input.siteId)) throw invalid()
  const { results, cached, connectionBinding } = await searchStockMedia(input, deps)
  return {
    cached,
    results: results.map((candidate) => {
      const data: Selection = {
        actorId: context.actorId,
        policy: STOCK_POLICY_VERSION,
        expiresAt: now + TTL,
        search: {
          siteId: input.siteId,
          connectionId: input.connectionId,
          provider: input.provider,
          kind: input.kind,
          query: input.query.trim(),
          page: input.page ?? 1,
        },
        providerId: candidate.providerId,
        revision: revision(candidate, connectionBinding),
      }
      const encoded = Buffer.from(JSON.stringify(data)).toString('base64url')
      return {
        provider: candidate.provider,
        providerId: candidate.providerId,
        kind: candidate.kind,
        title: candidate.title,
        creator: candidate.creator,
        sourcePageUrl: candidate.sourcePageUrl,
        policy: STOCK_POLICY_VERSION,
        selection: `${encoded}.${sign(encoded, context.secret).toString('base64url')}`,
      }
    }),
  }
}

/** Re-authorizes and resolves through the actual bounded search/cache. This does
 * not download, create an asset, or authorize publication/redistribution. Import
 * must independently check current permission and use the canonical DAM path. */
export async function resolveStockSelection(
  token: unknown,
  context: Context,
  deps: StockSearchDependencies,
  now = Date.now(),
): Promise<StockCandidate> {
  return (await resolveStockSelectionScope(token, context, deps, now)).candidate
}

/** Internal only: acquisition needs the exact site and connection that were
 * signed into the selection. Never accept these from a separate browser field. */
export async function resolveStockSelectionScope(
  token: unknown,
  context: Context,
  deps: StockSearchDependencies,
  now = Date.now(),
) {
  if (typeof token !== 'string' || token.length > 4096 || context.secret.length < 32)
    throw invalid()
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token)
  if (!match) throw invalid()
  const signature = Buffer.from(match[2], 'base64url')
  if (
    signature.length !== 32 ||
    signature.toString('base64url') !== match[2] ||
    !timingSafeEqual(signature, sign(match[1], context.secret))
  )
    throw invalid()
  let data: Selection
  try {
    data = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as Selection
    if (
      !data ||
      !data.search ||
      !validContext(context, data.search.siteId) ||
      data.actorId !== context.actorId ||
      data.policy !== STOCK_POLICY_VERSION ||
      !Number.isSafeInteger(data.expiresAt) ||
      data.expiresAt <= now ||
      data.expiresAt > now + TTL
    )
      throw invalid()
  } catch {
    throw invalid()
  }
  const { results, connectionBinding } = await searchStockMedia(data.search, deps)
  const candidate = results.find((item) => item.providerId === data.providerId)
  if (!candidate || revision(candidate, connectionBinding) !== data.revision) throw invalid()
  return {
    candidate,
    siteId: data.search.siteId,
    connectionId: data.search.connectionId,
    revision: data.revision,
  }
}
