import config from '@payload-config'
import { getPayload } from 'payload'
import { readCatalogManifest } from '@/modules/creator-catalog/intake'
import {
  assertCatalogImportAccess,
  CatalogError,
  stageCatalogImport,
} from '@/modules/creator-catalog/service'
import {
  privateHeaders,
  submissionActor,
  submissionError,
} from '@/modules/creator-studio/submission-http'

function catalogError(error: unknown) {
  if (error instanceof CatalogError && error.status === 403) {
    return Response.json(
      { error: 'A site owner or administrator can stage a catalog.' },
      { status: 403, headers: privateHeaders },
    )
  }
  return submissionError(error)
}

export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config })
    const actor = await submissionActor(payload, request)
    await assertCatalogImportAccess(payload, {
      siteId: actor.siteId,
      actorMemberId: actor.memberId,
    })
    return new Response(null, { status: 204, headers: privateHeaders })
  } catch (error) {
    return catalogError(error)
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config })
    const actor = await submissionActor(payload, request)
    const scopedActor = { siteId: actor.siteId, actorMemberId: actor.memberId }
    await assertCatalogImportAccess(payload, scopedActor)
    const manifest = await readCatalogManifest(request)
    const result = await stageCatalogImport(payload, { ...scopedActor, manifest })
    const { manifestChecksum, counts, series, items } = result.classification
    const classification = { manifestChecksum, counts, series, items }
    return Response.json(
      { runId: result.runId, replayed: result.replayed, classification },
      { status: result.replayed ? 200 : 201, headers: privateHeaders },
    )
  } catch (error) {
    return catalogError(error)
  }
}
