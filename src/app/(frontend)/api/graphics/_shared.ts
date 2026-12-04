import config from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { NextResponse } from 'next/server'

import { GraphicsDocumentError } from '@/modules/graphics/documents'
import { MediaWorkflowError } from '@/modules/media/workflow'
import { isRegisteredCollection } from '@/modules/public/registered-collections'

type Doc = Record<string, unknown>

export type GraphicsContext = { payload: Payload; user: Doc; actorId: string }

/**
 * Shared gate for every Graphics Studio route. Fails closed with a 404
 * when the media-studio module is off (its collections are not
 * registered), exactly like the commerce/community routes check
 * registration, and requires an authenticated user before any service
 * runs. Site scope and permissions are then asserted in the service
 * layer against the stored document/asset, never the client's word.
 */
export async function graphicsContext(
  request: Request,
): Promise<{ context: GraphicsContext } | { response: NextResponse }> {
  const payload = await getPayload({ config })
  if (
    !isRegisteredCollection(payload, 'graphic-documents') ||
    !isRegisteredCollection(payload, 'media-derivatives')
  )
    return {
      response: NextResponse.json(
        { error: 'Graphics Studio is not enabled on this install.' },
        { status: 404 },
      ),
    }
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user)
    return {
      response: NextResponse.json({ error: 'Authentication is required.' }, { status: 401 }),
    }
  const user = auth.user as unknown as Doc
  const member = user.member as { id?: unknown } | string | undefined
  const actorId = String(
    (typeof member === 'object' && member ? member.id : member) ?? user.id ?? '',
  )
  return { context: { payload, user, actorId } }
}

export function graphicsErrorResponse(error: unknown) {
  const status =
    error instanceof GraphicsDocumentError || error instanceof MediaWorkflowError
      ? error.status
      : 400
  return NextResponse.json(
    { error: error instanceof Error ? error.message : 'Graphics Studio request failed.' },
    { status },
  )
}
