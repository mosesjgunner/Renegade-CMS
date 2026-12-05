import config from '@payload-config'
import { getPayload } from 'payload'
import { exportOperator, isRecordId, readSmallJson } from '@/modules/provenance/http'
import { issueContentManifest } from '@/modules/provenance/manifest'
import { signingKey } from '@/modules/provenance/signing'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const key = signingKey('content-manifest')
  if (!key) return Response.json({ error: 'Content signing is disabled.' }, { status: 503 })
  const body = await readSmallJson(request).catch(() => null)
  if (!isRecordId(body?.contentId))
    return Response.json({ error: 'Content ID required.' }, { status: 400 })
  const payload = await getPayload({ config })
  const operator = await exportOperator(payload, request, body.contentId).catch(() => null)
  if (!operator)
    return Response.json({ error: 'Administrator site access required.' }, { status: 403 })
  const id = await issueContentManifest(
    payload,
    body.contentId,
    operator.site,
    operator.issuer,
    key,
  )
  return id
    ? Response.json({ id, path: '/api/provenance/manifests/' + id })
    : Response.json({ error: 'A currently public article revision is required.' }, { status: 409 })
}
