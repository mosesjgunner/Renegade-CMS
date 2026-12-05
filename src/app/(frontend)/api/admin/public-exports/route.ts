import config from '@payload-config'
import { getPayload } from 'payload'
import { localIpfsEndpoint } from '@/modules/provenance/config'
import { exportOperator, isRecordId, readSmallJson } from '@/modules/provenance/http'
import {
  approveRaster,
  listRasterExports,
  previewRaster,
  withdrawRaster,
} from '@/modules/provenance/ipfs/release'

export const runtime = 'nodejs'
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

export async function POST(request: Request) {
  const body = await readSmallJson(request).catch(() => null)
  if (!body || !isRecordId(body.contentId)) return reply({ error: 'Content ID required.' }, 400)
  const payload = await getPayload({ config })
  const operator = await exportOperator(payload, request, body.contentId).catch(() => null)
  if (!operator) return reply({ error: 'Administrator site access required.' }, 403)
  const scope = { ...operator, contentId: body.contentId }
  const node = process.env.RENEGADE_IPFS_NODE_ID
  const enabled = Boolean(localIpfsEndpoint() && node && /^[a-zA-Z0-9]{32,128}$/.test(node))
  try {
    if (body.action === 'list')
      return reply({ enabled, exports: await listRasterExports(payload, scope) })
    if (body.action === 'withdraw' && isRecordId(body.id))
      return reply({ receipt: await withdrawRaster(payload, body.id, scope) })
    if (!enabled || !node) return reply({ error: 'IPFS export is disabled.' }, 503)
    if (body.action === 'preview') {
      const preview = await previewRaster(payload, scope)
      return preview ? reply(preview) : reply({ error: 'No eligible public article image.' }, 409)
    }
    if (
      body.action === 'approve' &&
      body.acknowledgePermanentCopies === true &&
      typeof body.fingerprint === 'string' &&
      /^[a-f0-9]{64}$/.test(body.fingerprint)
    ) {
      const result = await approveRaster(payload, scope, body.fingerprint, node)
      return result
        ? reply(result)
        : reply({ error: 'Public snapshot changed. Preview it again.' }, 409)
    }
    return reply({ error: 'Invalid IPFS action.' }, 400)
  } catch {
    return reply(
      { error: 'IPFS status was not verified. Check the export list before retrying.' },
      503,
    )
  }
}
