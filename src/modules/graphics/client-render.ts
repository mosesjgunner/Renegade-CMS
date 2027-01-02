/**
 * CARP-09 — browser Canvas renderer for graphic derivatives.
 *
 * The client half of the graphics move: the recipe (canvas + text,
 * see `recipe-render.ts`) is rendered on the creator's own machine
 * with Canvas/OffscreenCanvas — cover-fit source image, lower-third
 * band, wrapped text — using the *same* geometry functions the
 * server's Sharp composition uses, so the two renderers implement one
 * contract. The produced PNG leaves the browser through the CARP-04
 * media intake (upload sessions) and is attached server-side by
 * `attachClientGraphicRender`, which verifies format + dimensions
 * before linking it: this module's output is a claim, the server's
 * verification is the fact.
 *
 * Execution goes through the frozen CARP-05B browser seam
 * (`runBrowserWork`): the CARP-01 contract decides where the work
 * runs, the journal records spec + decision + receipt, and a client
 * result is journaled `unverified` — never marked verified here.
 *
 * Canvas and digest are injected so the renderer is unit-testable
 * without a browser; `browserGraphicCanvasDeps()` wires the real
 * OffscreenCanvas / WebCrypto implementations.
 */

import {
  computeWorkFingerprint,
  type ResolvedComputePolicy,
  type SelectionContext,
  type WorkSpec,
} from '../core/compute-policy'
import {
  runBrowserWork,
  type BrowserWorkOutcome,
  type ClientExecutionResult,
  type ClientExecutor,
} from '../creator-studio/carp/browser-execution'
import type { WorkJournal } from '../creator-studio/carp/work-journal'
import { graphicCanvasFont, graphicRenderGeometry, parseGraphicRecipe } from './recipe-render'

export interface GraphicCanvasContext2D {
  fillStyle: string
  font: string
  fillRect(x: number, y: number, width: number, height: number): void
  fillText(text: string, x: number, y: number): void
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void
}

export interface GraphicCanvas {
  width: number
  height: number
  getContext(kind: '2d'): GraphicCanvasContext2D | null
  toBlob(callback: (blob: Blob | null) => void, type: string): void
}

export type GraphicImageSource = { width: number; height: number }

export interface GraphicCanvasDeps {
  createCanvas(width: number, height: number): GraphicCanvas
  /** Returns the `sha256:…` digest of the produced bytes. */
  digest(bytes: Uint8Array): Promise<string>
}

export type GraphicClientRenderOutput = {
  bytes: Uint8Array
  digest: string
  width: number
  height: number
}

/**
 * Renders one recipe onto an injected canvas. The draw sequence is
 * the recipe contract: cover-fit the source, paint the band at
 * `fill #000 @ 0.55`, then the wrapped lines in white bold at the
 * shared baselines — the Canvas transcription of `graphicOverlaySvg`.
 */
export async function renderGraphicRecipeOnCanvas(
  deps: GraphicCanvasDeps,
  input: {
    recipe: { canvas?: { width?: number; height?: number }; text?: string }
    sourceImage: GraphicImageSource
  },
): Promise<GraphicClientRenderOutput> {
  const recipe = parseGraphicRecipe(input.recipe)
  const geometry = graphicRenderGeometry(recipe)
  const canvas = deps.createCanvas(recipe.width, recipe.height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D context is unavailable for graphic render.')
  const source = input.sourceImage
  if (!(source.width > 0 && source.height > 0))
    throw new Error('Graphic source image has no dimensions to render.')
  // Cover-fit, centered — the Canvas transcription of Sharp's
  // resize(..., { fit: 'cover' }).
  const scale = Math.max(recipe.width / source.width, recipe.height / source.height)
  const drawnWidth = source.width * scale
  const drawnHeight = source.height * scale
  context.drawImage(
    source,
    (recipe.width - drawnWidth) / 2,
    (recipe.height - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  )
  context.fillStyle = 'rgba(0, 0, 0, 0.55)'
  context.fillRect(0, geometry.bandTop, recipe.width, geometry.bandHeight)
  context.font = graphicCanvasFont(geometry.fontSize)
  context.fillStyle = '#ffffff'
  geometry.lines.forEach((line, index) => {
    context.fillText(line, 60, geometry.firstBaseline + index * geometry.lineHeight)
  })
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((value) => resolve(value), 'image/png'),
  )
  if (!blob) throw new Error('Canvas graphic render produced no PNG output.')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return { bytes, digest: await deps.digest(bytes), width: recipe.width, height: recipe.height }
}

/** The WorkSpec for one graphic render, in the frozen CARP-01 shape. */
export function graphicRenderWorkSpec(input: {
  siteId: string
  derivativeId: string
  sourceDigest: string
  sourceBytes?: number
  recipe: { version?: number; canvas: { width: number; height: number }; text: string }
  attemptId: string
}): WorkSpec {
  return {
    specVersion: 1,
    operation: 'graphics.render',
    siteId: input.siteId,
    source: { digest: input.sourceDigest, bytes: input.sourceBytes },
    recipe: {
      id: input.derivativeId,
      version: input.recipe.version ?? 1,
      normalized: { canvas: input.recipe.canvas, text: input.recipe.text },
      outputProfile: 'graphic-png-v1',
    },
    attempt: { attemptId: input.attemptId },
  }
}

/**
 * The 05B-seam executor for graphic renders. The recipe travels in
 * the decision's normalized recipe (the frozen contract carries it
 * verbatim); the source image is resolved by the caller from the
 * editor's loaded source — never fetched speculatively here.
 */
export function createGraphicClientExecutor(deps: {
  canvas: GraphicCanvasDeps
  resolveSource(spec: WorkSpec): Promise<GraphicImageSource>
}): ClientExecutor {
  return {
    async execute(spec, decision, onProgress): Promise<ClientExecutionResult> {
      const normalized = decision.normalizedRecipe as {
        canvas?: { width?: number; height?: number }
        text?: string
      }
      await onProgress('graphic-source-resolve')
      const sourceImage = await deps.resolveSource(spec)
      await onProgress('graphic-render-start', {
        fingerprint: computeWorkFingerprint(spec),
      })
      const output = await renderGraphicRecipeOnCanvas(deps.canvas, {
        recipe: normalized,
        sourceImage,
      })
      await onProgress('graphic-render-complete', {
        width: output.width,
        height: output.height,
      })
      return {
        outputDigest: output.digest,
        bytes: output.bytes.byteLength,
        measurements: { width: output.width, height: output.height, executor: 'canvas-2d' },
      }
    },
  }
}

/**
 * Runs one graphic render through the frozen browser seam: contract
 * selection, journal, and — only when the contract selects `client` —
 * the Canvas executor above.
 */
export async function runGraphicBrowserRender(args: {
  spec: WorkSpec
  policy: ResolvedComputePolicy
  context: SelectionContext
  journal: WorkJournal
  canvas: GraphicCanvasDeps
  resolveSource(spec: WorkSpec): Promise<GraphicImageSource>
  now: () => string
}): Promise<BrowserWorkOutcome> {
  return runBrowserWork({
    spec: args.spec,
    policy: args.policy,
    context: args.context,
    journal: args.journal,
    executor: createGraphicClientExecutor({
      canvas: args.canvas,
      resolveSource: args.resolveSource,
    }),
    now: args.now,
  })
}

/** Real browser wiring: OffscreenCanvas (or a document canvas) + WebCrypto. */
export function browserGraphicCanvasDeps(): GraphicCanvasDeps {
  return {
    createCanvas(width, height) {
      const Offscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas as
        | (new (
            width: number,
            height: number,
          ) => {
            getContext(kind: '2d'): GraphicCanvasContext2D | null
            convertToBlob(options: { type: string }): Promise<Blob>
          })
        | undefined
      if (Offscreen) {
        const canvas = new Offscreen(width, height)
        return {
          width,
          height,
          getContext: (kind) => canvas.getContext(kind),
          toBlob: (callback, type) => {
            canvas.convertToBlob({ type }).then(callback, () => callback(null))
          },
        }
      }
      const element = document.createElement('canvas')
      element.width = width
      element.height = height
      return element as unknown as GraphicCanvas
    },
    async digest(bytes) {
      const hash = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
      const hex = [...new Uint8Array(hash)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
      return `sha256:${hex}`
    },
  }
}
