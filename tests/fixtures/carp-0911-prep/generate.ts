/**
 * CARP-09/11 prep — synthetic fixture generator.
 *
 * Deterministic: integer math only, no clocks, no randomness. Every
 * reference output below is produced by running the actual production
 * function it pins (graphicOverlaySvg, the Sharp composition in
 * graphics/render.ts, computePeaksFromPcm, planMediaAdaptation,
 * validateMediaForNetwork) — never hand-written expectations.
 *
 * Run from the repo root:
 *   npx tsx tests/fixtures/carp-0911-prep/generate.ts
 *
 * Re-running on the same tree must reproduce every committed fixture
 * byte-for-byte (manifest.json records the digests; the unit test
 * tests/unit/carp0911-prep-fixtures.test.ts re-derives the references
 * from the production functions and compares).
 *
 * Transport: the two binary fixtures (graphics/source.png,
 * waveform/source.wav) are committed base64-encoded (the .b64
 * companions written alongside them here; see decode.ts) because the
 * delivery route is text-only. The raw files are local materializations
 * and are gitignored. To materialize them from the committed encoded
 * forms without regenerating anything (the fresh-checkout bootstrap;
 * the validation suite also does this automatically in its setup):
 *   npx tsx tests/fixtures/carp-0911-prep/generate.ts --decode
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'

import { graphicTemplatePresets } from '../../../src/modules/graphics/contracts'
import { graphicOverlaySvg } from '../../../src/modules/graphics/render'
import { computePeaksFromPcm } from '../../../src/modules/media/peaks'
import { MAX_IMAGE_PIXELS } from '../../../src/modules/media/storage'
import {
  planMediaAdaptation,
  validateMediaForNetwork,
  type MediaAssetMetadata,
} from '../../../src/modules/social/media-pipeline'
import { encodeBase64, materializeBinaryFixtures } from './decode'
import type { SocialNetwork } from '../../../src/modules/social/contracts'

const here = path.dirname(fileURLToPath(import.meta.url))
const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const write = async (relative: string, bytes: Uint8Array | string): Promise<void> => {
  const target = path.join(here, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, bytes)
  console.log(
    `wrote ${relative} (${typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength} bytes)`,
  )
}
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/* ------------------------------------------------------------------ */
/* Graphics                                                            */
/* ------------------------------------------------------------------ */

const GRAPHIC_TEXT = 'CARP synthetic fixture graphic'
const GRAPHIC_TEMPLATE = 'og' as const
const SOURCE_ASSET_ID = 'carp-0911-prep-source-asset'
const DOCUMENT_ID = 'carp-0911-prep-graphic-document'

async function generateGraphics(): Promise<void> {
  const spec = graphicTemplatePresets[GRAPHIC_TEMPLATE]
  // Derivative recipe + document built exactly the way
  // createGraphicDerivative (graphics/service.ts) builds them.
  const recipe = {
    version: 1 as const,
    template: GRAPHIC_TEMPLATE,
    canvas: { width: spec.width, height: spec.height },
    text: GRAPHIC_TEXT,
    brandKitId: null,
    layoutVariant: `graphics.${GRAPHIC_TEMPLATE}.v1`,
  }
  const sourceRevision = `sha256:${createHash('sha256')
    .update(JSON.stringify({ asset: SOURCE_ASSET_ID, recipe }))
    .digest('hex')}`
  const layers = [
    {
      id: 'template',
      name: GRAPHIC_TEMPLATE,
      opacity: 1,
      recipe: {
        version: 1 as const,
        edits: [
          {
            type: 'text' as const,
            value: GRAPHIC_TEXT,
            x: 60,
            y: 60,
            font: 'Brand Sans',
            color: '#ffffff',
          },
        ],
      },
    },
  ]
  const document = { id: DOCUMENT_ID, sourceMediaAssetId: SOURCE_ASSET_ID, sourceRevision, layers }
  await write(
    'graphics/document.json',
    json({ document, derivativeRecipe: recipe, template: GRAPHIC_TEMPLATE, preset: spec.preset }),
  )

  // Deterministic synthetic source image: 480x270 RGB, horizontal
  // bands over a diagonal gradient, integer math only.
  const width = 480
  const height = 270
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const band = Math.floor(y / 54) % 3
      raw[i] = (x * 255) / width
      raw[i + 1] = band === 0 ? 180 : band === 1 ? 90 : 30
      raw[i + 2] = ((x + y) * 255) / (width + height)
    }
  }
  const sourcePng = await sharp(raw, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  await write('graphics/source.png', sourcePng)
  await write('graphics/source.png.b64', encodeBase64(sourcePng))

  // The overlay exactly as the server render builds it.
  const overlay = graphicOverlaySvg({ width: spec.width, height: spec.height, text: GRAPHIC_TEXT })
  await write('graphics/overlay.svg', overlay)

  // Reference render: the exact composition renderGraphicDerivative
  // runs today (resize cover -> composite overlay -> PNG), minus the
  // Payload/storage persistence around it.
  const rendered = await sharp(sourcePng, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS })
    .timeout({ seconds: 30 })
    .resize(spec.width, spec.height, { fit: 'cover' })
    .composite([{ input: overlay }])
    .png()
    .toBuffer({ resolveWithObject: true })
  // The overlay's <text> is rasterized by librsvg/pango against the
  // host's fontconfig resolution of the SVG's font request
  // (font-family="sans-serif", font-weight="bold" — see
  // graphicOverlaySvg). Host font files are the one render input the
  // pinned Sharp/libvips stack does not pin, so record what this host
  // resolved the request to: the digest below pins those glyphs, and
  // the validation suite gates its exact byte-length/sha256
  // assertions on the host resolving the same family + style (they
  // skip, with both fonts named, elsewhere — RESULT.md §8).
  let resolvedFont: { family: string; style: string; file: string } | null = null
  try {
    const match = execFileSync('fc-match', ['-f', '%{family}\n%{style}\n%{file}', 'sans-serif:bold'], {
      encoding: 'utf8',
    })
    const [family, style, file] = match.trim().split('\n')
    if (family) resolvedFont = { family, style: style ?? '', file: file ?? '' }
  } catch {
    resolvedFont = null
  }
  await write(
    'graphics/reference-render.json',
    json({
      canvas: { width: spec.width, height: spec.height },
      format: rendered.info.format,
      width: rendered.info.width,
      height: rendered.info.height,
      bytes: rendered.data.byteLength,
      sha256: sha256(rendered.data),
      maxImagePixels: MAX_IMAGE_PIXELS,
      fontStack: {
        request: { family: 'sans-serif', weight: 'bold' },
        resolvedByFontconfig: resolvedFont,
      },
      note: 'Digest pins the pinned-Sharp (libvips) toolchain in this tree and the host font stack recorded in fontStack. A future Sharp/libvips upgrade may legitimately change pixels; CARP-09 then re-baselines this file with the reason recorded, or falls back to the tolerance comparison designed in docs/carp/evidence/CARP-09/PREP.md.',
    }),
  )
}

/* ------------------------------------------------------------------ */
/* Waveform                                                            */
/* ------------------------------------------------------------------ */

const WAV_SAMPLE_RATE = 48000
const WAV_SECONDS = 2.5

function syntheticPcm(): Int16Array {
  const total = Math.floor(WAV_SAMPLE_RATE * WAV_SECONDS)
  const pcm = new Int16Array(total)
  for (let n = 0; n < total; n++) {
    const t = n / WAV_SAMPLE_RATE
    let value = 0
    if (t < 1) {
      value = 0.5 * Math.sin(2 * Math.PI * 440 * t)
    } else if (t < 1.5) {
      value = 0
    } else {
      value = 0.9 * Math.sin(2 * Math.PI * 880 * t)
      if (n % 4800 === 0) value = n % 9600 === 0 ? 0.99 : -0.99
    }
    pcm[n] = Math.round(Math.max(-1, Math.min(1, value)) * 32767)
  }
  return pcm
}

function wavBytes(pcm: Int16Array): Buffer {
  const dataBytes = pcm.length * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(WAV_SAMPLE_RATE, 24)
  buffer.writeUInt32LE(WAV_SAMPLE_RATE * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < pcm.length; i++) buffer.writeInt16LE(pcm[i], 44 + i * 2)
  return buffer
}

async function generateWaveform(): Promise<void> {
  const pcm = syntheticPcm()
  const wav = wavBytes(pcm)
  await write('waveform/source.wav', wav)
  await write('waveform/source.wav.b64', encodeBase64(wav))
  const channel = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768
  const peaks = computePeaksFromPcm([channel], WAV_SAMPLE_RATE, sha256(wav))
  await write('waveform/reference-peaks.json', json(peaks))
}

/* ------------------------------------------------------------------ */
/* Social adaptation                                                   */
/* ------------------------------------------------------------------ */

type SocialCase = { id: string; network: SocialNetwork; asset: MediaAssetMetadata }

const SOCIAL_CASES: SocialCase[] = [
  {
    id: 'in-bounds-jpeg-bluesky',
    network: 'bluesky',
    asset: {
      id: 'carp-0911-social-1',
      fileName: 'landscape.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 400_000,
      width: 1200,
      height: 630,
      aspectRatio: 1200 / 630,
    },
  },
  {
    id: 'png-instagram-conversion',
    network: 'instagram',
    asset: {
      id: 'carp-0911-social-2',
      fileName: 'square.png',
      mimeType: 'image/png',
      fileSizeBytes: 2_000_000,
      width: 1080,
      height: 1080,
      aspectRatio: 1,
    },
  },
  {
    id: 'oversize-png-bluesky-blocker',
    network: 'bluesky',
    asset: {
      id: 'carp-0911-social-3',
      fileName: 'huge.png',
      mimeType: 'image/png',
      fileSizeBytes: 1_500_000,
      width: 2400,
      height: 1350,
      aspectRatio: 2400 / 1350,
    },
  },
  {
    id: 'vertical-video-tiktok',
    network: 'tiktok',
    asset: {
      id: 'carp-0911-social-4',
      fileName: 'vertical.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 20_000_000,
      width: 1080,
      height: 1920,
      aspectRatio: 1080 / 1920,
      durationSeconds: 60,
    },
  },
  {
    id: 'landscape-video-tiktok-resize',
    network: 'tiktok',
    asset: {
      id: 'carp-0911-social-5',
      fileName: 'landscape.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 12_000_000,
      width: 1920,
      height: 1080,
      aspectRatio: 1920 / 1080,
      durationSeconds: 30,
    },
  },
  {
    id: 'long-video-x-blocker',
    network: 'x',
    asset: {
      id: 'carp-0911-social-6',
      fileName: 'long.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 100_000_000,
      width: 1920,
      height: 1080,
      aspectRatio: 1920 / 1080,
      durationSeconds: 200,
    },
  },
  {
    id: 'webp-threads-conversion',
    network: 'threads',
    asset: {
      id: 'carp-0911-social-7',
      fileName: 'portrait.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 900_000,
      width: 1080,
      height: 1350,
      aspectRatio: 1080 / 1350,
    },
  },
  {
    id: 'portrait-pinterest-preferred',
    network: 'pinterest',
    asset: {
      id: 'carp-0911-social-8',
      fileName: 'pin.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 500_000,
      width: 1000,
      height: 1500,
      aspectRatio: 1000 / 1500,
    },
  },
]

async function generateSocial(): Promise<void> {
  await write('social/cases.json', json(SOCIAL_CASES))
  const references = SOCIAL_CASES.map((entry) => ({
    caseId: entry.id,
    plan: planMediaAdaptation(entry.asset, entry.network),
    validation: validateMediaForNetwork(entry.asset, entry.network),
  }))
  await write('social/reference-plans.json', json(references))
}

/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  if (process.argv.includes('--decode')) {
    // Fresh-checkout bootstrap: materialize the raw binary fixtures
    // from their committed base64 forms; regenerate nothing.
    await materializeBinaryFixtures(here)
    console.log('materialized binary fixtures from committed .b64 forms')
    return
  }
  await generateGraphics()
  await generateWaveform()
  await generateSocial()
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const fixturePaths = [
    'graphics/document.json',
    'graphics/source.png',
    'graphics/overlay.svg',
    'graphics/reference-render.json',
    'waveform/source.wav',
    'waveform/reference-peaks.json',
    'social/cases.json',
    'social/reference-plans.json',
  ]
  const { readFile } = await import('node:fs/promises')
  const fixtures: Record<string, { bytes: number; sha256: string }> = {}
  for (const relative of fixturePaths) {
    const bytes = await readFile(path.join(here, relative))
    fixtures[relative] = { bytes: bytes.byteLength, sha256: sha256(bytes) }
  }
  await write(
    'manifest.json',
    json({
      lane: 'CARP-09/11 prep',
      generatedFromSha: head,
      generator: 'tests/fixtures/carp-0911-prep/generate.ts',
      node: process.version,
      sharp: sharp.versions,
      fixtures,
    }),
  )
}

await main()
