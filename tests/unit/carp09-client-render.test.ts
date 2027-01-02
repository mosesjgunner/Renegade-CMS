/**
 * CARP-09 — browser Canvas graphic renderer.
 *
 * The Canvas renderer must implement the same recipe geometry as the
 * server's Sharp/SVG composition: same cover-fit, same band, same
 * wrapped lines at the same baselines, same font declaration. The
 * fake canvas records every draw call so the equivalence is asserted
 * operation by operation against `graphicRenderGeometry` and the SVG
 * overlay text. The executor is then driven through the frozen 05B
 * seam (`runBrowserWork`) to prove contract selection, journaling and
 * the unverified receipt.
 */
import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { resolveComputePolicy, type SelectionContext } from '../../src/modules/core/compute-policy'
import {
  MemoryWorkJournalStorage,
  WorkJournal,
} from '../../src/modules/creator-studio/carp/work-journal'
import {
  createGraphicClientExecutor,
  graphicRenderWorkSpec,
  renderGraphicRecipeOnCanvas,
  runGraphicBrowserRender,
  type GraphicCanvas,
  type GraphicCanvasDeps,
} from '../../src/modules/graphics/client-render'
import {
  graphicCanvasFont,
  graphicOverlaySvgText,
  graphicRenderGeometry,
} from '../../src/modules/graphics/recipe-render'

type DrawCall =
  | { op: 'drawImage'; dx: number; dy: number; dw: number; dh: number }
  | { op: 'fillRect'; x: number; y: number; width: number; height: number; fillStyle: string }
  | { op: 'fillText'; text: string; x: number; y: number; font: string; fillStyle: string }

const fakeDeps = (calls: DrawCall[]): GraphicCanvasDeps => ({
  createCanvas(width, height): GraphicCanvas {
    let fillStyle = ''
    let font = ''
    return {
      width,
      height,
      getContext: () => ({
        set fillStyle(value: string) {
          fillStyle = value
        },
        get fillStyle() {
          return fillStyle
        },
        set font(value: string) {
          font = value
        },
        get font() {
          return font
        },
        fillRect: (x, y, w, h) =>
          calls.push({ op: 'fillRect', x, y, width: w, height: h, fillStyle }),
        fillText: (text, x, y) => calls.push({ op: 'fillText', text, x, y, font, fillStyle }),
        drawImage: (_image, dx, dy, dw, dh) => calls.push({ op: 'drawImage', dx, dy, dw, dh }),
      }),
      toBlob: (callback) => callback(new Blob([new Uint8Array([137, 80, 78, 71])])),
    }
  },
  digest: async (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
})

const recipe = { canvas: { width: 1200, height: 630 }, text: 'CARP synthetic fixture graphic' }

describe('CARP-09 client render — geometry equivalence with the server composition', () => {
  it('draws cover-fit, band and lines exactly where the shared geometry puts them', async () => {
    const calls: DrawCall[] = []
    const output = await renderGraphicRecipeOnCanvas(fakeDeps(calls), {
      recipe,
      sourceImage: { width: 480, height: 270 },
    })
    const geometry = graphicRenderGeometry({ width: 1200, height: 630, text: recipe.text })

    // Cover-fit: scale = max(1200/480, 630/270) = 2.5 → 1200x675, centered.
    expect(calls[0]).toEqual({ op: 'drawImage', dx: 0, dy: -22.5, dw: 1200, dh: 675 })
    // Band: full width at bandTop with the SVG's 0.55 black.
    expect(calls[1]).toEqual({
      op: 'fillRect',
      x: 0,
      y: geometry.bandTop,
      width: 1200,
      height: geometry.bandHeight,
      fillStyle: 'rgba(0, 0, 0, 0.55)',
    })
    // Lines: same wrap, same baselines, same font declaration.
    const textCalls = calls.filter((call) => call.op === 'fillText') as Extract<
      DrawCall,
      { op: 'fillText' }
    >[]
    expect(textCalls.map((call) => call.text)).toEqual(geometry.lines)
    textCalls.forEach((call, index) => {
      expect(call.x).toBe(60)
      expect(call.y).toBe(geometry.firstBaseline + index * geometry.lineHeight)
      expect(call.font).toBe(graphicCanvasFont(geometry.fontSize))
      expect(call.fillStyle).toBe('#ffffff')
    })
    expect(output.width).toBe(1200)
    expect(output.height).toBe(630)
    expect(output.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('the SVG overlay and the canvas plan describe the same band and baselines', () => {
    const geometry = graphicRenderGeometry({ width: 1200, height: 630, text: recipe.text })
    const svg = graphicOverlaySvgText({ width: 1200, height: 630, text: recipe.text })
    expect(svg).toContain(
      `<rect x="0" y="${geometry.bandTop}" width="1200" height="${geometry.bandHeight}" fill="#000000" fill-opacity="0.55"/>`,
    )
    expect(svg).toContain(`font-size="${geometry.fontSize}"`)
    expect(svg).toContain(`y="${geometry.firstBaseline}"`)
    for (const line of geometry.lines) expect(svg).toContain(line.replace(/&/g, '&amp;'))
  })

  it('refuses a source image with no dimensions', async () => {
    await expect(
      renderGraphicRecipeOnCanvas(fakeDeps([]), {
        recipe,
        sourceImage: { width: 0, height: 0 },
      }),
    ).rejects.toThrow(/no dimensions/)
  })
})

describe('CARP-09 client render — through the frozen 05B seam', () => {
  const spec = graphicRenderWorkSpec({
    siteId: 'site-1',
    derivativeId: 'derivative-1',
    sourceDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    sourceBytes: 115_447,
    recipe: { version: 1, canvas: { width: 1200, height: 630 }, text: recipe.text },
    attemptId: 'attempt-1',
  })
  const context = (over: Partial<SelectionContext> = {}): SelectionContext => ({
    siteId: 'site-1',
    deploymentProfile: 'Standard',
    optedIn: true,
    client: {
      present: true,
      hasSource: true,
      capabilityHint: true,
      verifiedCompatible: true,
      authorized: true,
    },
    serverWorker: { present: true, healthy: true, admitted: true },
    serverEnabled: true,
    offline: false,
    ...over,
  })
  const policy = resolveComputePolicy({ version: 1, enabled: true, mode: 'client-preferred' })
  const now = () => '2027-01-01T18:30:00.000Z'

  it('runs the canvas executor only when the contract selects client, and journals it unverified', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const calls: DrawCall[] = []
    const outcome = await runGraphicBrowserRender({
      spec,
      policy,
      context: context(),
      journal,
      canvas: fakeDeps(calls),
      resolveSource: async () => ({ width: 480, height: 270 }),
      now,
    })
    expect(outcome.decision.executor).toBe('client')
    expect(outcome.clientResult?.bytes).toBe(4)
    expect(outcome.clientResult?.outputDigest).toMatch(/^sha256:/)
    // The seam never lets a client result call itself verified.
    expect(outcome.receipt.verification.status).toBe('unverified')
    expect(outcome.receipt.verification.provenance).toBe('client')
    expect(calls.some((call) => call.op === 'drawImage')).toBe(true)
  })

  it('does not run the executor when the contract selects the server queue', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const resolveSource = vi.fn(async () => ({ width: 480, height: 270 }))
    const outcome = await runGraphicBrowserRender({
      spec,
      policy,
      context: context({
        client: {
          present: false,
          hasSource: false,
          capabilityHint: false,
          verifiedCompatible: false,
          authorized: false,
        },
      }),
      journal,
      canvas: fakeDeps([]),
      resolveSource,
      now,
    })
    expect(outcome.decision.executor).toBe('server-queued')
    expect(outcome.clientResult).toBeUndefined()
    expect(resolveSource).not.toHaveBeenCalled()
  })

  it('the executor reads its recipe from the decision, not from ambient state', async () => {
    const executor = createGraphicClientExecutor({
      canvas: fakeDeps([]),
      resolveSource: async () => ({ width: 100, height: 100 }),
    })
    const decision = {
      normalizedRecipe: { canvas: { width: 800, height: 800 }, text: 'Square' },
    } as never
    const progress: string[] = []
    const result = await executor.execute(spec, decision, async (note) => {
      progress.push(note)
    })
    expect(result.measurements).toMatchObject({ width: 800, height: 800 })
    expect(progress).toContain('graphic-render-complete')
  })
})
