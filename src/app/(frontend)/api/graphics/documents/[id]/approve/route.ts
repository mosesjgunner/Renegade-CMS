import { NextResponse } from 'next/server'

import {
  assertGraphicDocumentAccess,
  findGraphicDerivativeForDocument,
  presentGraphicOutput,
  GraphicsDocumentError,
} from '@/modules/graphics/documents'
import { approveGraphicDerivative } from '@/modules/graphics/render'

import { graphicsContext, graphicsErrorResponse } from '../../../_shared'

export const runtime = 'nodejs'

/** Approve a rendered derivative for publication (rights re-checked in the service). */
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
    const approved = await approveGraphicDerivative(payload, {
      derivativeId: String(derivative.id),
      actorId,
    })
    return NextResponse.json({
      derivative: {
        id: String(approved.derivative.id),
        status: String(approved.derivative.status ?? 'pending'),
      },
      output: await presentGraphicOutput(payload, approved.derivative as never),
      alreadyApproved: approved.alreadyApproved,
    })
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}
