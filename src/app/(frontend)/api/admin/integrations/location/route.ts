import config from '@payload-config'
import { getPayload } from 'payload'
import type { Pool } from 'pg'
import { NextResponse } from 'next/server'
import { readBoundedJson } from '@/modules/core/external-boundary'
import { resolveSiteSettings } from '@/modules/core/site-settings'
import {
  authorizeProviderSite,
  extensionCredentialBoundary,
  isConnectionId,
  StockConnectionDenied,
} from '@/modules/extensions/provider-connection-admin'
import { MapConnectionStore, validMapOrigin } from '@/modules/location/map-connection-store'
import { samePublicOrigin } from '@/modules/public/site-scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const denied = () => json({ error: 'Location connection access denied.' }, 403)
export async function GET(request: Request) {
  try {
    const siteId = new URL(request.url).searchParams.get('siteId')
    if (!isConnectionId(siteId)) return denied()
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: request.headers })
    await authorizeProviderSite(payload, user, siteId, 'read')
    const { configured, cipher } = extensionCredentialBoundary()
    const settings = await resolveSiteSettings(payload, { includeTheme: false })
    const origin = settings.canonicalOriginsBySite[siteId]
    const store = new MapConnectionStore(
      (payload.db as typeof payload.db & { pool: Pool }).pool,
      cipher,
      {
        siteId,
        actorId: String(user?.id ?? ''),
        authorize: (id, access) => authorizeProviderSite(payload, user, id, access),
      },
    )
    let canManage = false
    try {
      await authorizeProviderSite(payload, user, siteId, 'manage')
      canManage = true
    } catch (e) {
      if (!(e instanceof StockConnectionDenied)) throw e
    }
    return json({
      connections: await store.list(),
      canManage,
      encryptionConfigured: configured,
      origin: origin && validMapOrigin(origin) ? origin : null,
      verificationAvailable: false,
      providerStatus: 'NOT VERIFIED — real provider setup and approved verification required.',
    })
  } catch (e) {
    return e instanceof StockConnectionDenied
      ? denied()
      : json({ error: 'Location connections unavailable.' }, 503)
  }
}
export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config })
    if (!(await samePublicOrigin(payload, request, true))) return denied()
    const { user } = await payload.auth({ headers: request.headers })
    const body = await readBoundedJson(request, 4096).catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return json({ error: 'Invalid location configuration.' }, 400)
    const input = body as Record<string, unknown>
    if (!isConnectionId(input.siteId)) return denied()
    const siteId = input.siteId
    await authorizeProviderSite(payload, user, siteId, 'manage')
    const { configured, cipher } = extensionCredentialBoundary()
    const store = new MapConnectionStore(
      (payload.db as typeof payload.db & { pool: Pool }).pool,
      cipher,
      {
        siteId,
        actorId: String(user?.id ?? ''),
        authorize: (id, access) => authorizeProviderSite(payload, user, id, access),
      },
    )
    if (input.action === 'disconnect' && isConnectionId(input.connectionId))
      return json({ connection: await store.disconnect(input.connectionId) })
    if (
      input.action !== 'configure' ||
      typeof input.publicKey !== 'string' ||
      input.restrictionsConfirmed !== true
    )
      return json({ error: 'Confirm a site-restricted Maps Embed display key.' }, 400)
    if (!configured)
      return json({ error: 'Installation credential encryption is not configured.' }, 503)
    const origin = (await resolveSiteSettings(payload, { includeTheme: false }))
      .canonicalOriginsBySite[siteId]
    if (!origin || !validMapOrigin(origin))
      return json({ error: 'Configure this site’s own canonical public HTTPS origin first.' }, 400)
    if (!/^AIza[A-Za-z0-9_-]{30,50}$/.test(input.publicKey))
      return json({ error: 'Invalid Maps display key.' }, 400)
    return json({
      connection: await store.configure({
        publicKey: input.publicKey,
        origin,
        restrictionsConfirmed: true,
      }),
      verificationAvailable: false,
    })
  } catch (e) {
    return e instanceof StockConnectionDenied
      ? denied()
      : json({ error: 'Location connection operation unavailable.' }, 503)
  }
}
