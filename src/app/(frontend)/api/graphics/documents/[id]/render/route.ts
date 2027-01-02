import { NextResponse } from 'next/server'

import {
  assertGraphicDocumentAccess,
  findGraphicDerivativeForDocument,
  presentGraphicOutput,
  GraphicsDocumentError,
} from '@/modules/graphics/documents'
import { requestGraphicRender } from '@/modules/graphics/render'

import { graphicsContext, graphicsErrorResponse } from '../../../_shared'

export const runtime = 'nodejs'

/**
 * Render the document's derivative to a real media asset (rights
 * re-checked in the service). CARP-09: this route never runs an encode
 * itself beyond the flag-off legacy path — with
 * CARP_GRAPHICS_QUEUED_RENDER on, the request either enqueues the
 * server render (202) or attaches a verified browser render whose
 * bytes arrived through media intake.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await graphicsContext(request)
  if ('response' in gate) return gate.response
  const { payload, user, actorId } = gate.context
  try {
    const { id } = await params
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    await assertGraphicDocumentAccess(payload, user, {
      documentId: id,
      siteId: typeof body.siteId === 'string' ? body.siteId : undefined,
      permission: 'content.edit',
    })
    const derivative = await findGraphicDerivativeForDocument(payload, id)
    if (!derivative) throw new GraphicsDocumentError('Graphic derivative not found.', 404)
    const result = await requestGraphicRender(payload, {
      derivativeId: String(derivative.id),
      actorId,
      clientAssetId: typeof body.clientAssetId === 'string' ? body.clientAssetId : undefined,
    })
    if (result.outcome === 'queued') {
      return NextResponse.json(
        {
          derivative: {
            id: String(result.derivative.id),
            status: String(result.derivative.status ?? 'pending'),
            assetId: null,
          },
          output: null,
          queued: true,
          jobId: result.jobId,
        },
        { status: 202 },
      )
    }
    return NextResponse.json({
      derivative: {
        id: String(result.derivative.id),
        status: String(result.derivative.status ?? 'pending'),
        assetId: String(result.asset.id),
      },
      output: await presentGraphicOutput(payload, result.derivative as never),
      alreadyRendered: result.alreadyRendered,
      provenance: result.outcome === 'attached' ? 'client' : 'server',
    })
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}
