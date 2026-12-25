import { createHmac, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { validStockMediaTransport, type StockMediaTransport } from './stock-media-transport'
import { readBoundedJson, safeFetch, type Lookup } from '../core/external-boundary'
import {
  connectionState,
  type ProviderConnection,
  type ProviderConnectionRuntime,
} from '../extensions/connection-runtime'
import {
  ProviderVerificationDeferred,
  type ProviderAdapter,
  type ProviderContract,
} from '../extensions/contracts'
import {
  normalizeStockCandidate,
  validateCachedStockCandidate,
  STOCK_POLICY_VERSION,
  type StockCandidate,
  type StockProvider,
} from './stock-media-contract'

export const STOCK_SEARCH_PAGE_SIZE = 20
export const STOCK_SEARCH_DAILY_LIMIT = 25
const CACHE_TTL_HOURS = 24
type StockKind = StockCandidate['kind']
type Claim =
  | { state: 'cached'; results: unknown }
  | { state: 'claimed'; token: string }
  | { state: 'busy' }

/** All keys are server-keyed HMACs, not plaintext credentials or queries.
 * The database is authoritative for leases, expiry and quota. No checked-out
 * connection is held across upstream I/O. */
export class PostgresStockSearchCache {
  constructor(private readonly pool: Pool) {}

  async claim(key: string): Promise<Claim> {
    // On-demand pruning of expired disposable search metadata.
    await this.pool.query(
      'DELETE FROM stock_media_search_cache WHERE valid_until <= now() AND lease_until <= now()',
    )
    const token = randomUUID()
    const claimed = await this.pool.query(
      `INSERT INTO stock_media_search_cache (cache_key, lease_token, lease_until, valid_until)
       VALUES ($1, $2, now() + interval '30 seconds', now())
       ON CONFLICT (cache_key) DO UPDATE SET lease_token = EXCLUDED.lease_token,
         lease_until = EXCLUDED.lease_until, valid_until = now(), results = NULL
       WHERE stock_media_search_cache.valid_until <= now()
         AND stock_media_search_cache.lease_until <= now()
       RETURNING lease_token`,
      [key, token],
    )
    if (claimed.rowCount === 1) return { state: 'claimed', token }
    const cached = await this.pool.query(
      'SELECT results FROM stock_media_search_cache WHERE cache_key = $1 AND valid_until > now() AND results IS NOT NULL',
      [key],
    )
    return cached.rowCount === 1
      ? { state: 'cached', results: cached.rows[0].results }
      : { state: 'busy' }
  }

  async complete(key: string, token: string, results: StockCandidate[]): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE stock_media_search_cache SET results = $3::jsonb, lease_token = NULL,
         lease_until = now(), valid_until = now() + make_interval(hours => $4)
       WHERE cache_key = $1 AND lease_token = $2 AND lease_until > now()`,
      [key, token, JSON.stringify(results), CACHE_TTL_HOURS],
    )
    return result.rowCount === 1
  }

  async release(key: string, token: string) {
    await this.pool.query(
      'DELETE FROM stock_media_search_cache WHERE cache_key = $1 AND lease_token = $2',
      [key, token],
    )
  }

  /** Conservative per-key 24h fixed window, shared across connections and sites
   * using the same key on this install. Not a claim about provider-wide quota. */
  async reserve(accountKey: string): Promise<boolean> {
    await this.pool.query(
      'DELETE FROM stock_media_search_budget WHERE window_until <= now() AND blocked_until <= now()',
    )
    const result = await this.pool.query(
      `INSERT INTO stock_media_search_budget(account_key, window_until, used, blocked_until)
       VALUES ($1, now() + interval '24 hours', 1, now())
       ON CONFLICT (account_key) DO UPDATE SET
         window_until = CASE WHEN stock_media_search_budget.window_until <= now()
                           THEN now() + interval '24 hours' ELSE stock_media_search_budget.window_until END,
         used = CASE WHEN stock_media_search_budget.window_until <= now()
                     THEN 1 ELSE stock_media_search_budget.used + 1 END
       WHERE stock_media_search_budget.blocked_until <= now()
         AND (stock_media_search_budget.window_until <= now() OR stock_media_search_budget.used < $2)
       RETURNING used`,
      [accountKey, STOCK_SEARCH_DAILY_LIMIT],
    )
    return result.rowCount === 1
  }

  async cooldown(accountKey: string, seconds: number) {
    await this.pool.query(
      `UPDATE stock_media_search_budget SET blocked_until =
         GREATEST(blocked_until, now() + make_interval(secs => $2))
       WHERE account_key = $1`,
      [accountKey, Math.min(86400, Math.max(60, seconds))],
    )
  }
}

export class StockSearchError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 | 429 | 502 | 503,
  ) {
    super(message)
  }
}

export type StockSearchDependencies = {
  cache: PostgresStockSearchCache
  // The caller must supply the existing authorization and connection lookup,
  // not a browser-provided connection object or plaintext key.
  authorize: (siteId: string) => Promise<void>
  findConnection: (siteId: string, connectionId: string) => Promise<ProviderConnection | null>
  credentials: Pick<ProviderConnectionRuntime, 'credential'>
  keySecret: string
  fetcher?: typeof fetch
  resolve?: Lookup
}
export type StockSearchInput = {
  siteId: string
  connectionId: string
  provider: StockProvider
  kind: StockKind
  query: string
  page?: number
}

const pageOrigin = { pexels: 'https://api.pexels.com', pixabay: 'https://pixabay.com' } as const
const digest = (secret: string, parts: unknown[]) =>
  createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex')

/** Internal search operation only. No route or provider activation in this slice.
 * Never issue provider requests on a cache hit or when cache/quota storage fails. */
export async function searchStockMedia(input: StockSearchInput, deps: StockSearchDependencies) {
  if (
    (input.provider !== 'pexels' && input.provider !== 'pixabay') ||
    (input.kind !== 'image' && input.kind !== 'video') ||
    typeof input.query !== 'string' ||
    typeof input.siteId !== 'string' ||
    !input.siteId ||
    input.siteId.length > 128 ||
    typeof input.connectionId !== 'string' ||
    !input.connectionId ||
    input.connectionId.length > 128
  )
    throw new StockSearchError('Invalid stock-media search.', 400)
  const query = input.query.trim()
  const page = input.page ?? 1
  if (!query || query.length > 100 || !Number.isInteger(page) || page < 1 || page > 10)
    throw new StockSearchError('Use a short search and a valid page.', 400)
  const { connection, apiKey } = await authorizedStockConnection(input, deps)
  const accountKey = digest(deps.keySecret, ['stock-budget:v1', input.provider, apiKey])
  // Internal proof binds the reviewed result to the currently resolved credential.
  // Never forward this binding, or raw normalized results, to the browser.
  const connectionBinding = digest(deps.keySecret, [
    'stock-selection-connection:v1',
    input.siteId,
    connection.id,
    accountKey,
    connection.credentialRef,
  ])
  const result = await cachedStockPage(input, query, page, apiKey, accountKey, deps)
  // A search can outlive a site grant or the connection's credential revision.
  // Never issue a picker result or selection from authority that ended while
  // the provider/cache was being read.
  const current = await authorizedStockConnection(input, deps)
  if (current.connection.credentialRef !== connection.credentialRef || current.apiKey !== apiKey)
    throw new StockSearchError('Stock-media connection changed. Search again.', 409)
  return { ...result, connectionBinding }
}

async function authorizedStockConnection(input: StockSearchInput, deps: StockSearchDependencies) {
  try {
    await deps.authorize(input.siteId)
  } catch {
    throw new StockSearchError('Stock-media search is not authorized.', 403)
  }
  let connection: ProviderConnection | null
  try {
    connection = await deps.findConnection(input.siteId, input.connectionId)
  } catch {
    throw new StockSearchError('Stock-media connection lookup is unavailable.', 503)
  }
  if (
    !connection ||
    connection.siteId !== input.siteId ||
    connection.id !== input.connectionId ||
    connection.providerKey !== `stock.${input.provider}` ||
    connectionState(connection, new Date().toISOString()) !== 'active' ||
    (connection.expiresAt !== null &&
      (!Number.isFinite(Date.parse(connection.expiresAt)) ||
        Date.parse(connection.expiresAt) <= Date.now())) ||
    !connection.credentialRef ||
    !connection.scopes.includes('stock.search') ||
    !connection.capabilities.some(
      (item) => item.key === 'media.stock.search' && item.support === 'supported',
    )
  )
    throw new StockSearchError('Stock-media connection is unavailable.', 403)
  let apiKey: unknown
  try {
    apiKey = (await deps.credentials.credential(connection))?.apiKey
  } catch {
    throw new StockSearchError('Stock-media credential is unavailable.', 403)
  }
  if (
    typeof apiKey !== 'string' ||
    !/^[A-Za-z0-9_-]{4,256}$/.test(apiKey) ||
    deps.keySecret.length < 32
  )
    throw new StockSearchError('Stock-media credential is unavailable.', 403)
  return { connection, apiKey }
}

/** The verification and search paths share the same exact cache/lease, account
 * quota, cooldown, bounded host allowlist and reply parser. No second transport
 * or special uncached health request. Only trusted server callers reach this. */
async function cachedStockPage(
  input: StockSearchInput,
  query: string,
  page: number,
  apiKey: string,
  accountKey: string,
  deps: Pick<StockSearchDependencies, 'cache' | 'keySecret' | 'fetcher' | 'resolve'>,
) {
  const key = digest(deps.keySecret, [
    'stock-cache:v1',
    STOCK_POLICY_VERSION,
    input.siteId,
    input.connectionId,
    accountKey,
    input.provider,
    input.kind,
    query,
    page,
  ])
  let claim: Claim
  try {
    claim = await deps.cache.claim(key)
  } catch {
    throw new StockSearchError('Stock-media cache is unavailable.', 503)
  }
  if (claim.state === 'busy')
    throw new StockSearchError('Stock-media search is already running. Try again shortly.', 409)
  if (claim.state === 'cached') {
    if (!Array.isArray(claim.results) || claim.results.length > STOCK_SEARCH_PAGE_SIZE)
      throw new StockSearchError('Stock-media cache needs review.', 503)
    const results = claim.results.map((item) =>
      validateCachedStockCandidate(input.provider, input.kind, item),
    )
    if (
      results.some(
        (item) => item === null || Object.values(item).some((value) => value.includes(apiKey)),
      )
    )
      throw new StockSearchError('Stock-media cache needs review.', 503)
    return { results: results as StockCandidate[], cached: true }
  }

  try {
    if (!(await deps.cache.reserve(accountKey)))
      throw new StockSearchError('Stock-media request budget is exhausted. Try later.', 429)
    const url = new URL(
      input.provider === 'pexels'
        ? input.kind === 'image'
          ? '/v1/search'
          : '/v1/videos/search'
        : input.kind === 'image'
          ? '/api/'
          : '/api/videos/',
      pageOrigin[input.provider],
    )
    url.searchParams.set(input.provider === 'pexels' ? 'query' : 'q', query)
    url.searchParams.set('page', String(page))
    url.searchParams.set('per_page', String(STOCK_SEARCH_PAGE_SIZE))
    const headers = new Headers({ Accept: 'application/json' })
    if (input.provider === 'pexels') headers.set('Authorization', apiKey)
    else {
      url.searchParams.set('key', apiKey)
      url.searchParams.set('safesearch', 'true')
      if (input.kind === 'image') url.searchParams.set('image_type', 'photo')
    }
    const response = await safeFetch(
      url.href,
      { headers },
      {
        allowedOrigins: pageOrigin[input.provider],
        maxRedirects: 0,
        timeoutMs: 8000,
        maxBytes: 1024 * 1024,
        fetcher: deps.fetcher,
        resolve: deps.resolve,
      },
    )
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 429) {
        const raw = response.headers.get('retry-after') ?? ''
        const seconds = /^\d{1,8}$/.test(raw) ? Number(raw) : 3600
        await deps.cache.cooldown(accountKey, seconds)
        throw new StockSearchError('Stock-media provider rate limited the request. Try later.', 429)
      }
      throw new StockSearchError('Stock-media provider could not complete the search.', 502)
    }
    if (
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
      'application/json'
    ) {
      await response.body?.cancel()
      throw new StockSearchError('Stock-media provider returned unreadable data.', 502)
    }
    const body = await readBoundedJson(response, 1024 * 1024)
    const field =
      input.provider === 'pixabay' ? 'hits' : input.kind === 'image' ? 'photos' : 'videos'
    const rows =
      body && typeof body === 'object' ? (body as Record<string, unknown>)[field] : undefined
    if (!Array.isArray(rows) || rows.length > STOCK_SEARCH_PAGE_SIZE)
      throw new StockSearchError('Stock-media provider returned unreadable data.', 502)
    const byId = new Map<string, StockCandidate>()
    for (const row of rows) {
      const item = normalizeStockCandidate(input.provider, input.kind, row)
      if (
        item &&
        !Object.values(item).some((value) => value.includes(apiKey)) &&
        !byId.has(item.providerId)
      )
        byId.set(item.providerId, item)
    }
    const results = [...byId.values()]
    if (rows.length && !results.length)
      throw new StockSearchError('Stock-media results could not be safely interpreted.', 502)
    if (!(await deps.cache.complete(key, claim.token, results)))
      throw new StockSearchError('Stock-media cache lease expired. Try again.', 409)
    return { results, cached: false }
  } catch (error) {
    // Never expose raw transport/DB errors (Pixabay's credential is in the URL).
    await deps.cache.release(key, claim.token).catch(() => undefined)
    if (error instanceof StockSearchError) throw error
    throw new StockSearchError('Stock-media search could not be completed.', 502)
  }
}

/** Separate installation-owned credential verification adapter. This slice
 * uses a trusted transport selected server-side; native transport requires
 * explicit installation opt-in. Fixture transport is never production fallback.
 * A cache hit is not a fresh receipt and cannot enable a connection.
 * An image search proves only that the documented image-search endpoint
 * responded safely; video output and acquisition remain independently gated. */
export function createStockProbeAdapter(
  input: {
    provider: StockProvider
    siteId: string
    connectionId: string
    credential: { apiKey: string }
    cache: PostgresStockSearchCache
  } & StockMediaTransport,
): ProviderAdapter {
  const { provider, siteId, connectionId, cache, keySecret, fetcher, resolve } = input
  const { apiKey } = input.credential
  if (
    !['pexels', 'pixabay'].includes(provider) ||
    !siteId ||
    siteId.length > 128 ||
    !connectionId ||
    connectionId.length > 128 ||
    !/^[A-Za-z0-9_-]{4,256}$/.test(apiKey) ||
    !validStockMediaTransport(input)
  )
    throw new StockSearchError('Stock-media verification unavailable.', 403)
  const key = `stock.${provider}` as const
  const contract: ProviderContract = {
    key,
    version: '1.0.0',
    family: 'provider',
    contractVersion: 1,
    group: 'Media',
    compatibleCore: '^0.5.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: ['media.stock.search'],
    requires: [],
    permissions: ['connections.manage'],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: key, versions: [] },
    failureMode: 'degraded',
    dataOwner: 'renegade',
    exportOwner: 'renegade',
    retention: 'shared-policy-required',
    uninstall: 'retain',
    budget: {
      baseline: 'none',
      peak: 'one bounded request',
      separateWorker: false,
      externalProvider: true,
      concurrency: 1,
      degradedMode: 'search unavailable; acquired media remains governed',
    },
    authorization: { modes: ['api-key'], minimumScopes: ['stock.search'] },
    rateLimits: { retryAfterHeader: 'Retry-After', idempotency: 'none' },
    ownership: {
      canonicalData: 'renegade',
      remoteData: 'provider',
      portability: 'governed media references only; no provider keys',
    },
    disconnect: { revokeRemote: false, preserveCanonicalData: true, callbackOwner: key },
  }
  return {
    contract,
    async test(connection) {
      if (
        connection.providerKey !== key ||
        connection.siteId !== siteId ||
        connection.id !== connectionId ||
        !['configured', 'active', 'invalid'].includes(connection.status)
      )
        throw new StockSearchError('Stock-media verification unavailable.', 403)
      const query = 'landscape'
      const result = await cachedStockPage(
        { provider, siteId, connectionId, kind: 'image', query },
        query,
        1,
        apiKey,
        digest(keySecret, ['stock-budget:v1', provider, apiKey]),
        { cache, keySecret, fetcher, resolve },
      )
      if (result.cached) throw new ProviderVerificationDeferred()
      // Empty results are a valid search response, but are not a receipt proving
      // that a documented media result was actually readable.
      if (result.results.length === 0)
        throw new StockSearchError('No usable provider verification result.', 502)
      return {
        capabilities: [
          { key: 'media.stock.search', support: 'supported', observedAt: new Date().toISOString() },
        ],
      }
    },
    async execute() {
      // Search results are structured data, not a side-effect provider receipt.
      // Use the existing authorized search/selection path; this adapter verifies only.
      throw new StockSearchError('Use the authorized stock search path.', 403)
    },
  }
}
