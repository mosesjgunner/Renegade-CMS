import config from '@payload-config'
import { getPayload } from 'payload'
import { siteIssuer } from '@/modules/provenance/http'
import { historicalManifestKey } from '@/modules/provenance/manifest'
import { publicSiteForHost } from '@/modules/public/site-scope'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  if (!/^[a-f0-9]{64}$/.test(id)) return Response.json({ error: 'Not found.' }, { status: 404 })
  const payload = await getPayload({ config })
  const site = await publicSiteForHost(payload, request.headers.get('host'))
  const issuer = site ? await siteIssuer(payload, site) : null
  const key = issuer ? await historicalManifestKey(payload, issuer, id) : null
  return key
    ? Response.json({ issuer, key }, { headers: { 'Cache-Control': 'no-store' } })
    : Response.json(
        { error: 'Not found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      )
}
