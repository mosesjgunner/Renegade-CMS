/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC3-18 — Graphics Studio render + approval path.
 *
 * `createGraphicDerivative` (service.ts) has always produced the design
 * side of a graphic: a graphic-document plus a media-derivative row in
 * `pending`. Nothing ever turned that recipe into bytes, so a graphic
 * could never actually be published. This module is the missing middle:
 *
 *   renderGraphicDerivative — composite the source asset with the
 *     recipe's text treatment via sharp, persist the result as a new
 *     media asset (kind `graphic`) and link it as the derivative's
 *     `asset`. The source asset is never modified. Rights are re-checked
 *     at render time: an asset whose rights lapsed since the derivative
 *     was created cannot be rendered.
 *   approveGraphicDerivative — the human approval boundary. Only a
 *     rendered derivative can be approved, and rights are re-checked
 *     again, so an approved graphic is always backed by a live licence.
 *
 * Both operations are idempotent: re-rendering a derivative that
 * already has an output returns the existing output, and re-approving
 * an approved derivative is a no-op.
 *
 * CARP-09 — the render leaves the web request. `renderGraphicDerivative`
 * above is now the queued worker's core (task slug `graphic-render`)
 * and the flag-off legacy path. `requestGraphicRender` is the web
 * path's only entry: with `CARP_GRAPHICS_QUEUED_RENDER` on it either
 * enqueues the server render (guarded admission, CARP-02) or attaches
 * a browser-rendered output that arrived through media intake, after
 * server-side format verification — the request itself never runs a
 * Sharp encode. Flag off restores the exact pre-CARP-09 behaviour
 * (in-request render), which is the rollback.
 */
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'
import sharp from 'sharp'

import { loadConfig } from '../core/config'
import { MAX_IMAGE_PIXELS, mediaObjectKey, mediaStorage } from '../media/storage'
import { recordMediaUsage } from '../media/usage'
import { mediaRightsIssue, type DamMetadata } from '../media/workflow'
import { queueJobGuarded } from '../operations/job-admission'
import { graphicOverlaySvgText, parseGraphicRecipe } from './recipe-render'

type Doc = Record<string, any>

const id = (value: unknown): string => String((value as { id?: string } | null)?.id ?? value ?? '')

/**
 * Pure overlay builder: a lower-third band with the recipe text.
 * CARP-09: the builder itself moved to `recipe-render.ts` (pure,
 * shared with the browser Canvas renderer); this Buffer form remains
 * the server/Sharp-facing export it has always been.
 */
export function graphicOverlaySvg(input: { width: number; height: number; text: string }): Buffer {
  return Buffer.from(graphicOverlaySvgText(input))
}

async function loadDerivative(payload: Payload, derivativeId: string): Promise<Doc> {
  const derivative = (await payload
    .findByID({
      collection: 'media-derivatives',
      id: derivativeId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as Doc | null
  if (!derivative) throw new Error('Graphic derivative not found.')
  return derivative
}

async function appendDocumentHistory(
  payload: Payload,
  documentId: string,
  entry: Doc,
): Promise<void> {
  const document = (await payload.findByID({
    collection: 'graphic-documents',
    id: documentId,
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  const history = Array.isArray(document.history) ? document.history : []
  await payload.update({
    collection: 'graphic-documents',
    id: documentId,
    data: { history: [...history, entry] },
    overrideAccess: true,
  } as never)
}

export async function renderGraphicDerivative(
  payload: Payload,
  input: { derivativeId: string; actorId: string },
) {
  const derivative = await loadDerivative(payload, input.derivativeId)
  if (derivative.status === 'superseded' || derivative.status === 'failed')
    throw new Error(`A ${String(derivative.status)} derivative cannot be rendered.`)
  if (id(derivative.asset)) {
    const existing = (await payload.findByID({
      collection: 'media-assets',
      id: id(derivative.asset),
      depth: 0,
      overrideAccess: true,
    } as never)) as Doc
    return { derivative, asset: existing, alreadyRendered: true as const }
  }
  const source = (await payload.findByID({
    collection: 'media-assets',
    id: id(derivative.sourceMedia),
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  const rightsIssue = mediaRightsIssue(source as DamMetadata)
  if (rightsIssue) throw new Error(`Graphic render refused: ${rightsIssue}`)
  const blob = (await payload.findByID({
    collection: 'media-blobs',
    id: id(source.originalBlob),
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  const config = loadConfig()
  const storage = mediaStorage(config)
  const sourceBytes = await storage.get(String(blob.storageKey))
  if (!sourceBytes) throw new Error('Source media bytes are unavailable for graphic render.')
  const { width, height, text } = parseGraphicRecipe(derivative.recipe)
  const rendered = await sharp(sourceBytes, {
    failOn: 'error',
    // PERF-10: this encode runs inside a request — bound the decoded
    // pixels and the wall clock like the worker pipelines.
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .timeout({ seconds: 30 })
    .resize(width, height, { fit: 'cover' })
    .composite([{ input: graphicOverlaySvg({ width, height, text }) }])
    .png()
    .toBuffer({ resolveWithObject: true })
  const bytes = new Uint8Array(rendered.data)
  const checksum = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  const siteId = id(source.site)
  // Persist the output as a first-class media asset, mirroring the
  // site-scoped blob dedup the upload path uses.
  const known = await payload
    .find({
      collection: 'media-blobs',
      where: {
        and: [{ site: { equals: siteId } }, { checksum: { equals: checksum } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => ({ docs: [] as Doc[] }))
  let outputBlob = (known.docs as unknown as Doc[])[0]
  if (!outputBlob) {
    const key = mediaObjectKey(siteId, 'png')
    await storage.put(key, bytes, 'image/png')
    outputBlob = (await payload.create({
      collection: 'media-blobs',
      overrideAccess: true,
      data: {
        site: siteId,
        publication: id(source.publication) || null,
        space: id(source.space) || null,
        checksum,
        storageKey: key,
        storageProvider: storage.provider,
        mimeType: 'image/png',
        sizeBytes: bytes.byteLength,
        state: 'ready',
      },
    } as never)) as Doc
  }
  const asset = (await payload.create({
    collection: 'media-assets',
    overrideAccess: true,
    data: {
      site: siteId,
      publication: id(source.publication) || null,
      space: id(source.space) || null,
      owner: null,
      title: String(derivative.title),
      kind: 'graphic',
      storageLocation: String(outputBlob.storageKey),
      storageProvider: storage.provider,
      originalBlob: outputBlob.id,
      originalFilename: `${String(derivative.title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 60)}.png`,
      mimeType: 'image/png',
      sizeBytes: bytes.byteLength,
      width: rendered.info.width,
      height: rendered.info.height,
      checksum,
      altText: text || null,
      retentionMode: 'permanent',
      retentionHold: 'none',
      removeFromDiscovery: false,
      processingState: 'ready',
      publicPolicy: 'published-use',
      customMetadata: {
        graphicDerivative: String(derivative.id),
        graphicDocument: id(derivative.document),
        sourceMedia: id(source.id),
      },
    },
  } as never)) as Doc
  const usageReferences = Array.isArray(derivative.usageReferences)
    ? derivative.usageReferences
    : []
  const updated = (await payload.update({
    collection: 'media-derivatives',
    id: String(derivative.id),
    data: {
      asset: String(asset.id),
      usageReferences: [
        ...usageReferences,
        { type: 'graphic-output', assetId: String(asset.id), at: new Date().toISOString() },
      ],
    },
    overrideAccess: true,
  } as never)) as Doc
  await appendDocumentHistory(payload, id(derivative.document), {
    action: 'graphic.rendered',
    actorId: input.actorId,
    at: new Date().toISOString(),
    derivativeId: String(derivative.id),
    assetId: String(asset.id),
  })
  await recordMediaUsage(payload, {
    site: siteId,
    media: String(asset.id),
    usedBy: { relationTo: 'graphic-documents', value: id(derivative.document) },
    usageKey: `graphic-output:${String(derivative.id)}`,
    targetType: 'media-derivative',
    targetId: String(derivative.id),
    purpose: 'cover',
    lifecycle: 'draft',
    approvedForPublic: false,
  })
  return { derivative: updated, asset, alreadyRendered: false as const }
}

export async function approveGraphicDerivative(
  payload: Payload,
  input: { derivativeId: string; actorId: string },
) {
  const derivative = await loadDerivative(payload, input.derivativeId)
  if (derivative.status === 'approved') return { derivative, alreadyApproved: true as const }
  if (!id(derivative.asset))
    throw new Error('Render the derivative before approving it for publication.')
  const source = (await payload.findByID({
    collection: 'media-assets',
    id: id(derivative.sourceMedia),
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  const rightsIssue = mediaRightsIssue(source as DamMetadata)
  if (rightsIssue) throw new Error(`Graphic approval refused: ${rightsIssue}`)
  const updated = (await payload.update({
    collection: 'media-derivatives',
    id: String(derivative.id),
    data: { status: 'approved' },
    overrideAccess: true,
  } as never)) as Doc
  await appendDocumentHistory(payload, id(derivative.document), {
    action: 'graphic.approved',
    actorId: input.actorId,
    at: new Date().toISOString(),
    derivativeId: String(derivative.id),
    assetId: id(derivative.asset),
  })
  await recordMediaUsage(payload, {
    site: id(source.site),
    media: id(derivative.asset),
    usedBy: { relationTo: 'graphic-documents', value: id(derivative.document) },
    usageKey: `graphic-output:${String(derivative.id)}`,
    targetType: 'media-derivative',
    targetId: String(derivative.id),
    purpose: 'cover',
    lifecycle: 'draft',
    approvedForPublic: true,
  })
  return { derivative: updated, alreadyApproved: false as const }
}

/* ------------------------------------------------------------------ */
/* CARP-09 — queued render + client-render attach                      */
/* ------------------------------------------------------------------ */

/**
 * Opt-in rollout (CARP-ADR-01: opt-in-first), following the CARP-03/04
 * env idiom: `CARP_GRAPHICS_QUEUED_RENDER=on`, default off. Off, the
 * render route keeps the exact pre-CARP-09 in-request behaviour.
 */
export function graphicQueuedRenderEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env.CARP_GRAPHICS_QUEUED_RENDER ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'on'
}

async function loadSourceAsset(payload: Payload, sourceMediaId: string): Promise<Doc> {
  const source = (await payload
    .findByID({
      collection: 'media-assets',
      id: sourceMediaId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as Doc | null
  if (!source) throw new Error('Graphic source asset not found.')
  return source
}

/**
 * The pre-flight both CARP-09 request paths share: the derivative must
 * be renderable and its source's rights must be live *now* (the queued
 * worker and the approval boundary re-check again — rights can lapse
 * between request and execution).
 */
async function loadRenderableDerivative(payload: Payload, derivativeId: string) {
  const derivative = await loadDerivative(payload, derivativeId)
  if (derivative.status === 'superseded' || derivative.status === 'failed')
    throw new Error(`A ${String(derivative.status)} derivative cannot be rendered.`)
  const source = await loadSourceAsset(payload, id(derivative.sourceMedia))
  const rightsIssue = mediaRightsIssue(source as DamMetadata)
  if (rightsIssue) throw new Error(`Graphic render refused: ${rightsIssue}`)
  return { derivative, source }
}

async function loadExistingOutput(payload: Payload, derivative: Doc) {
  const existing = (await payload.findByID({
    collection: 'media-assets',
    id: id(derivative.asset),
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  return existing
}

/**
 * Enqueues the server reference render (task `graphic-render`, queue
 * `media`) through the CARP-02 guarded admission. Idempotent at the
 * work level: an already-rendered derivative returns its output, and
 * guarded admission dedupes a still-pending identical enqueue.
 */
export async function queueGraphicRender(
  payload: Payload,
  input: { derivativeId: string; actorId: string },
) {
  const { derivative, source } = await loadRenderableDerivative(payload, input.derivativeId)
  if (id(derivative.asset)) {
    const asset = await loadExistingOutput(payload, derivative)
    return { derivative, asset, alreadyRendered: true as const, jobId: null as string | null }
  }
  const queued = (await queueJobGuarded(payload, {
    task: 'graphic-render',
    queue: 'media',
    input: {
      derivativeId: String(derivative.id),
      actorId: input.actorId,
      idempotencyKey: `graphic-render:${String(derivative.id)}`,
    },
  } as never)) as unknown as { id: string | number }
  return {
    derivative,
    asset: null as Doc | null,
    alreadyRendered: false as const,
    jobId: String(queued.id),
    siteId: id(source.site),
  }
}

/**
 * Attaches a browser-rendered graphic (produced by `client-render.ts`
 * and delivered through the CARP-04 media intake, so its bytes are
 * already stored once, content-addressed) as the derivative's output.
 *
 * The client's bytes are never trusted: the server verifies the
 * attached asset is a PNG whose dimensions exactly match the recipe
 * canvas (a bounded metadata read — no encode), that it belongs to
 * the source's site, and that the source's rights are live. A passing
 * asset is labelled user-authored and format-verified in its
 * provenance metadata; approval still re-checks rights afterwards,
 * exactly as for a server render. Verification failure refuses with
 * the named reason and links nothing.
 */
export async function attachClientGraphicRender(
  payload: Payload,
  input: { derivativeId: string; clientAssetId: string; actorId: string },
) {
  const { derivative, source } = await loadRenderableDerivative(payload, input.derivativeId)
  if (id(derivative.asset)) {
    const asset = await loadExistingOutput(payload, derivative)
    return { derivative, asset, alreadyRendered: true as const }
  }
  const candidate = (await payload
    .findByID({
      collection: 'media-assets',
      id: input.clientAssetId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as Doc | null
  if (!candidate) throw new Error('Client-rendered asset not found.')
  if (id(candidate.id) === id(source.id))
    throw new Error('Client render refused: the output cannot be the source asset itself.')
  if (id(candidate.site) !== id(source.site))
    throw new Error('Client render refused: the rendered asset belongs to another site.')
  if (String(candidate.mimeType) !== 'image/png')
    throw new Error(
      `Client render refused: expected an image/png output, got ${String(candidate.mimeType)}.`,
    )
  const blob = (await payload.findByID({
    collection: 'media-blobs',
    id: id(candidate.originalBlob),
    depth: 0,
    overrideAccess: true,
  } as never)) as Doc
  const config = loadConfig()
  const storage = mediaStorage(config)
  const bytes = await storage.get(String(blob.storageKey))
  if (!bytes) throw new Error('Client-rendered bytes are unavailable for verification.')
  // Bounded verification only: metadata of the produced PNG, never a
  // re-encode. A tampered or mis-sized client output stops here.
  const metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS })
    .metadata()
    .catch(() => null)
  const recipe = parseGraphicRecipe(derivative.recipe)
  if (!metadata || metadata.format !== 'png')
    throw new Error('Client render refused: the attached bytes are not a valid PNG.')
  if (metadata.width !== recipe.width || metadata.height !== recipe.height)
    throw new Error(
      `Client render refused: output is ${metadata.width ?? '?'}x${metadata.height ?? '?'} but the recipe canvas is ${recipe.width}x${recipe.height}.`,
    )
  const labelled = (await payload.update({
    collection: 'media-assets',
    id: String(candidate.id),
    data: {
      customMetadata: {
        ...((candidate.customMetadata as Record<string, unknown> | null) ?? {}),
        graphicDerivative: String(derivative.id),
        graphicDocument: id(derivative.document),
        sourceMedia: id(source.id),
        graphicRenderProvenance: 'client',
        graphicRenderVerification: 'format-verified',
      },
    },
    overrideAccess: true,
  } as never)) as Doc
  const usageReferences = Array.isArray(derivative.usageReferences)
    ? derivative.usageReferences
    : []
  const updated = (await payload.update({
    collection: 'media-derivatives',
    id: String(derivative.id),
    data: {
      asset: String(labelled.id),
      usageReferences: [
        ...usageReferences,
        { type: 'graphic-output', assetId: String(labelled.id), at: new Date().toISOString() },
      ],
    },
    overrideAccess: true,
  } as never)) as Doc
  await appendDocumentHistory(payload, id(derivative.document), {
    action: 'graphic.rendered',
    actorId: input.actorId,
    at: new Date().toISOString(),
    derivativeId: String(derivative.id),
    assetId: String(labelled.id),
    provenance: 'client',
    verification: 'format-verified',
  })
  await recordMediaUsage(payload, {
    site: id(source.site),
    media: String(labelled.id),
    usedBy: { relationTo: 'graphic-documents', value: id(derivative.document) },
    usageKey: `graphic-output:${String(derivative.id)}`,
    targetType: 'media-derivative',
    targetId: String(derivative.id),
    purpose: 'cover',
    lifecycle: 'draft',
    approvedForPublic: false,
  })
  return { derivative: updated, asset: labelled, alreadyRendered: false as const }
}

export type GraphicRenderRequestResult =
  | {
      outcome: 'rendered'
      derivative: Doc
      asset: Doc
      alreadyRendered: boolean
    }
  | {
      outcome: 'queued'
      derivative: Doc
      asset: null
      alreadyRendered: false
      jobId: string
    }
  | {
      outcome: 'attached'
      derivative: Doc
      asset: Doc
      alreadyRendered: boolean
    }

/**
 * The render route's single entry point. Flag off (default): the
 * legacy in-request server render, byte-for-byte the pre-CARP-09
 * behaviour. Flag on: no Sharp encode runs in the request — a
 * `clientAssetId` attaches a verified browser render, anything else
 * enqueues the server reference render for the worker.
 */
export async function requestGraphicRender(
  payload: Payload,
  input: { derivativeId: string; actorId: string; clientAssetId?: string },
): Promise<GraphicRenderRequestResult> {
  if (!graphicQueuedRenderEnabled()) {
    if (input.clientAssetId)
      throw new Error(
        'Client graphic renders are not enabled on this install (CARP_GRAPHICS_QUEUED_RENDER is off).',
      )
    const rendered = await renderGraphicDerivative(payload, input)
    return {
      outcome: 'rendered',
      derivative: rendered.derivative as Doc,
      asset: rendered.asset as Doc,
      alreadyRendered: rendered.alreadyRendered,
    }
  }
  if (input.clientAssetId) {
    const attached = await attachClientGraphicRender(payload, {
      derivativeId: input.derivativeId,
      clientAssetId: input.clientAssetId,
      actorId: input.actorId,
    })
    return {
      outcome: 'attached',
      derivative: attached.derivative,
      asset: attached.asset,
      alreadyRendered: attached.alreadyRendered,
    }
  }
  const queued = await queueGraphicRender(payload, input)
  if (queued.alreadyRendered) {
    return {
      outcome: 'rendered',
      derivative: queued.derivative,
      asset: queued.asset as Doc,
      alreadyRendered: true,
    }
  }
  return {
    outcome: 'queued',
    derivative: queued.derivative,
    asset: null,
    alreadyRendered: false,
    jobId: queued.jobId as string,
  }
}
