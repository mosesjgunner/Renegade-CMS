import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFramePlan } from '../../../src/modules/creator-studio/video-project/frame-plan.ts'
import { pictureInPictureRect } from '../../../src/modules/creator-studio/video-project/picture-in-picture-layout.ts'
const require = createRequire(
  path.join(fileURLToPath(new URL('../../../', import.meta.url)), 'package.json'),
)
const { chromium } = require('playwright')
const ffmpeg = process.env.FFMPEG || 'ffmpeg',
  ffprobe = process.env.FFPROBE || 'ffprobe'
const run = (binary, args) => execFileSync(binary, args, { maxBuffer: 16 * 1024 * 1024 })
const dir = mkdtempSync(path.join(tmpdir(), 'simultaneous-video-'))
const output = (name) => path.join(dir, name)
const W = 160,
  H = 96,
  N = 24
const reordered = process.env.B_FRAMES === '1'
const rate = { num: 30, den: 1 }
const projects = {
  base: {
    timelineStartFrame: 0,
    durationFrames: 24,
    sourceInFrame: 0,
    sourceOutFrame: 24,
    w: 160,
    h: 96,
  },
  inset: {
    timelineStartFrame: 5,
    durationFrames: 12,
    sourceInFrame: 3,
    sourceOutFrame: 15,
    w: 80,
    h: 48,
    transform: {
      anchorXHundredthsPx: 0,
      anchorYHundredthsPx: 0,
      positionXHundredthsPx: 9600,
      positionYHundredthsPx: 1600,
      scaleXTenThousandths: 5000,
      scaleYTenThousandths: 5000,
      opacityTenThousandths: 10000,
      rotationHundredthsDeg: 0,
    },
  },
}
const framePlan = buildFramePlan(
  { numerator: 30n, denominator: 1n },
  BigInt(N),
  Object.entries(projects).map(([id, spec]) => ({
    id,
    kind: 'picture',
    clips: [
      {
        id,
        mediaId: id,
        start: BigInt(spec.timelineStartFrame),
        end: BigInt(spec.timelineStartFrame + spec.durationFrames),
        sourceIn: BigInt(spec.sourceInFrame),
        sourceFrames: BigInt(N),
      },
    ],
  })),
)
const color = [
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_range',
  'tv',
]
const inspections = {}
for (const [id, spec] of Object.entries(projects)) {
  const { w, h } = spec
  const raw = Buffer.alloc(w * h * 3 * N)
  // Distinct backgrounds and five high-contrast bits unique to each source frame.
  for (let frame = 0; frame < N; frame++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bit = Math.floor((x - 8) / 12)
        const mark = y >= 8 && y < 20 && bit >= 0 && bit < 5
        const val = mark
          ? frame & (1 << bit)
            ? [224, 224, 224]
            : [32, 32, 32]
          : id === 'base'
            ? [145, 38, 75]
            : [31, 158, 115]
        const offset = (frame * w * h + y * w + x) * 3
        raw[offset] = val[0]
        raw[offset + 1] = val[1]
        raw[offset + 2] = val[2]
      }
  const prefix = ['-nostdin', '-v', 'error', '-y']
  writeFileSync(output(id + '.rgb'), raw)
  run(ffmpeg, [
    ...prefix,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    w + 'x' + h,
    '-r',
    '30',
    '-i',
    output(id + '.rgb'),
    '-an',
    '-vf',
    'scale=out_color_matrix=bt709',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    ...color,
    '-profile:v',
    reordered ? 'high' : 'baseline',
    '-bf',
    reordered ? '2' : '0',
    '-g',
    '8',
    '-keyint_min',
    '8',
    '-sc_threshold',
    '0',
    '-threads',
    '1',
    '-crf',
    '14',
    '-movflags',
    '+faststart',
    output(id + '.mp4'),
  ])
  const bytes = readFileSync(output(id + '.mp4'))
  const index = bytes.indexOf(Buffer.from('avcC'))
  assert(index > 4)
  const size = bytes.readUInt32BE(index - 4)
  const description = bytes.subarray(index + 4, index - 4 + size)
  const codec = 'avc1.' + description.subarray(1, 4).toString('hex')
  const probe = JSON.parse(
    run(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_packets',
      '-show_entries',
      'packet=pos,size,pts_time,dts_time,flags',
      '-of',
      'json',
      output(id + '.mp4'),
    ]),
  )
  assert.equal(probe.packets.length, N)
  const packets = probe.packets.map(({ pos, size, pts_time, dts_time, flags }, packet) => {
    if (!reordered) assert.equal(pts_time, dts_time)
    if (packet > 0) assert(Number(dts_time) > Number(probe.packets[packet - 1].dts_time))
    const frame = Math.round(Number(pts_time) * 30)
    assert(frame >= 0 && frame < N && Math.abs(Number(pts_time) - frame / 30) < 0.000002)
    return {
      pos: Number(pos),
      size: Number(size),
      timestamp: Math.round((frame * 1e6) / 30),
      key: flags.includes('K'),
    }
  })
  assert.equal(packets.filter((x) => x.key).length, 3)
  assert.equal(new Set(packets.map(({ timestamp }) => timestamp)).size, N)
  if (reordered) assert(packets.some((p, i) => i > 0 && p.timestamp < packets[i - 1].timestamp))
  inspections[id] = { codec, description: Array.from(description), packets }
}
const rect = pictureInPictureRect(
  projects.inset.transform,
  { width: projects.inset.w, height: projects.inset.h },
  { width: W, height: H },
)
assert(rect, 'expected the shared fixed-point transform to resolve')
const geometry = { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
const inset = projects.inset
const enc = [
  '-map',
  '[out]',
  '-an',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-threads',
  '1',
  '-crf',
  '14',
  ...color,
  '-frames:v',
  String(N),
]
const stage = `[1:v]trim=start_frame=${inset.sourceInFrame}:end_frame=${inset.sourceOutFrame},scale=${geometry.w}:${geometry.h}:flags=bilinear,settb=1/30,setpts=N+${inset.timelineStartFrame}[inset];[0:v]settb=1/30,setpts=N[base];`
const opts = `x=${geometry.x}:y=${geometry.y}:eof_action=pass:repeatlast=0:enable='gte(n,5)*lt(n,17)'`
const graphs = {
  above: stage + `[base][inset]overlay=${opts}[out]`,
  below:
    stage +
    `color=black:s=${W}x${H}:r=30,format=yuv420p[bg];[bg][inset]overlay=${opts}[lower];[lower][base]overlay=shortest=1[out]`,
}
const rendered = {}
for (const [order, graph] of Object.entries(graphs)) {
  run(ffmpeg, [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-i',
    output('base.mp4'),
    '-i',
    output('inset.mp4'),
    '-filter_complex_threads',
    '1',
    '-filter_complex',
    graph,
    ...enc,
    output(order + '.mp4'),
  ])
  rendered[order] = run(ffmpeg, [
    '-v',
    'error',
    '-i',
    output(order + '.mp4'),
    '-vf',
    'scale=in_color_matrix=bt709',
    '-pix_fmt',
    'rgb24',
    '-threads',
    '1',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  assert.equal(rendered[order].length, W * H * 3 * N)
}
const server = createServer((req, res) => {
  const name = req.url.slice(1)
  res.setHeader('Cache-Control', 'no-store')
  if (name === '') {
    res.setHeader('Content-Type', 'text/html')
    res.end('<!doctype html><canvas width="160" height="96"></canvas>')
    return
  }
  if (name === 'deny.mp4') {
    res.statusCode = 403
    res.end()
    return
  }
  if (!['base.mp4', 'inset.mp4'].includes(name)) {
    res.statusCode = 404
    res.end()
    return
  }
  res.setHeader('Content-Type', 'video/mp4')
  res.end(readFileSync(output(name)))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const points = [
    [17, 34],
    [13, 13],
    [25, 13],
    [37, 13],
    [49, 13],
    [61, 13],
    [97, 17],
    [120, 33],
    [103, 22],
    [109, 22],
    [115, 22],
    [121, 22],
    [127, 22],
    [95, 33],
    [136, 33],
    [112, 15],
    [112, 40],
  ]
  const started = Date.now()
  const answer = await page.evaluate(
    async ({ inspections, projects, geometry, points, rate, N, reordered }) => {
      if (!isSecureContext || typeof VideoDecoder !== 'function')
        throw Error('secure WebCodecs required')
      const canvas = document.querySelector('canvas'),
        ctx = canvas.getContext('2d', { willReadFrequently: true })
      const clear = () => ctx.clearRect(0, 0, canvas.width, canvas.height)
      const sample = () =>
        points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)))
      const bitmapCache = new Map()
      let token = 0
      const cancel = () => {
        token++
        clear()
      }
      async function decode(id, url = '/' + id + '.mp4', sortByPresentation = false) {
        const response = await fetch(url)
        if (!response.ok) throw Error('source unavailable: ' + response.status)
        const bytes = new Uint8Array(await response.arrayBuffer())
        const { codec, description, packets } = inspections[id]
        const options = {
          codec,
          description: Uint8Array.from(description),
          optimizeForLatency: true,
        }
        if (!(await VideoDecoder.isConfigSupported(options)).supported)
          throw Error('unsupported codec ' + codec)
        const error = []
        const frames = new Map()
        const decoder = new VideoDecoder({
          error: (e) => error.push(e.message),
          output: (f) => {
            if (frames.has(f.timestamp)) error.push('duplicate timestamp')
            frames.set(f.timestamp, f)
          },
        })
        try {
          decoder.configure(options)
          for (const p of sortByPresentation
            ? [...packets].sort((a, b) => a.timestamp - b.timestamp)
            : packets) {
            if (p.pos < 0 || p.pos + p.size > bytes.length) throw Error('invalid packet bounds')
            decoder.decode(
              new EncodedVideoChunk({
                timestamp: p.timestamp,
                type: p.key ? 'key' : 'delta',
                data: bytes.subarray(p.pos, p.pos + p.size),
              }),
            )
          }
          await decoder.flush()
          if (error.length || frames.size !== N) throw Error('incomplete decode ' + error.join(','))
          return frames
        } catch (e) {
          for (const frame of frames.values()) frame.close()
          throw e
        } finally {
          decoder.close()
        }
      }
      function paint(f, order = ['base', 'inset'], epoch = token) {
        if (epoch !== token) return false
        clear()
        const layers = []
        for (const id of order) {
          const spec = projects[id]
          const relative = f - spec.timelineStartFrame
          if (relative < 0 || relative >= spec.durationFrames) continue
          const sourceFrame = spec.sourceInFrame + relative
          const timestamp = Math.round((sourceFrame * 1e6 * rate.den) / rate.num)
          const image = bitmapCache.get(id)?.get(timestamp)
          if (!image) return false
          layers.push({ id, image })
        }
        for (const { id, image } of layers)
          if (id === 'base') ctx.drawImage(image, 0, 0)
          else ctx.drawImage(image, geometry.x, geometry.y, geometry.w, geometry.h)
        return true
      }
      const begin = performance.now()
      const pair = await Promise.all(['base', 'inset'].map((id) => decode(id)))
      const decodeMs = performance.now() - begin
      bitmapCache.set('base', pair[0])
      bitmapCache.set('inset', pair[1])
      const results = {}
      const seekMs = []
      for (const [order, trackOrder] of [
        ['above', ['base', 'inset']],
        ['below', ['inset', 'base']],
      ]) {
        const out = Array(N)
        for (const f of [14, 2, 17, 5, 4, 16, 23, 0, ...Array.from({ length: N }, (_, i) => i)]) {
          const t = performance.now()
          if (!paint(f, trackOrder)) throw Error('missing frame ' + f)
          out[f] = sample()
          seekMs.push(performance.now() - t)
        }
        results[order] = out
      }
      const playback = { laggingTicks: 0, shown: [], out: [] }
      const epoch = ++token
      const pStart = performance.now()
      await new Promise((resolve) => {
        let last = -1
        function tick(now) {
          const f = Math.floor(((now - pStart) * rate.num) / (1000 * rate.den))
          if (f >= N) {
            resolve()
            return
          }
          if (f >= 0 && f !== last) {
            if (f > last + 1) playback.laggingTicks += f - last - 1
            if (!paint(f, ['base', 'inset'], epoch)) throw Error('live paint failed')
            playback.shown.push(f)
            playback.out.push(sample())
            last = f
          }
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      cancel()
      const stopRejected = !paint(12, ['base', 'inset'], epoch)
      const stopBlank = sample().every((s) => s.every((v) => v === 0))
      for (const f of bitmapCache.get('inset').values()) f.close()
      bitmapCache.delete('inset')
      const missingBlocked = !paint(12)
      const missingBlank = sample().every((s) => s.every((v) => v === 0))
      let denied = false
      try {
        await decode('inset', '/deny.mp4')
      } catch (error) {
        denied = String(error).includes('403')
      }
      let ptsSortRejected = !reordered
      if (reordered) {
        try {
          const wrong = await decode('base', '/base.mp4', true)
          for (let f = 0; f < N; f++) {
            const decoded = wrong.get(Math.round((f * 1e6) / 30))
            clear()
            ctx.drawImage(decoded, 0, 0)
            const observed = sample()
              .slice(1, 6)
              .reduce((id, [r], i) => id + (r > 128 ? 1 << i : 0), 0)
            if (observed !== f) ptsSortRejected = true
          }
          for (const frame of wrong.values()) frame.close()
        } catch {
          ptsSortRejected = true
        }
      }
      for (const f of bitmapCache.get('base').values()) f.close()
      const sorted = seekMs.sort((a, b) => a - b)
      return {
        results,
        playback,
        decodeMs,
        seekP95Ms: sorted[Math.floor(sorted.length * 0.95)],
        stopRejected,
        stopBlank,
        missingBlocked,
        missingBlank,
        denied,
        ptsSortRejected,
        userAgent: navigator.userAgent,
      }
    },
    { inspections, projects, geometry, points, rate, N, reordered },
  )
  const pixel = (raw, f, x, y) =>
    Array.from(raw.subarray(((f * H + y) * W + x) * 3, ((f * H + y) * W + x) * 3 + 3))
  const pattern = (frames, expectedLayer) => {
    const baseBit = (samples) =>
      samples.slice(1, 6).reduce((id, [r], i) => id + (r > 128 ? 1 << i : 0), 0)
    const insetBit = (samples) =>
      samples.slice(8, 13).reduce((id, [r], i) => id + (r > 128 ? 1 << i : 0), 0)
    for (let f = 0; f < N; f++) {
      const layers = framePlan.pictureAt(BigInt(f))
      assert.equal(baseBit(frames[f]), Number(layers[0].sourceFrame))
      if (expectedLayer && layers[1])
        assert.equal(insetBit(frames[f]), Number(layers[1].sourceFrame))
    }
  }
  let maxDelta = 0,
    comparisons = 0
  for (const [order, frames] of Object.entries(answer.results)) {
    pattern(frames, order === 'above')
    const offline = Array.from({ length: N }, (_, f) =>
      points.map(([x, y]) => pixel(rendered[order], f, x, y)),
    )
    pattern(offline, order === 'above')
    for (let f = 0; f < N; f++)
      for (let i = 0; i < points.length; i++)
        for (let c = 0; c < 3; c++) {
          const delta = Math.abs(frames[f][i][c] - offline[f][i][c])
          assert(
            delta <= 14,
            `unexpected parity delta order=${order} frame=${f} point=${i} channel=${c}: ${delta}`,
          )
          maxDelta = Math.max(maxDelta, delta)
          comparisons++
        }
  }
  let liveDelta = 0
  for (let i = 0; i < answer.playback.shown.length; i++) {
    const f = answer.playback.shown[i]
    for (let p = 0; p < points.length; p++)
      for (let c = 0; c < 3; c++)
        liveDelta = Math.max(
          liveDelta,
          Math.abs(answer.playback.out[i][p][c] - answer.results.above[f][p][c]),
        )
  }
  assert.equal(liveDelta, 0)
  assert(answer.playback.shown.some((f) => f === 4) && answer.playback.shown.some((f) => f === 5))
  assert(answer.playback.shown.some((f) => f === 16) && answer.playback.shown.some((f) => f === 17))
  for (const key of [
    'stopRejected',
    'stopBlank',
    'missingBlocked',
    'missingBlank',
    'denied',
    'ptsSortRejected',
  ])
    assert(answer[key], key)
  const summary = {
    mode: 'synthetic CFR AVC / browser WebCodecs + Canvas 2D / standalone FFmpeg compositor',
    reordered,
    ffmpeg: run(ffmpeg, ['-version']).toString().split('\n')[0],
    tasks: [
      'both layers decoded',
      'browser pixels match FFmpeg within 14 RGB',
      'both stack orders',
      'random seek',
      'shared wall clock',
      'cancel',
      'missing frame fail closed',
      '403 deny',
    ],
    sourceFramesPerLayer: N,
    independentlyCheckedStackFrames: N * 2,
    overlapFrames: 12,
    comparisons,
    maxDelta,
    runningFrames: answer.playback.shown.length,
    notPaintedByClock: answer.playback.laggingTicks,
    liveDelta,
    ptsSortRejected: answer.ptsSortRejected,
    decodeMs: answer.decodeMs,
    seekP95Ms: answer.seekP95Ms,
    wallMs: Date.now() - started,
    canvas: [W, H],
    inset: geometry,
    userAgent: answer.userAgent,
    codec: [inspections.base.codec, inspections.inset.codec],
  }
  console.log(JSON.stringify(summary, null, 2))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
