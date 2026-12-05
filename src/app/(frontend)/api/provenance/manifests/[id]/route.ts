import config from '@payload-config'
import { getPayload } from 'payload'
import { isRecordId, siteIssuer } from '@/modules/provenance/http'
import { readContentManifest } from '@/modules/provenance/manifest'
import { publicSiteForHost } from '@/modules/public/site-scope'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  if (!isRecordId(id)) return Response.json({ error: 'Not found.' }, { status: 404 })
  const payload = await getPayload({ config })
  const site = await publicSiteForHost(payload, request.headers.get('host'))
  const issuer = site ? await siteIssuer(payload, site) : null
  const result = issuer ? await readContentManifest(payload, id, site, issuer) : null
  return result
    ? Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
    : Response.json(
        { error: 'Not found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      )
}
