import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { readBoundedJson } from '@/modules/core/external-boundary'
import { isConnectionId } from '@/modules/extensions/provider-connection-admin'
import { createStockMediaPickerService } from '@/modules/media/stock-media-picker-service'
import { StockSearchError } from '@/modules/media/stock-media-search'
import { stockMediaTransport } from '@/modules/media/stock-media-transport'
import { samePublicOrigin } from '@/modules/public/site-scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const denied = () => json({ error: 'Stock-media access denied.' }, 403)
const disabled = () =>
  json({ error: 'Stock-media provider requests are disabled on this install.' }, 503)
const errorResponse = (error: unknown) =>
  error instanceof StockSearchError
    ? json({ error: error.message }, error.status)
    : json({ error: 'Stock-media request unavailable.' }, 503)

/** Reads only the authorized, verified connection choices; never provider keys or URLs.
 * A read never consumes provider quota. */
export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: request.headers })
    const siteId = new URL(request.url).searchParams.get('siteId')
    if (!user || !isConnectionId(siteId)) return denied()
    const transport = stockMediaTransport()
    if (!transport) return disabled()
    const picker = createStockMediaPickerService(payload, user, siteId, transport)
    return json({ connections: await picker.connections() })
  } catch (error) {
    return errorResponse(error)
  }
}

/** Search may consume provider quota. Require same-origin authenticated POST.
 * No acquisition or download route yet; selection is a scoped review token. */
export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config })
    if (!(await samePublicOrigin(payload, request, true))) return denied()
    const { user } = await payload.auth({ headers: request.headers })
    if (!user) return denied()
    const body = await readBoundedJson(request, 4096).catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return json({ error: 'Invalid stock-media search.' }, 400)
    const input = body as Record<string, unknown>
    if (!isConnectionId(input.siteId) || !isConnectionId(input.connectionId)) return denied()
    if (
      (input.provider !== 'pexels' && input.provider !== 'pixabay') ||
      (input.kind !== 'image' && input.kind !== 'video') ||
      typeof input.query !== 'string' ||
      (input.page !== undefined && typeof input.page !== 'number') ||
      Object.keys(input).some(
        (key) => !['siteId', 'connectionId', 'provider', 'kind', 'query', 'page'].includes(key),
      )
    )
      return json({ error: 'Invalid stock-media search.' }, 400)
    const transport = stockMediaTransport()
    if (!transport) return disabled()
    const picker = createStockMediaPickerService(payload, user, input.siteId, transport)
    return json(
      await picker.search({
        connectionId: input.connectionId,
        provider: input.provider === 'pexels' ? 'pexels' : 'pixabay',
        kind: input.kind === 'image' ? 'image' : 'video',
        query: input.query,
        page: input.page as number | undefined,
      }),
    )
  } catch (error) {
    return errorResponse(error)
  }
}
