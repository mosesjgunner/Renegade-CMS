import { describe, expect, it, vi } from 'vitest'

import { resolveComputePolicy, type SelectionContext } from '../../src/modules/core/compute-policy'
import {
  IntakeUploadClient,
  IntakeUploadError,
  memoryIntakeSource,
} from '../../src/modules/creator-studio/carp/intake-upload'
import { Mp4Muxer } from '../../src/modules/creator-studio/carp/mp4-mux'
import { SyntheticTimelineProvider } from '../../src/modules/creator-studio/carp/timeline-executor'
import { runVideoExport } from '../../src/modules/creator-studio/carp/video-export-run'
import { buildVideoExportSpec } from '../../src/modules/creator-studio/carp/video-export-spec'
import {
  MemoryWorkJournalStorage,
  WorkJournal,
} from '../../src/modules/creator-studio/carp/work-journal'
import type { Cfr30FramePlanSource } from '../../src/modules/creator-studio/video-project/canonical-frame-plan'

// ---------------------------------------------------------------------------
// Fixtures: a 60-frame (2 s) 640×360 timeline, two video clips and one
// mono audio clip — the smallest CARP-06-qualified project.
// ---------------------------------------------------------------------------

const date = '2026-12-31T00:00:00Z'
const documentFixture = (over: Record<string, unknown> = {}) => ({
  schema: 'renegade.videoProject',
  schemaVersion: 2,
  id: 'd4449b8e-b276-43ee-a221-2f12379319af',
  title: 'CARP-06 fixture',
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
  ...over,
})

const sourcesFixture = (): ReadonlyMap<string, Cfr30FramePlanSource> =>
  new Map<string, Cfr30FramePlanSource>([
    ['vid-a', { kind: 'picture', rate: { num: 30, den: 1 }, frameCount: 300, hasSound: false }],
    ['vid-b', { kind: 'picture', rate: { num: 30, den: 1 }, frameCount: 300, hasSound: false }],
    ['aud-a', { kind: 'sound', sampleRate: 48000, channelCount: 1, sampleCount: 96000 }],
  ])

const specInput = (over: Record<string, unknown> = {}) => ({
  document: documentFixture(),
  sources: sourcesFixture(),
  siteId: 'site-1',
  projectId: 'project-1',
  revision: 'rev-3',
  sourceDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  sourceBytes: 4_800_000,
  attemptId: 'attempt-1',
  ...over,
})

describe('CARP-06 video export spec', () => {
  it('qualifies the fixture timeline and binds profile, plan digest and revision into the WorkSpec', () => {
    const built = buildVideoExportSpec(specInput())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.facts).toMatchObject({
      frames: 60,
      width: 640,
      height: 360,
      hasAudio: true,
      pictureLanes: 1,
    })
    expect(built.spec.operation).toBe('creator-studio.export')
    expect(built.spec.revision).toBe('rev-3')
    expect(built.spec.recipe.normalized).toMatchObject({
      profile: '720p30-avc-sdr',
      codec: 'avc1.640028',
      frames: 60,
    })
    expect(String(built.spec.recipe.normalized.planDigest)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes the plan digest when a clip moves (no stale-plan reuse)', () => {
    const base = buildVideoExportSpec(specInput())
    const moved = documentFixture()
    ;(moved.sequences[0].tracks[0].clips[1] as { timelineStartFrame: number }).timelineStartFrame =
      31
    ;(moved.sequences[0].tracks[0].clips[1] as { durationFrames: number }).durationFrames = 29
    ;(moved.sequences[0].tracks[0].clips[1].mediaRef as { sourceOutFrame: number }).sourceOutFrame =
      29
    const other = buildVideoExportSpec(specInput({ document: moved }))
    expect(base.ok && other.ok).toBe(true)
    if (base.ok && other.ok)
      expect(other.spec.recipe.normalized.planDigest).not.toBe(
        base.spec.recipe.normalized.planDigest,
      )
  })

  it('refuses a timeline with transitions (not a qualified semantic yet)', () => {
    const doc = documentFixture()
    ;(doc.sequences[0] as Record<string, unknown>).transitions = [
      {
        id: 't1',
        trackId: 'v1',
        leftClipId: 'clip-a',
        rightClipId: 'clip-b',
        transitionId: 'crossfade',
        durationFrames: 10,
      },
    ]
    const built = buildVideoExportSpec(specInput({ document: doc }))
    expect(built).toMatchObject({ ok: false, reason: 'sequence' })
  })

  it('refuses a timeline longer than the 30 s CARP-06 profile', () => {
    const doc = documentFixture()
    ;(doc.sequences[0] as { durationFrames: number }).durationFrames = 901
    const built = buildVideoExportSpec(specInput({ document: doc }))
    expect(built.ok).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// MP4 muxer: parse the box tree back and check the sample tables.
// ---------------------------------------------------------------------------

type Box = { type: string; start: number; size: number; children?: Box[] }
const parseBoxes = (bytes: Uint8Array, start: number, end: number): Box[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxes: Box[] = []
  let offset = start
  while (offset + 8 <= end) {
    let size = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    let header = 8
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8))
      header = 16
    }
    const children = ['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)
      ? parseBoxes(bytes, offset + header, offset + size)
      : undefined
    boxes.push({ type, start: offset, size, children })
    offset += size
  }
  return boxes
}
const findBox = (boxes: Box[] | undefined, type: string): Box | undefined =>
  boxes?.find((candidate) => candidate.type === type)

describe('CARP-06 MP4 muxer', () => {
  it('writes ftyp/mdat/moov with sample tables that match the samples', () => {
    const muxer = new Mp4Muxer(1_700_000_000_000)
    muxer.addVideoTrack({ width: 640, height: 360, avcC: new Uint8Array([1, 100, 0, 28, 0xff]) })
    muxer.addVideoSample({ data: new Uint8Array(100).fill(1), duration: 1000, keyframe: true })
    muxer.addVideoSample({ data: new Uint8Array(50).fill(2), duration: 1000, keyframe: false })
    muxer.addAudioTrack({ sampleRate: 48000, channels: 1, esds: new Uint8Array([0, 0, 0, 0]) })
    muxer.addAudioSample({ data: new Uint8Array(20).fill(3), duration: 1024, keyframe: true })
    const bytes = muxer.finish()

    const top = parseBoxes(bytes, 0, bytes.byteLength)
    expect(top.map((entry) => entry.type)).toEqual(['ftyp', 'mdat', 'moov'])
    const moov = findBox(top, 'moov')
    const traks = moov?.children?.filter((entry) => entry.type === 'trak') ?? []
    expect(traks).toHaveLength(2)
    const stbl = findBox(
      findBox(findBox(traks[0].children, 'mdia')?.children, 'minf')?.children,
      'stbl',
    )
    const stsz = findBox(stbl?.children, 'stsz')
    expect(stsz).toBeDefined()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // stsz: size(4) type(4) version/flags(4) sample_size(4) count(4) sizes…
    expect(view.getUint32(stsz!.start + 16)).toBe(2)
    expect(view.getUint32(stsz!.start + 20)).toBe(100)
    expect(view.getUint32(stsz!.start + 24)).toBe(50)
    // co64 points at the first sample byte inside mdat.
    const co64 = findBox(stbl?.children, 'co64')
    const offset = Number(view.getBigUint64(co64!.start + 16))
    expect(bytes[offset]).toBe(1)
    expect(bytes[offset + 100]).toBe(2)
  })

  it('refuses to finish without video samples', () => {
    const muxer = new Mp4Muxer()
    muxer.addVideoTrack({ width: 320, height: 240, avcC: new Uint8Array([1]) })
    expect(() => muxer.finish()).toThrow(/no video samples/)
  })
})

// ---------------------------------------------------------------------------
// Intake client against a mock implementing the CARP-04 contract.
// ---------------------------------------------------------------------------

const mockIntakeServer = (chunkSize = 300) => {
  const state = {
    received: new Map<number, Uint8Array>(),
    size: 0,
    finalized: false,
    chunkRequests: [] as number[],
  }
  const json = (body: unknown, status = 200) => ({
    ok: status < 300,
    status,
    json: async () => body as Record<string, unknown>,
    text: async () => JSON.stringify(body),
  })
  const fetchFn = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
  ) => {
    const method = init?.method ?? 'GET'
    if (url.endsWith('/api/media/sessions') && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      state.size = body.size
      return json(
        {
          session: { id: 'sess-1', chunkSize, state: 'open', receivedChunks: [], size: state.size },
        },
        201,
      )
    }
    if (url.includes('/api/media/sessions/sess-1')) {
      if (method === 'GET')
        return json({
          session: {
            id: 'sess-1',
            chunkSize,
            state: 'open',
            receivedChunks: [...state.received.keys()].sort((a, b) => a - b),
            size: state.size,
          },
        })
      if (method === 'PATCH') {
        const index = Number(init?.headers?.['x-upload-chunk-index'])
        state.chunkRequests.push(index)
        state.received.set(index, init?.body as Uint8Array)
        return json({ receivedChunks: [...state.received.keys()] })
      }
      if (method === 'POST') {
        state.finalized = true
        return json({ asset: { id: 'asset-1' }, url: '/media/asset-1' })
      }
    }
    return json({ error: 'not found' }, 404)
  }
  return { state, fetchFn }
}

describe('CARP-06 intake upload client', () => {
  it('uploads every chunk once, in order, then finalizes', async () => {
    const server = mockIntakeServer(300)
    const client = new IntakeUploadClient(server.fetchFn as never)
    const progress: number[] = []
    const result = await client.upload(memoryIntakeSource(new Uint8Array(1000).fill(7)), {
      siteId: 'site-1',
      filename: 'export.mp4',
      onProgress: (acknowledged) => progress.push(acknowledged),
    })
    expect(server.state.chunkRequests).toEqual([0, 1, 2, 3])
    expect(server.state.finalized).toBe(true)
    expect(result.assetId).toBe('asset-1')
    expect(progress[progress.length - 1]).toBe(1000)
  })

  it('resumes from the session received set instead of restarting', async () => {
    const server = mockIntakeServer(300)
    server.state.received.set(0, new Uint8Array(300))
    server.state.received.set(1, new Uint8Array(300))
    const client = new IntakeUploadClient(server.fetchFn as never)
    await client.upload(memoryIntakeSource(new Uint8Array(1000)), {
      siteId: 'site-1',
      filename: 'export.mp4',
      sessionId: 'sess-1',
    })
    expect(server.state.chunkRequests).toEqual([2, 3])
  })

  it('treats a 409 chunk conflict as fatal, never an overwrite', async () => {
    const server = mockIntakeServer(300)
    const conflictFetch = async (url: string, init?: never) => {
      const response = await server.fetchFn(url, init)
      if ((init as unknown as { method?: string } | undefined)?.method === 'PATCH')
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'Chunk retry bytes do not match.' }),
          text: async () => '',
        }
      return response
    }
    const client = new IntakeUploadClient(conflictFetch as never)
    await expect(
      client.upload(memoryIntakeSource(new Uint8Array(100)), {
        siteId: 'site-1',
        filename: 'export.mp4',
      }),
    ).rejects.toBeInstanceOf(IntakeUploadError)
  })
})

// ---------------------------------------------------------------------------
// Orchestration routes that do not need a browser.
// ---------------------------------------------------------------------------

const clientContext = (over: Partial<SelectionContext> = {}): SelectionContext => ({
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
const now = () => '2026-12-31T12:00:00.000Z'
const openJournal = async () => {
  const { journal } = await WorkJournal.open(new MemoryWorkJournalStorage())
  return journal
}

const runInput = async (over: Record<string, unknown> = {}) => ({
  document: documentFixture(),
  sources: sourcesFixture(),
  siteId: 'site-1',
  projectId: 'project-1',
  revision: 'rev-3',
  sourceDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  sourceBytes: 4_800_000,
  attemptId: 'attempt-1',
  policy,
  context: clientContext(),
  journal: await openJournal(),
  provider: new SyntheticTimelineProvider(),
  now,
  currentRevision: async () => 'rev-3',
  ...over,
})

describe('CARP-06 video export run', () => {
  it('refuses an unqualified document before any decision', async () => {
    const doc = documentFixture()
    ;(doc.sequences[0] as Record<string, unknown>).transitions = [
      {
        id: 't1',
        trackId: 'v1',
        leftClipId: 'clip-a',
        rightClipId: 'clip-b',
        transitionId: 'crossfade',
        durationFrames: 10,
      },
    ]
    const result = await runVideoExport(await runInput({ document: doc }))
    expect(result.route).toBe('refused')
    expect(result.refusal?.reason).toBe('sequence')
  })

  it('returns the guarded server request when the contract selects the server', async () => {
    const result = await runVideoExport(
      await runInput({
        context: clientContext({ client: undefined }),
        exportId: 'export-row-1',
      }),
    )
    expect(result.route).toBe('server')
    expect(result.serverRequest).toEqual({
      task: 'creator-media-export',
      queue: 'media-heavy',
      input: { exportId: 'export-row-1' },
    })
  })

  it('holds the client route when the revision moved after planning', async () => {
    const result = await runVideoExport(await runInput({ currentRevision: async () => 'rev-4' }))
    expect(result.route).toBe('refused')
    expect(result.refusal?.reason).toBe('stale')
  })

  it('surfaces a deferred decision with its alternatives untouched', async () => {
    const result = await runVideoExport(
      await runInput({
        context: clientContext({
          client: undefined,
          serverWorker: { present: true, healthy: true, admitted: false },
        }),
      }),
    )
    expect(['deferred', 'server', 'refused']).toContain(result.route)
    if (result.route === 'deferred') expect(result.decision?.alternatives.length).toBeGreaterThan(0)
  })

  it('keeps the 05B seam honest in node: no WebCodecs, no client result, failure receipt journaled', async () => {
    const journal = await openJournal()
    const result = await runVideoExport(await runInput({ journal }))
    expect(result.route).toBe('client')
    expect(result.artifact).toBeUndefined()
    expect(result.receipt?.verification.status).toBe('unverified')
    expect(result.receipt?.failure?.code).toBe('client_execution_failed')
  })

  it('runs the full client path end to end with stubbed WebCodecs: spec → encode → mux → intake finalize', async () => {
    const ctx2d = { fillStyle: '', fillRect: () => undefined }
    class FakeCanvas {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return ctx2d
      }
    }
    class FakeVideoFrame {
      constructor(
        readonly canvas: unknown,
        readonly init: unknown,
      ) {}
      close() {}
    }
    const makeEncoder = (kind: 'video' | 'audio') =>
      class {
        encodeQueueSize = 0
        private sentConfig = false
        constructor(
          private readonly init: { output: (chunk: unknown, metadata: unknown) => void },
        ) {}
        configure() {}
        encode(_data: unknown, opts?: { keyFrame?: boolean }) {
          const bytes = new Uint8Array(kind === 'video' ? 64 : 32).fill(kind === 'video' ? 7 : 3)
          const chunk = {
            byteLength: bytes.byteLength,
            type: opts?.keyFrame ? 'key' : 'delta',
            copyTo: (target: ArrayBuffer) => new Uint8Array(target).set(bytes),
          }
          const metadata = this.sentConfig
            ? {}
            : {
                decoderConfig: {
                  description:
                    kind === 'video'
                      ? new Uint8Array([1, 100, 0, 28, 0xff]).buffer
                      : new Uint8Array([0, 0, 0, 0]).buffer,
                },
              }
          this.sentConfig = true
          this.init.output(chunk, metadata)
        }
        async flush() {}
        close() {}
      }
    class FakeAudioData {
      constructor(readonly init: unknown) {}
      close() {}
    }
    vi.stubGlobal('OffscreenCanvas', FakeCanvas)
    vi.stubGlobal('VideoFrame', FakeVideoFrame)
    vi.stubGlobal('VideoEncoder', makeEncoder('video'))
    vi.stubGlobal('AudioEncoder', makeEncoder('audio'))
    vi.stubGlobal('AudioData', FakeAudioData)
    try {
      const server = mockIntakeServer(64 * 1024)
      const result = await runVideoExport(
        await runInput({
          upload: {
            client: new IntakeUploadClient(server.fetchFn as never),
            filename: 'export.mp4',
          },
        }),
      )
      expect(result.route).toBe('client')
      expect(result.receipt?.verification.status).toBe('unverified')
      expect(result.artifact?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
      const bytes = result.artifact?.bytes ?? new Uint8Array()
      expect(String.fromCharCode(...bytes.subarray(4, 8))).toBe('ftyp')
      const top = parseBoxes(bytes, 0, bytes.byteLength)
      expect(top.map((entry) => entry.type)).toEqual(['ftyp', 'mdat', 'moov'])
      expect(result.upload?.assetId).toBe('asset-1')
      expect(server.state.finalized).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
