/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-8(b) — clip-cutting proof top-up.
 *
 * pod13 already proves the preview excerpt (report-only), the
 * audiogram profile (ffprobe-verified) and a queued clip render
 * (report.durationSec only). What no test did: render the `clip`
 * profile from a LONGER source asset through renderProject and verify
 * the OUTPUT's duration with ffprobe. This test generates a 120 s
 * sine WAV locally with ffmpeg lavfi, stores it as a podcast-studio
 * track asset, renders a 15 s clip window (30 s → 45 s), and asserts
 * the rendered MP3 exists and ffprobe measures ≈15 s (±1.5 s).
 * All processing is local; no network.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { mediaStorage } from '../../src/modules/media/storage'
import { hasFfmpegBinaries } from '../helpers/ffmpeg-availability'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../src/modules/media/ffmpeg'
import { ensureClipIds, type EditEdl } from '../../src/modules/podcast-studio/edit/edl-engine'
import {
  appendProjectVersion,
  type EditProjectDoc,
} from '../../src/modules/podcast-studio/edit/project'
import { createEditProjectRecord } from '../../src/modules/podcast-studio/edit/projects-service'
import { storeTrackAsset } from '../../src/modules/podcast-studio/recording/finalize'
import { renderProject } from '../../src/modules/podcast-studio/render/render-service'

const execFileAsync = promisify(execFile)
const runId = randomUUID().slice(0, 8)
const SR = 48000

let payload: Payload
let site: any
let show: any
let tmpDir: string

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const assetBytes = async (assetId: string): Promise<Buffer> => {
  const asset: any = await payload.findByID({
    collection: 'media-assets',
    id: assetId,
    depth: 0,
    overrideAccess: true,
  } as never)
  let key = String(asset.storageLocation || '')
  if (asset.originalBlob) {
    const blob: any = await payload.findByID({
      collection: 'media-blobs',
      id: typeof asset.originalBlob === 'object' ? asset.originalBlob.id : asset.originalBlob,
      depth: 0,
      overrideAccess: true,
    } as never)
    if (blob?.storageKey) key = String(blob.storageKey)
  }
  const bytes = await mediaStorage(loadConfig()).get(key)
  expect(bytes).toBeTruthy()
  return Buffer.from(bytes!)
}

beforeAll(async () => {
  if (!hasFfmpegBinaries) return
  payload = await getPayload({ config })
  await seed(payload)
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'rc406-clip-'))
  const siteResult = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'demo-publication' } },
    limit: 1,
    overrideAccess: true,
  })
  site = siteResult.docs[0]
  expect(site).toBeTruthy()
  show = await payload.create({
    collection: 'podcast-shows',
    data: {
      site: site.id,
      title: `RC406 Clip Show ${runId}`,
      slug: `rc406-clip-show-${runId}`,
      description: 'RC4-06 clip-render proof show.',
      rssEnabled: true,
      feedVisibility: 'public',
      status: 'published',
      publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
      exportProfile: {
        filenameTemplate: '{episode-slug}',
        titleTemplate: '{show-title} — {episode-title}',
      },
    } as any,
    overrideAccess: true,
  })
})

afterAll(async () => {
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  await payload?.db.destroy?.()
})

describe.skipIf(!hasFfmpegBinaries)('RC4-06 clip render from a longer asset', () => {
  it('renders a 15 s clip window from a 120 s source and ffprobe verifies the output duration', async () => {
    // Locally generated 120 s source (ffmpeg lavfi sine, no network).
    const sourcePath = path.join(tmpDir, `long-${runId}.wav`)
    await execFileAsync(resolveFfmpegBinary(), [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=120',
      '-af',
      'volume=0.5',
      '-codec:a',
      'pcm_s16le',
      '-ar',
      String(SR),
      '-ac',
      '1',
      '-y',
      sourcePath,
    ])
    const sourceProbe = JSON.parse(
      execFileSync(resolveFfprobeBinary(), [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        sourcePath,
      ]).toString(),
    )
    expect(Number(sourceProbe.format.duration)).toBeGreaterThan(119)
    expect(Number(sourceProbe.format.duration)).toBeLessThan(121)

    const wavBytes = await readFile(sourcePath)
    const sourceAssetId = await storeTrackAsset(payload as never, loadConfig(), {
      siteId: String(site.id),
      showId: String(show.id),
      sessionId: `rc406-clip-${runId}`,
      trackId: 'long-tone',
      role: 'host',
      wavBytes,
      checksumSha256: sha256(wavBytes),
      durationSec: 120,
    })

    const edl: EditEdl = ensureClipIds({
      version: 1,
      sessionRate: SR,
      sources: [{ id: 'voice', mediaAssetId: sourceAssetId }],
      tracks: [
        {
          id: 'voice',
          gain: 1,
          clips: [{ sourceId: 'voice', sourceIn: 0, sourceOut: 120, timelineStart: 0 }],
        },
      ],
      chapters: [{ start: 0, title: 'Start' }],
      transcript: [],
    } as never)
    const doc: EditProjectDoc = appendProjectVersion(
      {
        version: 1,
        title: `RC406 Clip Project ${runId}`,
        recordingId: null,
        sessionId: null,
        episodeId: null,
        edl,
        versions: [],
      },
      'Initial',
      new Date().toISOString(),
    )
    const project = await createEditProjectRecord(payload as never, {
      siteId: String(site.id),
      showId: String(show.id),
      project: doc,
    })

    const result = await renderProject(payload as never, undefined, {
      projectId: String(project.id),
      profile: 'clip',
      range: { startSec: 30, durationSec: 15 },
    })
    expect(result.state).toBe('completed')
    expect(result.outputs.mp3?.mediaAssetId).toBeTruthy()

    const clipBytes = await assetBytes(result.outputs.mp3.mediaAssetId)
    expect(clipBytes.byteLength).toBeGreaterThan(10_000)
    const clipPath = path.join(tmpDir, `clip-${runId}.mp3`)
    await writeFile(clipPath, clipBytes)
    const probe = JSON.parse(
      execFileSync(resolveFfprobeBinary(), [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        clipPath,
      ]).toString(),
    )
    const duration = Number(probe.format.duration)
    expect(duration).toBeGreaterThanOrEqual(13.5)
    expect(duration).toBeLessThanOrEqual(16.5)
  }, 300_000)
})
