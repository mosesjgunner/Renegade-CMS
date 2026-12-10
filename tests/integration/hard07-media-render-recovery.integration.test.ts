/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HARD-07 F7-2 (integration, rc415 style): a media worker killed
 * mid-render leaves the `podcast-render` payload job stranded at
 * `processing=true`. The reconciler wired into the media drain's
 * beforeRun (`recoverStalePodcastRenderJobs`, previously dead code)
 * must reset the claim with one attempt consumed; the next drain then
 * completes the render in place — exactly one render record and one
 * output asset set, no duplicates.
 */
import { createHash, randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { hasFfmpegBinaries } from '../helpers/ffmpeg-availability'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { seed } from '../../src/scripts/seed'
import { loadConfig } from '../../src/modules/core/config'
import {
  edlHash,
  ensureClipIds,
  type EditEdl,
} from '../../src/modules/podcast-studio/edit/edl-engine'
import {
  appendProjectVersion,
  type EditProjectDoc,
} from '../../src/modules/podcast-studio/edit/project'
import { createEditProjectRecord } from '../../src/modules/podcast-studio/edit/projects-service'
import { storeTrackAsset } from '../../src/modules/podcast-studio/recording/finalize'
import {
  queuePodcastRenderTask,
  recoverStalePodcastRenderJobs,
} from '../../src/modules/podcast-studio/render/render-service'
import { runQueueOnce } from '../../src/modules/operations/job-runner'

const SR = 48000
const runId = randomUUID().slice(0, 8)

let payload: Payload
let site: any
let show: any
let project: any
let projectEdl: EditEdl

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const wavBytes = (fn: (t: number) => number, seconds: number, channels = 1): Buffer => {
  const frames = SR * seconds
  const buf = Buffer.alloc(44 + frames * channels * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + frames * channels * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(SR, 24)
  buf.writeUInt32LE(SR * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(frames * channels * 2, 40)
  for (let i = 0; i < frames; i++) {
    const value = Math.round(32767 * fn(i / SR))
    for (let c = 0; c < channels; c++) buf.writeInt16LE(value, 44 + (i * channels + c) * 2)
  }
  return buf
}

const ageJobRow = async (jobId: string) => {
  const pool = (payload.db as any).pool as {
    query: (sql: string, values: unknown[]) => Promise<unknown>
  }
  await pool.query(
    `UPDATE payload_jobs SET updated_at = now() - interval '2 hours' WHERE id = $1`,
    [jobId],
  )
}

beforeAll(async () => {
  if (!hasFfmpegBinaries) return
  payload = await getPayload({ config })
  await seed(payload)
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
      title: `HARD-07 Show ${runId}`,
      slug: `hard07-show-${runId}`,
      description: 'HARD-07 F7-2 integration fixture show.',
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

  const toneBytes = wavBytes((t) => 0.5 * Math.sin(2 * Math.PI * 330 * t), 6, 2)
  const assetId = await storeTrackAsset(payload as never, loadConfig(), {
    siteId: String(site.id),
    showId: String(show.id),
    sessionId: `hard07-${runId}`,
    trackId: 'host',
    role: 'host',
    wavBytes: toneBytes,
    checksumSha256: sha256(toneBytes),
    durationSec: 6,
  })
  const edl: EditEdl = ensureClipIds({
    version: 1,
    sessionRate: SR,
    sources: [{ id: 'voice', mediaAssetId: assetId }],
    tracks: [
      {
        id: 'voice',
        gain: 1,
        clips: [{ sourceId: 'voice', sourceIn: 0, sourceOut: 6, timelineStart: 0 }],
      },
    ],
    chapters: [{ start: 0, title: 'Start' }],
    transcript: [],
  } as never)
  const doc: EditProjectDoc = appendProjectVersion(
    {
      version: 1,
      title: `HARD-07 render recovery ${runId}`,
      recordingId: null,
      sessionId: null,
      episodeId: null,
      edl,
      versions: [],
    },
    'Initial',
    new Date().toISOString(),
  )
  project = await createEditProjectRecord(payload as never, {
    siteId: String(site.id),
    showId: String(show.id),
    project: doc,
  })
  projectEdl = edl
})

afterAll(async () => {
  if (payload?.db.destroy) await payload.db.destroy()
})

describe.skipIf(!hasFfmpegBinaries)('HARD-07 F7-2 media render stale-claim recovery', () => {
  it('a render job stranded by a killed worker completes after recovery with exactly one output asset set', async () => {
    const queued = await queuePodcastRenderTask(payload as never, {
      projectId: String(project.id),
      edlHash: edlHash(projectEdl),
      profile: 'master',
    })
    expect(queued.queued).toBe(true)

    // Corpse of the killed worker: claimed, never finished, hours old.
    await payload.update({
      collection: 'payload-jobs',
      id: queued.id,
      data: { processing: true } as never,
      overrideAccess: true,
    })
    await ageJobRow(queued.id)

    const recovered = await recoverStalePodcastRenderJobs(payload as never, 60_000)
    expect(recovered).toBeGreaterThanOrEqual(1)
    const reset: any = await payload.findByID({
      collection: 'payload-jobs',
      id: queued.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(reset.processing).toBe(false)
    expect(reset.totalTried).toBe(1)
    expect(reset.hasError).toBe(false)

    // The recovery backoff is ~1s; wait it out, then drain the media
    // queue the way the worker does (advisory-locked runQueueOnce).
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    await runQueueOnce(payload, {
      queue: 'media',
      limit: 2,
      sequential: true,
      where: { id: { equals: queued.id } },
      schedules: false,
    })

    const done: any = await payload.findByID({
      collection: 'payload-jobs',
      id: queued.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(done.hasError).toBe(false)
    expect(done.completedAt).toBeTruthy()

    const records = await payload.find({
      collection: 'podcast-renders' as never,
      where: { project: { equals: String(project.id) } },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(records.docs).toHaveLength(1)
    const record = records.docs[0] as any
    expect(record.state).toBe('completed')
    const outputEntries = Object.values(record.outputs ?? {}) as any[]
    expect(outputEntries).toHaveLength(4)
    expect(new Set(outputEntries.map((entry) => entry.mediaAssetId)).size).toBe(4)
  }, 370_000)
})
