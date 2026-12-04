import { NextResponse } from 'next/server'

import {
  getGraphicDocumentForUser,
  updateGraphicDocumentLayers,
  GraphicsDocumentError,
} from '@/modules/graphics/documents'
import type { GraphicLayer } from '@/modules/media/contracts'

import { graphicsContext, graphicsErrorResponse } from '../../_shared'

export const runtime = 'nodejs'

/** Reopen a saved graphic document: layers, derivative state, output, edit session. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await graphicsContext(request)
  if ('response' in gate) return gate.response
  const { payload, user, actorId } = gate.context
  try {
    const { id } = await params
    const siteId = new URL(request.url).searchParams.get('siteId') ?? undefined
    const result = await getGraphicDocumentForUser(payload, user, {
      documentId: id,
      siteId,
      actorId,
    })
    return NextResponse.json(result)
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}

/** Save edited layers back to the document (hardened validation in the service). */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await graphicsContext(request)
  if ('response' in gate) return gate.response
  const { payload, user, actorId } = gate.context
  try {
    const { id } = await params
    const body = (await request.json()) as Record<string, unknown>
    if (!Array.isArray(body.layers)) throw new GraphicsDocumentError('A layers array is required.')
    const result = await updateGraphicDocumentLayers(payload, user, {
      documentId: id,
      layers: body.layers as GraphicLayer[],
      siteId: typeof body.siteId === 'string' ? body.siteId : undefined,
      actorId,
    })
    return NextResponse.json(result)
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}
