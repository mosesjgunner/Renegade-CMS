import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { recoverTimelineJournal } from '../../../src/modules/creator-studio/video-project/journal.ts'
import { compileCfr30FramePlan } from '../../../src/modules/creator-studio/video-project/canonical-frame-plan.ts'
import { splitLinkedFixture } from './shared-frame-plan-linked-cut.ts'

const dir = mkdtempSync(join(tmpdir(), 'renegade-plan-audio-'))
const file = (name) => join(dir, name)
const rate = { num: 30, den: 1 }
const duration = 24
const step = 1600
const date = '2026-12-15T00:00:00Z'
const ids = ['base', 'inset', 'dialogue', 'music']
const project = {
  schema: 'renegade.videoProject',
  schemaVersion: 2,
  id: 'e0517fdb-35db-4e66-be9c-47ab0aca6b01',
  title: 'Independent timeline and sound fixture',
  revision: 1,
  createdAt: date,
  updatedAt: date,
  activeSequenceId: 'main',
  media: ids.map((id, i) => ({
    mediaId: id,
    assetId: '55fba181-84d6-4a64-8067-00000000000' + (i + 1),
    kind: i < 2 ? 'video' : 'audio',
    durationFrames: 30,
    ...(i < 2
      ? { sourceRate: rate, sourceTimebase: { kind: 'cfr', nominalRate: rate } }
      : { audioChannels: 1, durationSamples: 30 * step }),
  })),
  sequences: [
    {
      id: 'main',
      name: 'Main',
      width: 160,
      height: 96,
      rate,
      durationFrames: duration,
      tracks: [
        ['base', 'video', 0, 24, 2],
        ['inset', 'video', 5, 12, 3],
        ['dialogue', 'audio', 0, 16, 2],
        ['music', 'audio', 5, 12, 3],
      ].map(([id, kind, timelineStartFrame, durationFrames, sourceInFrame]) => ({
        id,
        kind,
        clips: [
          {
            id: id + '-clip',
            timelineStartFrame,
            durationFrames,
            mediaRef: {
              mediaId: id,
              sourceInFrame,
              sourceOutFrame: sourceInFrame + durationFrames,
            },
          },
        ],
      })),
    },
  ],
  renderPresets: [
    { id: 'fixture', name: 'Fixture', container: 'mp4', width: 160, height: 96, rate },
  ],
  history: {
    cursor: 0,
    versions: [{ revision: 1, hash: 'fixture', createdAt: date, snapshot: {} }],
  },
}
// These descriptors are the known exact lengths and clocks of the synthetic fixtures.
const verifiedSources = new Map(
  ids.map((id, i) => [
    id,
    i < 2
      ? { kind: 'picture', rate, frameCount: 30, hasSound: false }
      : { kind: 'sound', sampleRate: 48000, channelCount: 1, sampleCount: 30 * step },
  ]),
)
function fixturePlan(json) {
  const result = compileCfr30FramePlan(json, verifiedSources)
  assert(result.ok, JSON.stringify(result))
  return result.plan
}

let browser
try {
  for (const track of project.sequences[0].tracks)
    if (track.id === 'base' || track.id === 'dialogue') track.clips[0].linkedGroupId = 'av-pair'
  const targets = [
    { clipId: 'base-clip', rightId: 'base-right' },
    { clipId: 'dialogue-clip', rightId: 'dialogue-right' },
  ]
  const missing = new Map(verifiedSources)
  missing.delete('dialogue')
  assert.deepEqual(compileCfr30FramePlan(project, missing), {
    ok: false,
    reason: 'source',
    id: 'dialogue',
  })
  const shorter = new Map(verifiedSources)
  shorter.set('dialogue', { ...shorter.get('dialogue'), sampleCount: step })
  assert.deepEqual(compileCfr30FramePlan(project, shorter), {
    ok: false,
    reason: 'source',
    id: 'dialogue',
  })
  const muted = structuredClone(project)
  muted.sequences[0].tracks[2].muted = true
  assert.deepEqual(compileCfr30FramePlan(muted, verifiedSources), {
    ok: false,
    reason: 'track',
    id: 'dialogue',
  })
  const scaled = structuredClone(project)
  scaled.sequences[0].tracks[1].clips[0].transform = { opacityTenThousandths: 3000 }
  assert.deepEqual(compileCfr30FramePlan(scaled, verifiedSources), {
    ok: false,
    reason: 'clip',
    id: 'inset-clip',
  })
  const checkpoint = JSON.stringify(project)
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const cut = splitLinkedFixture(project, 10, targets, 'av-right')
  assert.equal(checkpoint, JSON.stringify(project))
  assert.equal(digest(cut.undo(JSON.parse(JSON.stringify(cut.project)))), digest(project))
  const inspect = fixturePlan(cut.project)
  const first = fixturePlan(project)
  for (let i = 0n; i < BigInt(duration); i++) {
    assert.deepEqual(
      inspect.pictureAt(i).map((layer) => [layer.mediaId, layer.sourceFrame]),
      first.pictureAt(i).map((layer) => [layer.mediaId, layer.sourceFrame]),
    )
  }
  assert.throws(() => splitLinkedFixture(project, 10, targets.slice(0, 1), 'av-right'))
  assert.throws(() => splitLinkedFixture(project, 16, targets, 'av-right'))
  assert.throws(() =>
    splitLinkedFixture(
      project,
      10,
      targets.map((t) => ({ ...t, rightId: 'collision' })),
      'av-right',
    ),
  )
  const locked = structuredClone(project)
  locked.sequences[0].tracks.find(({ id }) => id === 'dialogue').locked = true
  assert.throws(() => splitLinkedFixture(locked, 10, targets, 'av-right'))
  assert.throws(() => cut.undo({ ...cut.project, title: 'Newer edit' }))
  writeFileSync(file('linked-cut.json'), JSON.stringify(cut.project))
  writeFileSync(
    file('changes.jsonl'),
    JSON.stringify({
      baseRevision: 1,
      revision: 2,
      operation: { frame: 10, targets, rightGroupId: 'av-right' },
    }) + '\n',
  )
  const replayed = recoverTimelineJournal({
    checkpoint: { revision: 1, state: JSON.parse(checkpoint) },
    journal: readFileSync(file('changes.jsonl'), 'utf8'),
    decode: (op) => {
      assert.deepEqual(op, { frame: 10, targets, rightGroupId: 'av-right' })
      return op
    },
    apply: (state, op) => splitLinkedFixture(state, op.frame, op.targets, op.rightGroupId).project,
  })
  assert.equal(replayed.revision, 2)
  assert.equal(digest(replayed.state), digest(cut.project))
  const reopenedCut = fixturePlan(JSON.parse(readFileSync(file('linked-cut.json'), 'utf8')))
  for (let f = 0n; f < BigInt(duration); f++) {
    const asRanges = (plan) => plan.audioBetween(f, f + 1n).map(({ clipId: _, ...rest }) => rest)
    assert.deepEqual(asRanges(reopenedCut), asRanges(first))
  }
  writeFileSync(file('project.json'), JSON.stringify(project))
  const reopened = fixturePlan(JSON.parse(readFileSync(file('project.json'), 'utf8')))
  const windows = reopened.audioBetween(0n, BigInt(duration))
  assert.deepEqual(windows, first.audioBetween(0n, BigInt(duration)))
  assert.deepEqual(reopened.pictureAt(10n), first.pictureAt(10n))
  assert.equal(reopened.pictureAt(10n).length, 2)
  assert.deepEqual(
    windows.map(({ output }) => [output.start, output.end]),
    [
      [0n, 25600n],
      [8000n, 27200n],
    ],
  )
  // Irrational-looking but binary-exact constants encode which source sample blocks played.
  const sources = [(frame) => (frame + 1) / 128, (frame) => -(frame + 1) / 256].map(
    (amplitude, i) => {
      const pcm = Buffer.alloc(30 * step * 4)
      for (let sample = 0; sample < 30 * step; sample++) {
        pcm.writeFloatLE(amplitude(Math.floor(sample / step)), sample * 4)
      }
      writeFileSync(file(windows[i].mediaId + '.f32'), pcm)
      return Array.from({ length: pcm.length / 4 }, (_, x) => pcm.readFloatLE(x * 4))
    },
  )
  const args = ['-nostdin', '-v', 'error']
  const filters = []
  const cutWindows = reopenedCut.audioBetween(0n, BigInt(duration))
  const sourceIndex = new Map(windows.map(({ mediaId }, i) => [mediaId, i]))
  const schedule = cutWindows.map((w, i) => {
    const { output, source } = w
    const start = Number(output.start)
    const end = Number(output.end)
    const sourceStart = Number(source.start)
    const sourceEnd = Number(source.end)
    args.push('-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', file(w.mediaId + '.f32'))
    filters.push(
      `[${i}:a]atrim=start_sample=${sourceStart}:end_sample=${sourceEnd},asetpts=PTS-STARTPTS,adelay=${start}S[a${i}]`,
    )
    return { start, end, sourceStart, input: sourceIndex.get(w.mediaId) }
  })
  filters.push(
    `${cutWindows.map((_, i) => `[a${i}]`).join('')}amix=inputs=${cutWindows.length}:normalize=0,apad,atrim=end_sample=${duration * step}[out]`,
  )
  const pcm = execFileSync('ffmpeg', [
    ...args,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[out]',
    '-f',
    'f32le',
    'pipe:1',
  ])
  assert.equal(pcm.length, duration * step * 4)
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const page = await browser.newPage()
  const rendered = await page.evaluate(
    async ({ sources, schedule, frames }) => {
      const context = new OfflineAudioContext(1, frames, 48000)
      for (const window of schedule) {
        const count = window.end - window.start
        const buffer = context.createBuffer(1, count, 48000)
        buffer.copyToChannel(
          Float32Array.from(
            sources[window.input].slice(window.sourceStart, window.sourceStart + count),
          ),
          0,
        )
        const node = context.createBufferSource()
        node.buffer = buffer
        node.connect(context.destination)
        node.start(window.start / 48000)
      }
      return Array.from((await context.startRendering()).getChannelData(0))
    },
    { sources, schedule, frames: duration * step },
  )
  let maxDelta = 0
  for (const [index, sample] of rendered.entries()) {
    const frame = Math.floor(index / step)
    const expected =
      (frame < 16 ? (frame + 3) / 128 : 0) - (frame >= 5 && frame < 17 ? (frame - 1) / 256 : 0)
    assert.equal(pcm.readFloatLE(index * 4), expected, 'FFmpeg sample ' + index)
    maxDelta = Math.max(maxDelta, Math.abs(sample - expected))
  }
  assert.equal(maxDelta, 0)
  console.log(
    JSON.stringify({
      reopened: true,
      linkedCutUndoHashExact: true,
      pictureLayersAtFrame10: 2,
      exactAudioSamples: rendered.length,
      maxDelta,
    }),
  )
} finally {
  await browser?.close()
  rmSync(dir, { recursive: true, force: true })
}
