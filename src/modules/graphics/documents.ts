/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-1 — Graphics Studio document readback + layer editing.
 *
 * `createGraphicDerivative` (service.ts) mints a document with one fixed
 * template layer; until now nothing read a document back for editing and
 * nothing could change its layers. This module is that missing half:
 *
 *   getGraphicDocumentForUser — site-scoped readback for reopening a
 *     saved document (opens an edit-session, see below).
 *   updateGraphicDocumentLayers — replaces a document's layers after the
 *     hardened `assertGraphicDocument` validation, re-checks the source
 *     asset's rights under the same rules as creation, rebinds the
 *     source revision to the new layer set, appends a
 *     `graphic.layers-updated` history entry, and syncs the pending
 *     derivative's recipe text so a later render uses the edited words.
 *     If the derivative was already rendered, its stale output is
 *     detached and it returns to `pending` so a re-render reflects the
 *     edit instead of silently serving the old image.
 *   findGraphicDerivativeForDocument — the derivative a document's
 *     render/approve actions act on.
 *
 * Permissions follow the media services: the caller passes the
 * authenticated user and every operation runs `assertMediaPermission`
 * against the document's own site (read from the stored record, never
 * trusted from the client alone). A client-supplied site id that does
 * not match the document's site is refused.
 *
 * edit-sessions: the collection (title, document, status,
 * clientMutationId) fits a simple lifecycle with no schema changes —
 * readback opens (or reuses) an `active` session for the document and
 * a layer save marks it `committed`.
 */
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { assertGraphicDocument, type GraphicLayer } from '../media/contracts'
import { assertMediaPermission, mediaRightsIssue, type DamMetadata } from '../media/workflow'

type Doc = Record<string, any>

export class GraphicsDocumentError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const relationId = (value: unknown): string =>
  typeof value === 'string' ? value : String((value as { id?: string } | null)?.id ?? value ?? '')

async function loadGraphicDocument(payload: Payload, documentId: string): Promise<Doc> {
  const document = (await payload
    .findByID({
      collection: 'graphic-documents',
      id: documentId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as Doc | null
  if (!document) throw new GraphicsDocumentError('Graphic document not found.', 404)
  return document
}

async function loadSourceAsset(payload: Payload, sourceMediaId: string): Promise<Doc> {
  const asset = (await payload
    .findByID({
      collection: 'media-assets',
      id: sourceMediaId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as Doc | null
  if (!asset) throw new GraphicsDocumentError('Graphic source asset not found.', 404)
  return asset
}

/** Same rights rules as createGraphicDerivative, plus expiry/embargo. */
function assertSourceRights(asset: Doc) {
  const issue = mediaRightsIssue(asset as DamMetadata)
  if (issue) throw new GraphicsDocumentError(`Graphic source refused: ${issue}`, 409)
  if (asset.originalExportAllowed === false)
    throw new GraphicsDocumentError(
      'This asset is restricted and cannot be exported into a graphic derivative.',
      409,
    )
}

async function resolveScope(
  payload: Payload,
  user: Doc | null | undefined,
  document: Doc,
  requestedSiteId: string | undefined,
  permission: 'content.read' | 'content.edit',
): Promise<string> {
  const siteId = relationId(document.site)
  if (!siteId) throw new GraphicsDocumentError('Graphic document has no site scope.', 400)
  if (requestedSiteId && requestedSiteId !== siteId)
    throw new GraphicsDocumentError('Cross-site graphic access is not allowed.', 403)
  await assertMediaPermission(payload, user, { kind: 'site', siteId }, permission)
  return siteId
}

export async function findGraphicDerivativeForDocument(
  payload: Payload,
  documentId: string,
): Promise<Doc | null> {
  const result = (await payload.find({
    collection: 'media-derivatives',
    where: { document: { equals: documentId } },
    sort: '-createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: Doc[] }
  return result.docs[0] ?? null
}

async function findActiveEditSession(payload: Payload, documentId: string): Promise<Doc | null> {
  const result = (await payload.find({
    collection: 'edit-sessions',
    where: {
      and: [{ document: { equals: documentId } }, { status: { equals: 'active' } }],
    },
    sort: '-createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: Doc[] }
  return result.docs[0] ?? null
}

async function openEditSession(payload: Payload, document: Doc, actorId: string): Promise<Doc> {
  const existing = await findActiveEditSession(payload, String(document.id))
  if (existing) return existing
  return (await payload.create({
    collection: 'edit-sessions',
    data: {
      title: `Edit session — ${String(document.title ?? 'graphic')}`,
      document: String(document.id),
      status: 'active',
      clientMutationId: `open:${String(document.id)}:${actorId}`,
    },
    overrideAccess: true,
  } as never)) as Doc
}

async function commitEditSession(
  payload: Payload,
  document: Doc,
  actorId: string,
): Promise<Doc | null> {
  const mutationId = `save:${String(document.id)}:${actorId}:${new Date().toISOString()}`
  const active = await findActiveEditSession(payload, String(document.id))
  if (!active) {
    return (await payload.create({
      collection: 'edit-sessions',
      data: {
        title: `Edit session — ${String(document.title ?? 'graphic')}`,
        document: String(document.id),
        status: 'committed',
        clientMutationId: mutationId,
      },
      overrideAccess: true,
    } as never)) as Doc
  }
  return (await payload.update({
    collection: 'edit-sessions',
    id: String(active.id),
    data: { status: 'committed', clientMutationId: mutationId },
    overrideAccess: true,
  } as never)) as Doc
}

const firstTextValue = (layers: readonly GraphicLayer[]): string | undefined => {
  for (const layer of layers)
    for (const edit of layer.recipe.edits) if (edit.type === 'text') return edit.value
  return undefined
}

const presentDerivative = (derivative: Doc | null) =>
  derivative
    ? {
        id: String(derivative.id),
        status: String(derivative.status ?? 'pending'),
        preset: typeof derivative.preset === 'string' ? derivative.preset : null,
        recipe: (derivative.recipe ?? {}) as Record<string, unknown>,
        assetId: relationId(derivative.asset) || null,
      }
    : null

export const presentGraphicOutput = async (payload: Payload, derivative: Doc | null) => {
  const assetId = relationId(derivative?.asset)
  if (!assetId) return null
  const asset = (await payload
    .findByID({ collection: 'media-assets', id: assetId, depth: 0, overrideAccess: true } as never)
    .catch(() => null)) as Doc | null
  if (!asset) return null
  return {
    id: String(asset.id),
    width: typeof asset.width === 'number' ? asset.width : null,
    height: typeof asset.height === 'number' ? asset.height : null,
    checksum: typeof asset.checksum === 'string' ? asset.checksum : null,
    mimeType: typeof asset.mimeType === 'string' ? asset.mimeType : null,
    sizeBytes: typeof asset.sizeBytes === 'number' ? asset.sizeBytes : null,
    downloadUrl: `/media/${String(asset.id)}`,
  }
}

const presentDocument = (document: Doc, siteId: string) => ({
  id: String(document.id),
  title: String(document.title ?? ''),
  template: typeof document.template === 'string' ? document.template : null,
  siteId,
  sourceMediaId: relationId(document.sourceMedia),
  sourceRevision: String(document.sourceRevision ?? ''),
  layers: (Array.isArray(document.layers) ? document.layers : []) as GraphicLayer[],
  history: Array.isArray(document.history) ? document.history : [],
})

export async function getGraphicDocumentForUser(
  payload: Payload,
  user: Doc | null | undefined,
  input: { documentId: string; siteId?: string; actorId: string },
) {
  const document = await loadGraphicDocument(payload, input.documentId)
  const siteId = await resolveScope(payload, user, document, input.siteId, 'content.read')
  const derivative = await findGraphicDerivativeForDocument(payload, String(document.id))
  const editSession = await openEditSession(payload, document, input.actorId)
  return {
    document: presentDocument(document, siteId),
    derivative: presentDerivative(derivative),
    output: await presentGraphicOutput(payload, derivative),
    editSession: { id: String(editSession.id), status: String(editSession.status ?? 'active') },
  }
}

export async function updateGraphicDocumentLayers(
  payload: Payload,
  user: Doc | null | undefined,
  input: {
    documentId: string
    layers: readonly GraphicLayer[]
    siteId?: string
    actorId: string
  },
) {
  const document = await loadGraphicDocument(payload, input.documentId)
  const siteId = await resolveScope(payload, user, document, input.siteId, 'content.edit')
  const sourceMediaId = relationId(document.sourceMedia)
  const source = await loadSourceAsset(payload, sourceMediaId)
  if (relationId(source.site) !== siteId)
    throw new GraphicsDocumentError('Cross-site graphic access is not allowed.', 403)
  assertSourceRights(source)
  // Rebind the source revision to the edited layer set: the revision is
  // the immutable evidence of exactly which source + layers produced a
  // render, so a layer change must mint a new one.
  const sourceRevision = `sha256:${createHash('sha256')
    .update(JSON.stringify({ asset: sourceMediaId, layers: input.layers }))
    .digest('hex')}`
  assertGraphicDocument({
    id: String(document.id),
    sourceMediaAssetId: sourceMediaId,
    sourceRevision,
    layers: input.layers,
  })
  const history = [
    ...(Array.isArray(document.history) ? document.history : []),
    {
      action: 'graphic.layers-updated',
      actorId: input.actorId,
      at: new Date().toISOString(),
      layerCount: input.layers.length,
    },
  ]
  const updated = (await payload.update({
    collection: 'graphic-documents',
    id: String(document.id),
    data: { layers: input.layers, sourceRevision, history },
    overrideAccess: true,
  } as never)) as Doc
  // Keep the derivative's render recipe in step with the edited text, and
  // detach a stale rendered output so a re-render reflects the edit.
  let derivative = await findGraphicDerivativeForDocument(payload, String(document.id))
  if (derivative) {
    const text = firstTextValue(input.layers)
    const recipe = (derivative.recipe ?? {}) as Record<string, unknown>
    const data: Record<string, unknown> = {}
    if (text !== undefined && recipe.text !== text) data.recipe = { ...recipe, text }
    if (relationId(derivative.asset)) {
      data.asset = null
      data.status = 'pending'
    }
    if (Object.keys(data).length)
      derivative = (await payload.update({
        collection: 'media-derivatives',
        id: String(derivative.id),
        data,
        overrideAccess: true,
      } as never)) as Doc
  }
  const editSession = await commitEditSession(payload, updated, input.actorId)
  return {
    document: presentDocument(updated, siteId),
    derivative: presentDerivative(derivative),
    output: await presentGraphicOutput(payload, derivative),
    editSession: editSession
      ? { id: String(editSession.id), status: String(editSession.status ?? 'committed') }
      : null,
  }
}

/**
 * Scope for a create call, derived from the source asset itself: the
 * asset's site is the scope, and the caller must hold edit permission
 * there. Client-supplied site ids are never trusted for creation.
 */
export async function resolveGraphicCreateScope(
  payload: Payload,
  user: Doc | null | undefined,
  sourceMediaId: string,
) {
  const asset = await loadSourceAsset(payload, sourceMediaId)
  const siteId = relationId(asset.site)
  if (!siteId) throw new GraphicsDocumentError('Graphic source asset has no site scope.', 400)
  await assertMediaPermission(payload, user, { kind: 'site', siteId }, 'content.edit')
  assertSourceRights(asset)
  return {
    site: siteId,
    publication: relationId(asset.publication) || null,
    space: relationId(asset.space) || null,
    owner: relationId(asset.owner) || null,
  }
}

/** Permission + site gate for render/approve acting on a document. */
export async function assertGraphicDocumentAccess(
  payload: Payload,
  user: Doc | null | undefined,
  input: { documentId: string; siteId?: string; permission: 'content.read' | 'content.edit' },
) {
  const document = await loadGraphicDocument(payload, input.documentId)
  const siteId = await resolveScope(payload, user, document, input.siteId, input.permission)
  return { document, siteId }
}
