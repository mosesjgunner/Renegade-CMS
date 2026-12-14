import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { chromium } from 'playwright'
import {
  pipFrameTimestamp,
  pipMaxInputBytes,
  readPipAvcDescription,
  readPipPackets,
} from '../../../src/modules/creator-studio/video-project/picture-in-picture-index.ts'
import { readPipDecodeWindows } from '../../../src/modules/creator-studio/video-project/picture-in-picture-window.ts'

const ffmpeg = process.env.FFMPEG || 'ffmpeg'
const ffprobe = process.env.FFPROBE || 'ffprobe'
const durationFrames = 270
const first = 196
const end = 256
const count = end - first
const W = 3840,
  H = 2160
const proxyWidth = 640,
  proxyHeight = 360
const markWidth = 288,
  markHeight = 36
const dir = mkdtempSync(join(tmpdir(), 'video-edit-proxy-'))
const file = (name) => join(dir, name)
const run = (bin, args) => execFileSync(bin, args, { maxBuffer: 8 * 1024 * 1024 })
const encode = (args) => run(ffmpeg, ['-nostdin', '-v', 'error', '-y', ...args])
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex')
async function hashSource(input) {
  const hasher = createHash('sha256')
  for await (const chunk of createReadStream(input)) hasher.update(chunk)
  return hasher.digest('hex')
}
const bt709 = 'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
const color = [
  '-pix_fmt',
  'yuv420p',
  '-color_range',
  'tv',
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
]
const query = (input, ...args) =>
  JSON.parse(run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', ...args, '-of', 'json', input]))
const streamFields =
  'stream=width,height,time_base,start_pts,nb_frames,color_range,color_space,color_transfer,color_primaries'

function inspect(input, w, h, frames) {
  const data = query(
    input,
    '-show_streams',
    '-show_packets',
    '-show_entries',
    streamFields + ':packet=pts,dts,pos,size,flags',
  )
  assert.equal(data.streams.length, 1)
  const [meta] = data.streams
  assert.equal(meta.width, w)
  assert.equal(meta.height, h)
  assert.equal(Number(meta.nb_frames), frames)
  assert.equal(meta.start_pts, 0)
  for (const key of ['color_space', 'color_transfer', 'color_primaries'])
    assert.equal(meta[key], 'bt709')
  assert.equal(meta.color_range, 'tv')
  const [num, den] = meta.time_base.split('/').map(BigInt)
  assert.equal(data.packets.length, frames)
  const observed = data.packets.map(({ pts }) => BigInt(pts)).sort((a, b) => Number(a - b))
  for (let i = 0; i < frames; i++) assert.equal(observed[i] * num * 30n, BigInt(i) * den)
  return data
}

function readMarks(input, width, height, x, y) {
  const raw = run(ffmpeg, [
    '-nostdin',
    '-v',
    'error',
    '-i',
    input,
    '-an',
    '-filter_threads',
    '1',
    '-vf',
    `crop=${width}:${height}:${x}:${y},format=gray`,
    '-threads:v',
    '1',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  const size = width * height
  assert.equal(raw.length % size, 0)
  return Array.from({ length: raw.length / size }, (_, i) =>
    Array.from({ length: 9 }, (_, bit) => {
      const center = Math.floor(((bit + 0.5) * width) / 9)
      return raw[i * size + Math.floor(height / 2) * width + center] > 128 ? 1 << bit : 0
    }).reduce((a, b) => a + b, 0),
  )
}
function matchesInterval(marks, from, to) {
  assert.deepEqual(
    marks,
    Array.from({ length: to - from }, (_, i) => from + i),
  )
}

let browser, server
try {
  const markers = Buffer.alloc(markWidth * markHeight * durationFrames)
  for (let f = 0; f < durationFrames; f++)
    for (let y = 0; y < markHeight; y++)
      for (let bit = 0; bit < 9; bit++) {
        const pos = (f * markHeight + y) * markWidth + bit * 32
        markers.fill(f & (1 << bit) ? 235 : 16, pos, pos + 32)
      }
  writeFileSync(file('markers.gray'), markers)
  const timing = {}
  let t = performance.now()
  encode([
    '-f',
    'lavfi',
    '-i',
    `testsrc2=s=${W}x${H}:r=30`,
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    `${markWidth}x${markHeight}`,
    '-framerate',
    '30',
    '-i',
    file('markers.gray'),
    '-filter_complex_threads',
    '1',
    '-filter_complex',
    `[0:v][1:v]overlay=x=24:y=24,setsar=1,${bt709}[out]`,
    '-map',
    '[out]',
    '-frames:v',
    String(durationFrames),
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-crf',
    '24',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-sc_threshold',
    '0',
    '-bf',
    '2',
    '-x264-params',
    'open-gop=0:ref=1:b-pyramid=none',
    ...color,
    '-movflags',
    '+write_colr',
    file('master.mp4'),
  ])
  timing.masterMs = performance.now() - t
  const masterBytes = statSync(file('master.mp4')).size
  const masterHash = await hashSource(file('master.mp4'))
  const original = inspect(file('master.mp4'), W, H, durationFrames)
  assert.equal(original.packets.filter(({ flags }) => flags.includes('K')).length, 5)
  assert(original.packets.some(({ pts }, i) => i > 0 && pts < original.packets[i - 1].pts))
  matchesInterval(readMarks(file('master.mp4'), markWidth, markHeight, 24, 24), 0, durationFrames)

  t = performance.now()
  encode([
    '-threads',
    '2',
    '-i',
    file('master.mp4'),
    '-map',
    '0:v:0',
    '-an',
    '-filter_threads',
    '1',
    '-vf',
    `trim=start_frame=${first}:end_frame=${end},setpts=PTS-STARTPTS,scale=${proxyWidth}:${proxyHeight}:flags=bilinear,setsar=1,${bt709}`,
    '-fps_mode',
    'passthrough',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-threads',
    '2',
    '-g',
    '6',
    '-keyint_min',
    '6',
    '-sc_threshold',
    '0',
    '-bf',
    '2',
    '-x264-params',
    'open-gop=0:ref=1:b-pyramid=none',
    ...color,
    '-movflags',
    '+faststart+write_colr',
    file('proxy.mp4'),
  ])
  timing.proxyMs = performance.now() - t
  const bytes = readFileSync(file('proxy.mp4'))
  assert(bytes.length <= pipMaxInputBytes)
  const derived = inspect(file('proxy.mp4'), proxyWidth, proxyHeight, count)
  const packets = readPipPackets(derived.packets, derived.streams[0].time_base, count, bytes.length)
  assert(packets)
  const windows = readPipDecodeWindows(packets, bytes)
  assert.equal(windows?.length, 10)
  const [stream] = query(
    file('proxy.mp4'),
    '-show_streams',
    '-show_data',
    '-show_entries',
    'stream=extradata,extradata_size',
  ).streams
  const avc = readPipAvcDescription(stream.extradata)
  assert(avc)
  matchesInterval(readMarks(file('proxy.mp4'), 48, 6, 4, 4), first, end)

  // Full-resolution export independent of the proxy: retained master input and
  // timestamp cut. Keep originals unchanged and check the last frame explicitly.
  t = performance.now()
  encode([
    '-threads',
    '2',
    '-i',
    file('master.mp4'),
    '-ss',
    (first / 30).toFixed(9),
    '-frames:v',
    String(count),
    '-map',
    '0:v:0',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-crf',
    '20',
    '-vf',
    bt709,
    ...color,
    '-movflags',
    '+write_colr',
    file('export.mp4'),
  ])
  timing.exportMs = performance.now() - t
  inspect(file('export.mp4'), W, H, count)
  matchesInterval(readMarks(file('export.mp4'), markWidth, markHeight, 24, 24), first, end)
  assert.equal(await hashSource(file('master.mp4')), masterHash)

  const manifest = {
    schema: 1,
    profile: 'cfr30-avc-idr6-sdr-360p-v1',
    source: { sha256: masterHash, width: W, height: H, frames: durationFrames },
    timebase: { num: 1, den: 30 },
    first,
    end,
    derivative: {
      sha256: digest(bytes),
      bytes: bytes.length,
      width: proxyWidth,
      height: proxyHeight,
    },
  }
  server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/') res.end('<!doctype html><canvas width="640" height="360"></canvas>')
    else if (req.url === '/proxy') res.end(bytes)
    else if (req.url === '/corrupt') {
      const bad = Buffer.from(bytes)
      bad[packets[0].offset + 5] ^= 1
      res.end(bad)
    } else res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const sequence = [
    59,
    0,
    6,
    5,
    4,
    51,
    17,
    22,
    ...Array.from({ length: count }, (_, i) => i).sort((a, b) => ((a * 17) % 61) - ((b * 17) % 61)),
  ]
  const report = await page.evaluate(
    async ({ windows, avc, sequence, manifest }) => {
      const ctx = document.querySelector('canvas').getContext('2d', { willReadFrequently: true })
      async function fetchChecked(url) {
        const response = await fetch(url)
        if (!response.ok) throw Error('missing source window')
        const media = new Uint8Array(await response.arrayBuffer())
        const actual = [...new Uint8Array(await crypto.subtle.digest('SHA-256', media))]
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
        if (actual !== manifest.derivative.sha256 || media.length !== manifest.derivative.bytes)
          throw Error('derivative pin differs')
        return media
      }
      const media = await fetchChecked('/proxy')
      const corruptRejected = await fetchChecked('/corrupt').then(
        () => false,
        () => true,
      )
      const missingRejected = await fetchChecked('/missing').then(
        () => false,
        () => true,
      )
      const config = {
        codec: avc.codec,
        description: Uint8Array.from(avc.description),
        optimizeForLatency: true,
      }
      if (!(await VideoDecoder.isConfigSupported(config)).supported)
        throw Error('decoder unavailable')
      let peakRetained = 0
      const times = [],
        marks = []
      for (const target of sequence) {
        const t = performance.now()
        const window = windows.find((w) => target >= w.first && target < w.end)
        const frames = new Map()
        let error
        const decoder = new VideoDecoder({
          error(e) {
            error = e
          },
          output(frame) {
            if (frames.has(frame.timestamp)) {
              frame.close()
              error = Error('duplicate frame')
              return
            }
            frames.set(frame.timestamp, frame)
            peakRetained = Math.max(peakRetained, frames.size)
          },
        })
        try {
          decoder.configure(config)
          for (const p of window.packets)
            decoder.decode(
              new EncodedVideoChunk({
                type: p.key ? 'key' : 'delta',
                timestamp: p.timestamp,
                data: media.subarray(p.offset, p.offset + p.length),
              }),
            )
          await decoder.flush()
          if (error || frames.size !== window.packets.length)
            throw error ?? Error('incomplete window')
          const frame = frames.get(Math.round((target * 1e6) / 30))
          if (!frame) throw Error('missing requested source frame')
          ctx.drawImage(frame, 0, 0)
          let identity = 0
          for (let bit = 0; bit < 9; bit++)
            if (ctx.getImageData(4 + Math.floor(((bit + 0.5) * 48) / 9), 7, 1, 1).data[0] > 128)
              identity += 1 << bit
          marks.push(identity)
          times.push(performance.now() - t)
        } finally {
          for (const f of frames.values()) f.close()
          frames.clear()
          if (decoder.state !== 'closed') decoder.close()
        }
      }
      times.sort((a, b) => a - b)
      return {
        marks,
        peakRetained,
        corruptRejected,
        missingRejected,
        browserSeekP95Ms: times[Math.floor(times.length * 0.95)],
        userAgent: navigator.userAgent,
      }
    },
    {
      windows: windows.map((w) => ({
        ...w,
        packets: w.packets.map((p) => ({ ...p, timestamp: pipFrameTimestamp(p.frame) })),
      })),
      avc,
      sequence,
      manifest,
    },
  )
  assert.deepEqual(
    report.marks,
    sequence.map((i) => first + i),
  )
  assert(report.corruptRejected && report.missingRejected)
  assert(report.peakRetained <= 6)
  const { marks, ...metrics } = report
  console.log(
    JSON.stringify(
      {
        ...metrics,
        ...timing,
        manifest,
        masterBytes,
        masterKeyframes: original.packets.filter(({ flags }) => flags.includes('K')).length,
        sampledBrowserSeeks: marks.length,
        fullResolutionExportFrames: count,
        fullResolutionExportBytes: statSync(file('export.mp4')).size,
        ffmpeg: run(ffmpeg, ['-version']).toString().split('\n')[0],
      },
      null,
      2,
    ),
  )
} finally {
  await browser?.close()
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
