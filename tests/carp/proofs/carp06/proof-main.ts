/**
 * CARP-06 browser proof — page side.
 *
 * Runs the PRODUCTION CARP-06 modules (bundled from src/) on a real
 * browser: builds the qualified fixture timeline (two video clips +
 * one mono audio clip, 60 frames at 640×360), walks the full
 * orchestration — spec, CARP-01 decision, timeline executor
 * (WebCodecs AVC + AAC, in-repo MP4 muxer), OPFS work journal — and
 * then repeats the run with an explicit upload choice against an
 * in-page stub of the CARP-04 intake contract (the stub is a fetch
 * fake; server-side verified finalize against the real app is NOT
 * part of this proof and the receipt says so).
 *
 * Results land on `window.__carp06` for the runner; the exported MP4
 * is exposed as a blob URL for ffprobe verification.
 */
import {
  resolveComputePolicy,
  type SelectionContext,
} from '../../../../src/modules/core/compute-policy'
import { IntakeUploadClient } from '../../../../src/modules/creator-studio/carp/intake-upload'
import { SyntheticTimelineProvider } from '../../../../src/modules/creator-studio/carp/timeline-executor'
import { runVideoExport } from '../../../../src/modules/creator-studio/carp/video-export-run'
import { OpfsWorkJournalStorage } from '../../../../src/modules/creator-studio/carp/work-journal-opfs'
import { WorkJournal } from '../../../../src/modules/creator-studio/carp/work-journal'
import type { Cfr30FramePlanSource } from '../../../../src/modules/creator-studio/video-project/canonical-frame-plan'

declare global {
  interface Window {
    __carp06?: { done: boolean; checks: Record<string, boolean>; detail: Record<string, unknown> }
    __carp06DownloadUrl?: string
  }
}

const date = '2026-12-31T00:00:00Z'
const documentFixture = {
  schema: 'renegade.videoProject',
  schemaVersion: 2,
  id: 'd4449b8e-b276-43ee-a221-2f12379319af',
  title: 'CARP-06 proof fixture',
  createdAt: date,
  updatedAt: date,
  revision: 3,
  activeSequenceId: 'main',
  media: [
    {
      mediaId: 'vid-a',
      assetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: 'video',
      durationFrames: 300,
    },
    {
      mediaId: 'vid-b',
      assetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      kind: 'video',
      durationFrames: 300,
    },
    {
      mediaId: 'aud-a',
      assetId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      kind: 'audio',
      durationFrames: 60,
    },
  ],
  sequences: [
    {
      id: 'main',
      name: 'Main',
      rate: { num: 30, den: 1 },
      width: 640,
      height: 360,
      durationFrames: 60,
      audioSampleRate: 48000,
      tracks: [
        {
          id: 'v1',
          kind: 'video',
          clips: [
            {
              id: 'clip-a',
              timelineStartFrame: 0,
              durationFrames: 30,
              mediaRef: { mediaId: 'vid-a', sourceInFrame: 10, sourceOutFrame: 40 },
            },
            {
              id: 'clip-b',
              timelineStartFrame: 30,
              durationFrames: 30,
              mediaRef: { mediaId: 'vid-b', sourceInFrame: 0, sourceOutFrame: 30 },
            },
          ],
        },
        {
          id: 'a1',
          kind: 'audio',
          clips: [
            {
              id: 'clip-s',
              timelineStartFrame: 0,
              durationFrames: 60,
              mediaRef: { mediaId: 'aud-a', sourceInFrame: 0, sourceOutFrame: 60 },
            },
          ],
        },
      ],
    },
  ],
  renderPresets: [
    {
      id: 'landscape',
      name: 'Landscape',
      container: 'mp4',
      width: 640,
      height: 360,
      rate: { num: 30, den: 1 },
    },
  ],
  history: {
    cursor: 0,
    versions: [{ revision: 3, hash: 'fixture', createdAt: date, snapshot: {} }],
  },
  metadata: {},
}

const sources = new Map<string, Cfr30FramePlanSource>([
  ['vid-a', { kind: 'picture', rate: { num: 30, den: 1 }, frameCount: 300, hasSound: false }],
  ['vid-b', { kind: 'picture', rate: { num: 30, den: 1 }, frameCount: 300, hasSound: false }],
  ['aud-a', { kind: 'sound', sampleRate: 48000, channelCount: 1, sampleCount: 96000 }],
])

const context: SelectionContext = {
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
}
const policy = resolveComputePolicy({ version: 1, enabled: true, mode: 'client-preferred' })

/** In-page stub of the CARP-04 intake routes (fetch fake). */
const stubIntakeFetch = () => {
  const received = new Map<number, Uint8Array>()
  let size = 0
  const json = (body: unknown, status = 200) => ({
    ok: status < 300,
    status,
    json: async () => body as Record<string, unknown>,
    text: async () => JSON.stringify(body),
  })
  return async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
  ) => {
    const method = init?.method ?? 'GET'
    if (url.endsWith('/api/media/sessions') && method === 'POST') {
      size = Number(JSON.parse(String(init?.body)).size)
      return json(
        {
          session: {
            id: 'sess-proof',
            chunkSize: 256 * 1024,
            state: 'open',
            receivedChunks: [],
            size,
          },
        },
        201,
      )
    }
    if (url.includes('/api/media/sessions/sess-proof')) {
      if (method === 'GET')
        return json({
          session: {
            id: 'sess-proof',
            chunkSize: 256 * 1024,
            state: 'open',
            receivedChunks: [...received.keys()],
            size,
          },
        })
      if (method === 'PATCH') {
        received.set(Number(init?.headers?.['x-upload-chunk-index']), init?.body as Uint8Array)
        return json({ receivedChunks: [...received.keys()] })
      }
      if (method === 'POST')
        return json({ asset: { id: 'asset-proof' }, url: '/media/asset-proof' })
    }
    return json({ error: 'not found' }, 404)
  }
}

async function main(): Promise<void> {
  const checks: Record<string, boolean> = {}
  const detail: Record<string, unknown> = {}
  try {
    const { journal } = await WorkJournal.open(new OpfsWorkJournalStorage())
    const base = {
      document: documentFixture,
      sources,
      siteId: 'site-1',
      projectId: 'project-1',
      revision: 'rev-3',
      sourceDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      sourceBytes: 4_800_000,
      policy,
      context,
      journal,
      provider: new SyntheticTimelineProvider(),
      now: () => new Date().toISOString(),
      currentRevision: async () => 'rev-3',
    }
    const local = await runVideoExport({ ...base, attemptId: 'proof-local' })
    checks.routeClient = local.route === 'client'
    checks.receiptUnverified = local.receipt?.verification.status === 'unverified'
    checks.artifactPresent = !!local.artifact
    const bytes = local.artifact?.bytes ?? new Uint8Array()
    checks.ftyp = String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp'
    detail.artifactBytes = bytes.byteLength
    detail.artifactDigest = local.artifact?.digest
    detail.measurements = local.receipt ? 'journaled' : 'missing'
    if (bytes.byteLength)
      window.__carp06DownloadUrl = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: 'video/mp4' }),
      )

    const uploaded = await runVideoExport({
      ...base,
      attemptId: 'proof-upload',
      upload: {
        client: new IntakeUploadClient(stubIntakeFetch() as never),
        filename: 'export.mp4',
      },
    })
    checks.uploadAsset = uploaded.upload?.assetId === 'asset-proof'
    checks.uploadDigestMatches = uploaded.artifact?.digest === local.artifact?.digest
  } catch (error) {
    detail.error = error instanceof Error ? error.message : String(error)
  }
  window.__carp06 = { done: true, checks, detail }
}

void main()
