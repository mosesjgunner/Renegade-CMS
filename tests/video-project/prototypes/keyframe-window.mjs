import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import {
  readFileSync,
  writeFileSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pictureInPictureRect } from '../../../src/modules/creator-studio/video-project/picture-in-picture-layout.ts'
import {
  readPipPackets,
  pipFrameTimestamp,
} from '../../../src/modules/creator-studio/video-project/picture-in-picture-index.ts'
import {
  isPipAvcIdr,
  readPipDecodeWindows,
} from '../../../src/modules/creator-studio/video-project/picture-in-picture-window.ts'
const require = createRequire(
  path.join(fileURLToPath(new URL('../../../', import.meta.url)), 'package.json'),
)
const { chromium } = require('playwright')
const ffmpeg = process.env.FFMPEG || 'ffmpeg',
  ffprobe = process.env.FFPROBE || 'ffprobe'
const run = (binary, args) => execFileSync(binary, args, { maxBuffer: 16 * 1024 * 1024 })
const dir = mkdtempSync(path.join(tmpdir(), 'simultaneous-video-'))
const output = (name) => path.join(dir, name)
const W = 1280,
  H = 720,
  N = 96
const projects = {
  base: {
    timelineStartFrame: 0,
    durationFrames: N,
    sourceInFrame: 0,
    sourceOutFrame: N,
    w: W,
    h: H,
  },
  inset: {
    timelineStartFrame: 11,
    durationFrames: 72,
    sourceInFrame: 3,
    sourceOutFrame: 75,
    w: 240,
    h: 144,
    transform: {
      anchorXHundredthsPx: 0,
      anchorYHundredthsPx: 0,
      positionXHundredthsPx: 112000,
      positionYHundredthsPx: 60000,
      scaleXTenThousandths: 5000,
      scaleYTenThousandths: 5000,
      opacityTenThousandths: 10000,
      rotationHundredthsDeg: 0,
    },
  },
}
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
let browser
let server
try {
  const inspections = {}
  for (const [id, spec] of Object.entries(projects)) {
    const { w, h } = spec
    const raw = Buffer.alloc(w * h * 3 * N)
    // Distinct backgrounds and five high-contrast bits unique to each source frame.
    for (let frame = 0; frame < N; frame++)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const bit = Math.floor((x - 8) / 12)
          const mark = y >= 8 && y < 20 && bit >= 0 && bit < 7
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
      'high',
      '-bf',
      '2',
      '-g',
      '6',
      '-keyint_min',
      '6',
      '-x264-params',
      'open-gop=0:ref=1:b-pyramid=none',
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
    unlinkSync(output(id + '.rgb'))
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
        'packet=pos,size,pts,dts,flags:stream=time_base',
        '-show_streams',
        '-of',
        'json',
        output(id + '.mp4'),
      ]),
    )
    assert.equal(probe.packets.length, N)
    const packets = readPipPackets(probe.packets, probe.streams[0].time_base, N, bytes.byteLength)
    assert(packets)
    assert.equal(packets.filter((x) => x.key).length, 16)
    assert(packets.some((p, i) => i > 0 && p.frame < packets[i - 1].frame))
    const windows = readPipDecodeWindows(packets, bytes)
    assert(windows)
    const groups = windows.map(({ first, end, packets }) => ({
      first,
      end,
      packets: packets.map(({ offset, length, key, frame }) => ({
        pos: offset,
        size: length,
        key,
        timestamp: pipFrameTimestamp(frame),
      })),
    }))
    assert.equal(groups.length, 16)
    inspections[id] = {
      codec,
      description: Array.from(description),
      groups,
      digest: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    }
  }
  // An actual open-GOP stream can advertise sync packets that are not IDRs.
  run(ffmpeg, [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-i',
    output('inset.mp4'),
    '-an',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-bf',
    '2',
    '-g',
    '6',
    '-keyint_min',
    '6',
    '-sc_threshold',
    '0',
    '-x264-params',
    'open-gop=1:b-pyramid=normal',
    output('open.mp4'),
  ])
  const openBytes = readFileSync(output('open.mp4'))
  const openPackets = JSON.parse(
    run(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_packets',
      '-show_entries',
      'packet=pos,size,flags',
      '-of',
      'json',
      output('open.mp4'),
    ]),
  ).packets
  const openGopSyncRejected = openPackets.filter(
    (p) => p.flags.includes('K') && !isPipAvcIdr(openBytes, +p.pos, +p.size),
  ).length
  assert(
    openGopSyncRejected > 0,
    'expected actual sync-marked non-IDR packets in open-GOP negative control',
  )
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
  const opts = `x=${geometry.x}:y=${geometry.y}:eof_action=pass:repeatlast=0:enable='gte(n,11)*lt(n,83)'`
  const graph = stage + `[base][inset]overlay=${opts}[out]`
  const runToFile = (args) => run(ffmpeg, ['-nostdin', '-v', 'error', '-y', ...args])
  runToFile([
    '-i',
    output('base.mp4'),
    '-i',
    output('inset.mp4'),
    '-filter_complex_threads',
    '1',
    '-filter_complex',
    graph,
    ...enc,
    output('above.mp4'),
  ])
  // Read only the selected pixels from the file; avoid keeping a full decoded movie in Node.
  runToFile([
    '-i',
    output('above.mp4'),
    '-vf',
    'scale=in_color_matrix=bt709',
    '-pix_fmt',
    'rgb24',
    '-threads',
    '1',
    '-f',
    'rawvideo',
    output('reference.rgb'),
  ])
  const points = [
    [17, 34],
    ...Array.from({ length: 7 }, (_, i) => [13 + i * 12, 13]),
    [geometry.x + 16, geometry.y + 25],
    ...Array.from({ length: 7 }, (_, i) => [geometry.x + 6 + i * 6, geometry.y + 6]),
  ]
  server = createServer((req, res) => {
    const name = req.url.slice(1)
    res.setHeader('Cache-Control', 'no-store')
    if (!name) {
      res.setHeader('Content-Type', 'text/html')
      res.end(`<!doctype html><canvas width="${W}" height="${H}"></canvas>`)
    } else if (name === 'deny.mp4') {
      res.writeHead(403).end()
    } else if (name === 'corrupt.mp4') {
      const damaged = Buffer.from(readFileSync(output('inset.mp4')))
      damaged[inspections.inset.groups[0].packets[0].pos + 5] ^= 1
      res.end(damaged)
    } else if (name === 'slow.mp4') {
      setTimeout(() => res.end(readFileSync(output('inset.mp4'))), 120)
    } else if (name === 'inset.mp4' || name === 'base.mp4') {
      res.end(readFileSync(output(name)))
    } else res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ executablePath: process.env.CHROME })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const answer = await page.evaluate(
    async ({ inspections, projects, geometry, points, N }) => {
      const canvas = document.querySelector('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const clear = () => ctx.clearRect(0, 0, canvas.width, canvas.height)
      const sample = () =>
        points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)))
      let held = 0,
        charged = 0,
        peakFrames = 0,
        peakBytes = 0,
        peakPackets = 0,
        gopDecodes = 0
      const windows = new Map()
      const active = new Set()
      let epoch = 0
      function stop() {
        epoch++
        for (const decoder of active) decoder.close()
        active.clear()
        for (const window of windows.values()) release(window)
        windows.clear()
        clear()
      }
      function release(window) {
        for (const f of window.frames.values()) {
          f.close()
          charged -= window.cost
          held--
        }
        window.frames.clear()
      }
      async function load(id, url = '/' + id + '.mp4') {
        const response = await fetch(url)
        if (!response.ok) throw Error('unavailable')
        const media = new Uint8Array(await response.arrayBuffer())
        const spec = inspections[id]
        const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', media))]
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
        if (sha !== spec.digest || media.byteLength !== spec.bytes) throw Error('pin mismatch')
        return { ...spec, media }
      }
      const loaded = { base: await load('base'), inset: await load('inset') }
      async function windowFor(id, wanted, token) {
        if (token !== epoch) throw Error('superseded')
        const spec = loaded[id]
        if (!spec) throw Error('missing source')
        const group = spec.groups.find(({ first, end }) => wanted >= first && wanted < end)
        if (!group) throw Error('missing group')
        const previous = windows.get(id)
        if (previous?.group === group) return previous
        if (previous) release(previous)
        const window = {
          group,
          frames: new Map(),
          cost: (projects[id].w + 64) * (projects[id].h + 64) * 4,
        }
        windows.set(id, window)
        const expected = new Set(group.packets.map((p) => p.timestamp))
        const decoderOptions = {
          codec: spec.codec,
          description: Uint8Array.from(spec.description),
          optimizeForLatency: true,
        }
        let error
        const decoder = new VideoDecoder({
          output(f) {
            if (
              token !== epoch ||
              !expected.delete(f.timestamp) ||
              f.displayWidth !== projects[id].w ||
              f.displayHeight !== projects[id].h ||
              charged + window.cost > 48 * 1024 * 1024
            ) {
              f.close()
              error = Error('unexpected or over-budget decoded frame')
              return
            }
            window.frames.set(f.timestamp, f)
            held++
            charged += window.cost
            peakFrames = Math.max(peakFrames, held)
            peakBytes = Math.max(peakBytes, charged)
          },
          error(e) {
            error = e
          },
        })
        active.add(decoder)
        try {
          decoder.configure(decoderOptions)
          gopDecodes++
          for (const p of group.packets) {
            decoder.decode(
              new EncodedVideoChunk({
                timestamp: p.timestamp,
                type: p.key ? 'key' : 'delta',
                data: spec.media.subarray(p.pos, p.pos + p.size),
              }),
            )
            peakPackets = Math.max(peakPackets, decoder.decodeQueueSize)
          }
          await decoder.flush()
          if (token !== epoch || error || expected.size) throw error ?? Error('incomplete decode')
          return window
        } catch (err) {
          release(window)
          if (windows.get(id) === window) windows.delete(id)
          throw err
        } finally {
          active.delete(decoder)
          if (decoder.state !== 'closed') decoder.close()
        }
      }
      async function paint(f, token = epoch) {
        const wanted = [['base', f]]
        if (
          f >= projects.inset.timelineStartFrame &&
          f < projects.inset.timelineStartFrame + projects.inset.durationFrames
        )
          wanted.push([
            'inset',
            f - projects.inset.timelineStartFrame + projects.inset.sourceInFrame,
          ])
        const images = []
        for (const [id, source] of wanted) {
          if (token !== epoch) return false
          const window = await windowFor(id, source, token)
          const image = window.frames.get(Math.round((source * 1e6) / 30))
          if (!image) throw Error('missing produced frame')
          images.push([id, image])
        }
        if (token !== epoch) return false
        clear()
        for (const [id, image] of images)
          if (id === 'base') ctx.drawImage(image, 0, 0)
          else ctx.drawImage(image, geometry.x, geometry.y, geometry.w, geometry.h)
        return true
      }
      const out = [],
        times = []
      for (const f of [
        N - 1,
        21,
        7,
        6,
        0,
        81,
        33,
        22,
        1,
        ...Array.from({ length: N }, (_, i) => i),
      ]) {
        const t = performance.now()
        if (!(await paint(f))) throw Error('missing preview')
        times.push(performance.now() - t)
        out[f] = sample()
      }
      stop()
      const live = []
      const begin = performance.now()
      for (let f = 0; f < N; f++) {
        const wait = begin + (f * 1000) / 30 - performance.now()
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        if (!(await paint(f))) throw Error('failed paired playback')
        live.push({ frame: f, lag: performance.now() - begin - (f * 1000) / 30, pixels: sample() })
      }
      stop()
      // A real queued decode is superseded before the output callback can paint.
      const late = paint(53).then(
        (ok) => !ok,
        () => true,
      )
      stop()
      const decodeCancelled = await late
      // Withhold an inset while an overlapping seek is pending. No layer is painted alone.
      const remembered = loaded.inset
      delete loaded.inset
      const missingBlocked = await paint(40).then(
        () => false,
        () => true,
      )
      const missingBlank = sample().every((p) => p.every((v) => !v))
      stop()
      const fetchTicket = epoch
      const delayed = load('inset', '/slow.mp4').then(async (source) => {
        if (fetchTicket !== epoch) return true
        loaded.inset = source
        return !(await paint(40, fetchTicket))
      })
      stop()
      const lateFetchRejected =
        (await delayed) && !loaded.inset && sample().every((p) => p.every((v) => !v))
      loaded.inset = remembered
      const denied = await load('inset', '/deny.mp4').then(
        () => false,
        () => true,
      )
      const corrupted = await load('inset', '/corrupt.mp4').then(
        () => false,
        () => true,
      )
      const sorted = times.sort((a, b) => a - b)
      return {
        out,
        live,
        held,
        charged,
        peakFrames,
        peakBytes,
        peakPackets,
        gopDecodes,
        decodeCancelled,
        missingBlocked,
        missingBlank,
        lateFetchRejected,
        denied,
        corrupted,
        activeDecoders: active.size,
        seekP95Ms: sorted[Math.floor(sorted.length * 0.95)],
        userAgent: navigator.userAgent,
      }
    },
    { inspections, projects, geometry, points, N },
  )
  const file = openSync(output('reference.rgb'), 'r')
  let comparisons = 0,
    maxDelta = 0
  const readBits = (p, start) =>
    p.slice(start, start + 7).reduce((id, [r], i) => id + (r > 128 ? 1 << i : 0), 0)
  try {
    for (let f = 0; f < N; f++) {
      const actual = answer.out[f]
      const offline = points.map(([x, y]) => {
        const pixel = Buffer.alloc(3)
        assert.equal(readSync(file, pixel, 0, 3, ((f * H + y) * W + x) * 3), 3)
        return [...pixel]
      })
      assert.equal(readBits(actual, 1), f)
      assert.equal(readBits(offline, 1), f)
      const relative = f - inset.timelineStartFrame
      if (relative >= 0 && relative < inset.durationFrames) {
        assert.equal(readBits(actual, 9), relative + inset.sourceInFrame)
        assert.equal(readBits(offline, 9), relative + inset.sourceInFrame)
      }
      assert.deepEqual(answer.live[f].pixels, actual)
      for (let p = 0; p < points.length; p++)
        for (let ch = 0; ch < 3; ch++) {
          const delta = Math.abs(actual[p][ch] - offline[p][ch])
          assert(delta <= 14, `frame=${f} point=${p} channel=${ch} delta=${delta}`)
          maxDelta = Math.max(maxDelta, delta)
          comparisons++
        }
    }
  } finally {
    closeSync(file)
  }
  for (const field of [
    'decodeCancelled',
    'missingBlocked',
    'missingBlank',
    'lateFetchRejected',
    'denied',
    'corrupted',
  ])
    assert(answer[field], field)
  assert.equal(answer.held, 0)
  assert.equal(answer.charged, 0)
  assert.equal(answer.activeDecoders, 0)
  assert(answer.peakFrames <= 12)
  assert(answer.peakPackets <= 6)
  const { out, live, ...metrics } = answer
  const lag = live.map((x) => x.lag).sort((a, b) => a - b)
  console.log(
    JSON.stringify(
      {
        ...metrics,
        frames: N,
        overlapFrames: inset.durationFrames,
        canvas: [W, H],
        openGopSyncRejected,
        encodedBytes: Object.values(inspections).map((s) => s.bytes),
        comparisons,
        maxDelta,
        playbackLagP95Ms: lag[Math.floor(lag.length * 0.95)],
        playbackLagMaxMs: lag.at(-1),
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
