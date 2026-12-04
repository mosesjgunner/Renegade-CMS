import { NextResponse } from 'next/server'

import {
  assertGraphicDocumentAccess,
  findGraphicDerivativeForDocument,
  presentGraphicOutput,
  GraphicsDocumentError,
} from '@/modules/graphics/documents'
import { renderGraphicDerivative } from '@/modules/graphics/render'

import { graphicsContext, graphicsErrorResponse } from '../../../_shared'

export const runtime = 'nodejs'

/** Render the document's derivative to a real media asset (rights re-checked in the service). */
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
    const rendered = await renderGraphicDerivative(payload, {
      derivativeId: String(derivative.id),
      actorId,
    })
    return NextResponse.json({
      derivative: {
        id: String(rendered.derivative.id),
        status: String(rendered.derivative.status ?? 'pending'),
        assetId: String(rendered.asset.id),
      },
      output: await presentGraphicOutput(payload, rendered.derivative as never),
      alreadyRendered: rendered.alreadyRendered,
    })
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}
