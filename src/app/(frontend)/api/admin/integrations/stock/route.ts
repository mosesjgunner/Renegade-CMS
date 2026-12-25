import config from '@payload-config'
import { getPayload } from 'payload'
import type { Pool } from 'pg'
import { NextResponse } from 'next/server'
import { readBoundedJson } from '@/modules/core/external-boundary'
import {
  isConnectionId,
  stockConnectionAdmin,
  StockConnectionDenied,
} from '@/modules/extensions/provider-connection-admin'
import {
  createStockProbeAdapter,
  PostgresStockSearchCache,
} from '@/modules/media/stock-media-search'
import { stockMediaTransport } from '@/modules/media/stock-media-transport'
import { samePublicOrigin } from '@/modules/public/site-scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const denied = () => json({ error: 'Stock connection access denied.' }, 403)
const unavailable = () => json({ error: 'Stock connection storage unavailable.' }, 503)

export async function GET(request: Request) {
  try {
    const siteId = new URL(request.url).searchParams.get('siteId')
    if (!isConnectionId(siteId)) return denied()
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: request.headers })
    const admin = await stockConnectionAdmin(payload, user, siteId)
    return json({
      connections: await admin.store.list(),
      canManage: admin.canManage,
      encryptionConfigured: admin.encryptionConfigured,
      verificationAvailable: admin.encryptionConfigured && !!stockMediaTransport(),
    })
  } catch (error) {
    return error instanceof StockConnectionDenied ? denied() : unavailable()
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config })
    if (!(await samePublicOrigin(payload, request, true))) return denied()
    const { user } = await payload.auth({ headers: request.headers })
    if (!user) return denied()
    const body = await readBoundedJson(request, 4096).catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return json({ error: 'Invalid stock connection operation.' }, 400)
    const input = body as Record<string, unknown>
    if (!isConnectionId(input.siteId)) return denied()
    const admin = await stockConnectionAdmin(payload, user, input.siteId)
    if (!admin.canManage) return denied()
    if (input.action === 'configure') {
      if (!admin.encryptionConfigured)
        return json({ error: 'Installation credential encryption is not configured.' }, 503)
      if (
        !['stock.pexels', 'stock.pixabay'].includes(String(input.provider)) ||
        typeof input.apiKey !== 'string' ||
        !/^[A-Za-z0-9_-]{4,256}$/.test(input.apiKey)
      )
        return json({ error: 'Invalid stock provider or API key.' }, 400)
      const connection = await admin.store.configure(String(input.provider), input.apiKey)
      return json({ connection, verificationAvailable: !!stockMediaTransport() })
    }
    if (input.action === 'disconnect' && isConnectionId(input.connectionId)) {
      const existing = await admin.store.findConnection(input.siteId, input.connectionId)
      if (!existing) return denied()
      return json({ connection: await admin.store.disconnect(input.connectionId) })
    }
    if (input.action === 'test' && isConnectionId(input.connectionId)) {
      const transport = stockMediaTransport()
      if (!admin.encryptionConfigured || !transport)
        return json({ error: 'Stock provider verification is disabled on this install.' }, 503)
      const existing = await admin.store.findConnection(input.siteId, input.connectionId)
      if (!existing || !['stock.pexels', 'stock.pixabay'].includes(existing.providerKey))
        return denied()
      const provider = existing.providerKey === 'stock.pexels' ? 'pexels' : 'pixabay'
      const siteId = input.siteId
      const connectionId = input.connectionId
      const connection = await admin.store.testConnection(connectionId, (credential) =>
        createStockProbeAdapter({
          ...transport,
          provider,
          siteId,
          connectionId,
          credential,
          cache: new PostgresStockSearchCache(
            (payload.db as typeof payload.db & { pool: Pool }).pool,
          ),
        }),
      )
      return json({ connection, verificationAvailable: true })
    }
    return json({ error: 'Stock connection operation unavailable.' }, 400)
  } catch (error) {
    return error instanceof StockConnectionDenied ? denied() : unavailable()
  }
}
