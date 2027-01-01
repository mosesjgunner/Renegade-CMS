/**
 * CARP-09/11 prep — fixture validation.
 *
 * Every reference under tests/fixtures/carp-0911-prep/ is re-derived
 * here from the actual production functions and compared. If a
 * production contract changes shape, this suite fails and the prep
 * fixtures must be regenerated (npx tsx
 * tests/fixtures/carp-0911-prep/generate.ts) with the change recorded
 * in docs/carp/evidence/CARP-09/PREP.md / CARP-11/PREP.md — the
 * fixtures are the frozen seam CARP-09 and CARP-11 build against.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'

import { graphicTemplatePresets } from '../../src/modules/graphics/contracts'
import { graphicOverlaySvg } from '../../src/modules/graphics/render'
import { assertGraphicDocument, type GraphicDocument } from '../../src/modules/media/contracts'
import {
  computePeaksFromPcm,
  generatePeaksForBytes,
  type WaveformPeaksData,
} from '../../src/modules/media/peaks'
import { MAX_IMAGE_PIXELS } from '../../src/modules/media/storage'
import {
  planMediaAdaptation,
  validateMediaForNetwork,
  type MediaAdaptationPlan,
  type MediaAssetMetadata,
} from '../../src/modules/social/media-pipeline'
import { materializeBinaryFixtures } from '../fixtures/carp-0911-prep/decode'
import type { SocialNetwork } from '../../src/modules/social/contracts'

const fixtureDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/carp-0911-prep',
)
const readFixture = (relative: string): Promise<Buffer> => readFile(path.join(fixtureDir, relative))
const readJson = async <T>(relative: string): Promise<T> =>
  JSON.parse((await readFixture(relative)).toString('utf8')) as T
const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`

/* ------------------------------------------------------------------ */
/* Font-stack gate for the graphics reference render digest.           */
/*                                                                     */
/* The overlay SVG's <text font-family="sans-serif"                    */
/* font-weight="bold"> is rasterized by librsvg/pango against the      */
/* host's fontconfig resolution — host font files are the one render   */
/* input the pinned Sharp/libvips stack does not pin (RESULT.md §7).   */
/* The reference render records the producing host's resolution in     */
/* graphics/reference-render.json (fontStack). The exact byte-length   */
/* and sha256 assertions run only when this host resolves the same     */
/* family + style; on any other host they skip, with both fonts named  */
/* in the skipped test's name — never silently passed. Family + style  */
/* determine the glyphs; the resolved file path is recorded for        */
/* forensics but legitimately differs across distro layouts of the     */
/* same font, so it is not part of the gate. The structural render     */
/* assertions (format, dimensions, non-empty output) are not gated.    */
/*                                                                     */
/* Matthew's ruling for this delivery (RESULT.md §8): "Scope the font  */
/* assertion so the prep lands green." The formal CARP-09 lane still   */
/* owns ratifying the tolerance fallback vs a re-baseline              */
/* (CARP-09/PREP.md §3); this gate does not close that question.       */
/* ------------------------------------------------------------------ */

type FontResolution = { family: string; style: string; file: string }

const resolveHostFont = (): FontResolution | null => {
  try {
    const out = execFileSync(
      'fc-match',
      ['-f', '%{family}\n%{style}\n%{file}', 'sans-serif:bold'],
      {
        encoding: 'utf8',
      },
    )
    const [family, style, file] = out.trim().split('\n')
    return family ? { family, style: style ?? '', file: file ?? '' } : null
  } catch {
    return null
  }
}

const recordedFont =
  (
    JSON.parse(readFileSync(path.join(fixtureDir, 'graphics/reference-render.json'), 'utf8')) as {
      fontStack?: { resolvedByFontconfig?: FontResolution | null }
    }
  ).fontStack?.resolvedByFontconfig ?? null
const hostFont = resolveHostFont()
const fontStackMatches =
  recordedFont !== null &&
  hostFont !== null &&
  recordedFont.family === hostFont.family &&
  recordedFont.style === hostFont.style
const describeFont = (font: FontResolution | null): string =>
  font ? `"${font.family}" (${font.style})` : 'unresolvable (fc-match unavailable)'

// The two binary fixtures are committed base64-encoded for transport
// (see tests/fixtures/carp-0911-prep/README.md); materialize the raw
// bytes before any test reads them. The decoded bytes are pinned by
// the manifest.json digests the first test below verifies.
beforeAll(async () => {
  await materializeBinaryFixtures()
})

describe('CARP-09/11 prep fixtures — manifest self-consistency', () => {
  it('every fixture file matches the digest recorded in manifest.json', async () => {
    const manifest = await readJson<{
      fixtures: Record<string, { bytes: number; sha256: string }>
    }>('manifest.json')
    for (const [relative, entry] of Object.entries(manifest.fixtures)) {
      const bytes = await readFixture(relative)
      expect(bytes.byteLength, relative).toBe(entry.bytes)
      expect(sha256(bytes), relative).toBe(entry.sha256)
    }
  })
})

describe('CARP-09 prep fixtures — graphics', () => {
  it('the fixture document is valid under the hardened contract and its revision re-derives exactly as createGraphicDerivative derives it', async () => {
    const { document, derivativeRecipe, template, preset } = await readJson<{
      document: GraphicDocument
      derivativeRecipe: {
        version: 1
        template: string
        canvas: { width: number; height: number }
        text: string
        brandKitId: string | null
        layoutVariant: string
      }
      template: keyof typeof graphicTemplatePresets
      preset: string
    }>('graphics/document.json')
    expect(() => assertGraphicDocument(document)).not.toThrow()
    const spec = graphicTemplatePresets[template]
    expect(preset).toBe(spec.preset)
    expect(derivativeRecipe.canvas).toEqual({ width: spec.width, height: spec.height })
    const revision = `sha256:${createHash('sha256')
      .update(JSON.stringify({ asset: document.sourceMediaAssetId, recipe: derivativeRecipe }))
      .digest('hex')}`
    expect(document.sourceRevision).toBe(revision)
  })

  it('the committed overlay is byte-identical to graphicOverlaySvg for the fixture recipe', async () => {
    const { derivativeRecipe } = await readJson<{
      derivativeRecipe: { canvas: { width: number; height: number }; text: string }
    }>('graphics/document.json')
    const expected = graphicOverlaySvg({
      width: derivativeRecipe.canvas.width,
      height: derivativeRecipe.canvas.height,
      text: derivativeRecipe.text,
    })
    const committed = await readFixture('graphics/overlay.svg')
    expect(committed.equals(expected)).toBe(true)
  })

  // The exact composition renderGraphicDerivative runs today (resize
  // cover -> composite overlay -> PNG), minus the Payload/storage
  // persistence around it — shared by the structural test and the
  // font-gated digest test below.
  const renderComposition = async () => {
    const { derivativeRecipe } = await readJson<{
      derivativeRecipe: { canvas: { width: number; height: number }; text: string }
    }>('graphics/document.json')
    const source = await readFixture('graphics/source.png')
    const overlay = graphicOverlaySvg({
      width: derivativeRecipe.canvas.width,
      height: derivativeRecipe.canvas.height,
      text: derivativeRecipe.text,
    })
    return sharp(source, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS })
      .timeout({ seconds: 30 })
      .resize(derivativeRecipe.canvas.width, derivativeRecipe.canvas.height, { fit: 'cover' })
      .composite([{ input: overlay }])
      .png()
      .toBuffer({ resolveWithObject: true })
  }

  it('the server render composition over the source fixture produces the reference format, canvas and a non-empty PNG', async () => {
    const reference = await readJson<{
      format: string
      width: number
      height: number
      maxImagePixels: number
    }>('graphics/reference-render.json')
    expect(reference.maxImagePixels).toBe(MAX_IMAGE_PIXELS)
    const rendered = await renderComposition()
    expect(rendered.info.format).toBe(reference.format)
    expect(rendered.info.width).toBe(reference.width)
    expect(rendered.info.height).toBe(reference.height)
    expect(rendered.data.byteLength).toBeGreaterThan(0)
  })

  // Exact byte-length + sha256 equality pins the producing host's
  // glyph rasterization, so it is scoped to hosts resolving the
  // recorded font stack (see the gate above). On a mismatch this test
  // reports as skipped with both fonts named; it never passes
  // silently and no tolerance is applied when it does run.
  it.skipIf(!fontStackMatches)(
    fontStackMatches
      ? 'the server render digest reproduces the reference byte-for-byte (host font stack matches the recorded one)'
      : `the server render digest reproduces the reference byte-for-byte — skipped: recorded font ${describeFont(recordedFont)} vs host font ${describeFont(hostFont)}`,
    async () => {
      const reference = await readJson<{
        bytes: number
        sha256: string
      }>('graphics/reference-render.json')
      const rendered = await renderComposition()
      expect(rendered.data.byteLength).toBe(reference.bytes)
      expect(sha256(rendered.data)).toBe(reference.sha256)
    },
  )
})

describe('CARP-09 prep fixtures — waveform peaks', () => {
  it('the pure reducer over the WAV fixture PCM reproduces the reference peaks exactly', async () => {
    const wav = await readFixture('waveform/source.wav')
    const reference = await readJson<WaveformPeaksData>('waveform/reference-peaks.json')
    expect(reference.sourceChecksum).toBe(sha256(wav))
    // Minimal WAV reader for the fixture's canonical 44-byte header.
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    const sampleRate = wav.readUInt32LE(24)
    const channels = wav.readUInt16LE(22)
    const bitsPerSample = wav.readUInt16LE(34)
    expect({ sampleRate, channels, bitsPerSample }).toEqual({
      sampleRate: 48000,
      channels: 1,
      bitsPerSample: 16,
    })
    const frames = (wav.length - 44) / 2
    const pcm = new Float32Array(frames)
    for (let i = 0; i < frames; i++) pcm[i] = wav.readInt16LE(44 + i * 2) / 32768
    const peaks = computePeaksFromPcm([pcm], sampleRate, reference.sourceChecksum)
    expect(peaks).toEqual(reference)
  })

  it('the real ffmpeg decode path produces the identical peaks for the WAV fixture', async () => {
    const wav = await readFixture('waveform/source.wav')
    const reference = await readJson<WaveformPeaksData>('waveform/reference-peaks.json')
    const peaks = await generatePeaksForBytes(wav)
    expect(peaks).toEqual(reference)
  })
})

describe('CARP-09 prep fixtures — social adaptation', () => {
  it('plan + validation for every case reproduce the committed references from the shipped rule dictionary', async () => {
    const cases =
      await readJson<{ id: string; network: SocialNetwork; asset: MediaAssetMetadata }[]>(
        'social/cases.json',
      )
    const references = await readJson<
      {
        caseId: string
        plan: MediaAdaptationPlan
        validation: { isValid: boolean; blockers: string[]; warnings: string[] }
      }[]
    >('social/reference-plans.json')
    expect(references.map((entry) => entry.caseId)).toEqual(cases.map((entry) => entry.id))
    for (const entry of cases) {
      const reference = references.find((candidate) => candidate.caseId === entry.id)
      expect(reference, entry.id).toBeDefined()
      expect(planMediaAdaptation(entry.asset, entry.network), entry.id).toEqual(reference?.plan)
      expect(validateMediaForNetwork(entry.asset, entry.network), entry.id).toEqual(
        reference?.validation,
      )
    }
  })
})
