import { NextResponse } from 'next/server'

import { graphicTemplatePresets, type GraphicTemplate } from '@/modules/graphics/contracts'
import { resolveGraphicCreateScope, GraphicsDocumentError } from '@/modules/graphics/documents'
import { createGraphicDerivative } from '@/modules/graphics/service'

import { graphicsContext, graphicsErrorResponse } from '../_shared'

export const runtime = 'nodejs'

/** Create a graphic document + pending derivative from a governed source asset. */
export async function POST(request: Request) {
  const gate = await graphicsContext(request)
  if ('response' in gate) return gate.response
  const { payload, user, actorId } = gate.context
  try {
    const body = (await request.json()) as Record<string, unknown>
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const text = typeof body.text === 'string' ? body.text : ''
    const sourceMediaId = typeof body.sourceMediaId === 'string' ? body.sourceMediaId : ''
    const template = body.template as GraphicTemplate
    if (!title) throw new GraphicsDocumentError('A graphic title is required.')
    if (!sourceMediaId) throw new GraphicsDocumentError('A source media asset id is required.')
    if (!template || !(template in graphicTemplatePresets))
      throw new GraphicsDocumentError('A known graphic template is required.')
    if (text.length > 2000) throw new GraphicsDocumentError('Graphic text is too long.')
    // Scope comes from the source asset itself; the service asserts the
    // caller's edit permission and the asset's rights for that site.
    const scope = await resolveGraphicCreateScope(payload, user, sourceMediaId)
    const { document, derivative } = await createGraphicDerivative(payload, {
      title,
      template,
      sourceMediaId,
      brandKitId: typeof body.brandKitId === 'string' ? body.brandKitId : null,
      text,
      actorId,
      scope: {
        site: scope.site,
        publication: scope.publication,
        space: scope.space,
        owner: scope.owner,
      },
    })
    return NextResponse.json(
      {
        document: {
          id: String(document.id),
          title: String(document.title ?? title),
          template,
          siteId: scope.site,
          sourceMediaId,
          sourceRevision: String(document.sourceRevision ?? ''),
          layers: Array.isArray(document.layers) ? document.layers : [],
        },
        derivative: { id: String(derivative.id), status: String(derivative.status ?? 'pending') },
      },
      { status: 201 },
    )
  } catch (error) {
    return graphicsErrorResponse(error)
  }
}
