import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { readVideoProjectDocument } from '../../../src/modules/creator-studio/video-project/project-document.ts'
import { buildFramePlan } from './shared-frame-plan.ts'

const dir = mkdtempSync(join(tmpdir(), 'renegade-plan-audio-'))
const file = (name) => join(dir, name)
const rate = { num: 30, den: 1 }
const clock = { numerator: 30n, denominator: 1n }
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
    ...(i < 2 ? { sourceRate: rate } : { audioChannels: 1, durationSamples: 30 * step }),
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
function fixturePlan(json) {
  // This projection is restricted to the exact fixture, not a production policy or compiler.
  const read = readVideoProjectDocument(json)
  assert(read.ok, JSON.stringify(read.issues))
  const sequence = read.document.sequences[0]
  assert.deepEqual(sequence.rate, rate)
  return buildFramePlan(
    clock,
    BigInt(sequence.durationFrames),
    sequence.tracks.map((track) => ({
      id: track.id,
      kind: track.kind === 'audio' ? 'sound' : 'picture',
      clips: track.clips.map((clip) => ({
        id: clip.id,
        mediaId: clip.mediaRef.mediaId,
        start: BigInt(clip.timelineStartFrame),
        end: BigInt(clip.timelineStartFrame + clip.durationFrames),
        sourceIn: BigInt(clip.mediaRef.sourceInFrame),
        sourceFrames: BigInt(
          read.document.media.find((media) => media.mediaId === clip.mediaRef.mediaId)
            .durationFrames,
        ),
      })),
    })),
  )
}

let browser
try {
  const first = fixturePlan(project)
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
  const schedule = windows.map((w, i) => {
    const { output, source } = w
    const start = Number(output.start)
    const end = Number(output.end)
    const sourceStart = Number(source.start)
    const sourceEnd = Number(source.end)
    args.push('-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', file(w.mediaId + '.f32'))
    filters.push(
      `[${i}:a]atrim=start_sample=${sourceStart}:end_sample=${sourceEnd},asetpts=PTS-STARTPTS,adelay=${start}S[a${i}]`,
    )
    return { start, end, sourceStart }
  })
  filters.push(`[a0][a1]amix=inputs=2:normalize=0,apad,atrim=end_sample=${duration * step}[out]`)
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
      for (const [i, window] of schedule.entries()) {
        const count = window.end - window.start
        const buffer = context.createBuffer(1, count, 48000)
        buffer.copyToChannel(
          Float32Array.from(sources[i].slice(window.sourceStart, window.sourceStart + count)),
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
      pictureLayersAtFrame10: 2,
      exactAudioSamples: rendered.length,
      maxDelta,
    }),
  )
} finally {
  await browser?.close()
  rmSync(dir, { recursive: true, force: true })
}
