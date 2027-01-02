/**
 * CARP-09 — static boundary proofs.
 *
 * The headline guarantee of this lane is structural: with the queued
 * render flag on, no Sharp/FFmpeg encode can run inside the graphics
 * web request. These tests pin the structure that makes it true —
 * the render route delegates to `requestGraphicRender` and never
 * touches the encode entry point, the browser modules carry no Node
 * or native-media imports, and the queued path is a registered media
 * task behind guarded admission.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (relative: string) => readFile(path.join(root, relative), 'utf8')

describe('CARP-09 boundary — the web request performs no graphic encode', () => {
  it('the render route delegates to requestGraphicRender and never imports the encode entry point', async () => {
    const route = await read('src/app/(frontend)/api/graphics/documents/[id]/render/route.ts')
    expect(route).toContain('requestGraphicRender')
    expect(route).not.toContain('renderGraphicDerivative')
    expect(route).not.toContain('sharp')
  })

  it('the request entry point is the only route-facing render API, and the queue path uses guarded admission', async () => {
    const render = await read('src/modules/graphics/render.ts')
    expect(render).toContain('export async function requestGraphicRender')
    expect(render).toContain('queueJobGuarded')
    expect(render).toContain("task: 'graphic-render'")
    // The attach path verifies metadata only — it must never call the
    // Sharp pipeline verbs that encode.
    const attach = render.slice(render.indexOf('export async function attachClientGraphicRender'))
    expect(attach).toContain('.metadata()')
    expect(attach).not.toContain('.png()')
    expect(attach).not.toContain('.composite(')
  })

  it('the graphic-render task is registered with the media tasks and stale-claim recovery', async () => {
    const tasks = await read('src/modules/media/tasks.ts')
    expect(tasks).toContain("slug: 'graphic-render'")
    expect(tasks).toContain("{ taskSlug: 'graphic-render'")
    expect(tasks).toContain('renderGraphicDerivative')
  })
})

describe('CARP-09 boundary — browser modules stay browser-safe', () => {
  it('peaks-local, peaks-core, recipe-render and client-render import no Node builtins, sharp or ffmpeg', async () => {
    for (const file of [
      'src/modules/media/peaks-local.ts',
      'src/modules/media/peaks-core.ts',
      'src/modules/graphics/recipe-render.ts',
      'src/modules/graphics/client-render.ts',
      'src/modules/social/adaptation-preview.ts',
    ]) {
      const source = await read(file)
      expect(source, file).not.toMatch(/from 'node:/)
      expect(source, file).not.toContain('child_process')
      expect(source, file).not.toMatch(/from 'sharp'/)
      expect(source, file).not.toContain('resolveFfmpegBinary')
    }
  })

  it('peaks.ts re-exports the pure core instead of redefining the format', async () => {
    const peaks = await read('src/modules/media/peaks.ts')
    expect(peaks).toContain("from './peaks-core'")
    expect(peaks).toContain('computePeaksFromPcm')
    // The canonical writer is still the server module: peaks-local
    // must not write waveformPeaks anywhere.
    const local = await read('src/modules/media/peaks-local.ts')
    expect(local).not.toContain('waveformPeaks:')
    expect(local).not.toContain('payload.update')
  })
})
