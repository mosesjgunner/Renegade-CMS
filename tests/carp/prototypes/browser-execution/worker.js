// CARP-05A prototype — Worker-side WebCodecs qualification.
//
// Runs a bounded synthetic encode with strict resource accounting:
// every VideoFrame created here is closed here; the encode queue's
// high-water mark is measured via encoder.encodeQueueSize sampled
// before each encode; a run can be cancelled mid-flight, after
// which the encoder is closed and the partial chunk count is
// reported. Emits EncodedVideoChunk copies back to the page for
// the decode round-trip. No production code imports this file.

const state = { cancelled: false }

function makeFrame(index, width, height) {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  // Deterministic synthetic pattern: moving bar + frame counter
  // blocks, so a decode comparison can check the right frame came
  // back (coarse block colour, not pixel equality).
  ctx.fillStyle = '#101418'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#e8b13a'
  const x = Math.floor((index % 60) * (width / 60))
  ctx.fillRect(x, 0, Math.ceil(width / 60), height)
  ctx.fillStyle = index % 2 ? '#3aa655' : '#3868c9'
  ctx.fillRect(0, height - 40, width, 40)
  return new VideoFrame(canvas, { timestamp: index * 33333, duration: 33333 })
}

async function runEncode(cfg, frameCount) {
  const chunks = []
  let errors = 0
  const encoder = new VideoEncoder({
    output: (chunk) => {
      chunks.push(chunk)
    },
    error: () => {
      errors++
    },
  })
  encoder.configure(cfg)
  let highWater = 0
  let framesClosed = 0
  for (let i = 0; i < frameCount; i++) {
    if (state.cancelled) break
    highWater = Math.max(highWater, encoder.encodeQueueSize)
    const frame = makeFrame(i, cfg.width, cfg.height)
    try {
      encoder.encode(frame, { keyFrame: i % 30 === 0 })
    } finally {
      frame.close()
      framesClosed++
    }
    // Yield so the queue depth is real, not a tight loop artifact.
    if (i % 10 === 9) await new Promise((r) => setTimeout(r, 0))
  }
  const wasCancelled = state.cancelled
  if (!wasCancelled) await encoder.flush()
  try {
    encoder.close()
  } catch {
    /* already closed */
  }
  return { chunks, errors, highWater, framesClosed, wasCancelled }
}

self.onmessage = async (e) => {
  const msg = e.data
  if (msg.type === 'cancel') {
    state.cancelled = true
    return
  }
  if (msg.type !== 'run') return
  state.cancelled = false
  const started = performance.now()
  try {
    const r = await runEncode(msg.config, msg.frames)
    // Transfer chunk data out as plain records + byte copies so the
    // page can feed a decoder; EncodedVideoChunk is not cloneable
    // with its data intact across every browser, so copy explicitly.
    const out = []
    for (const c of r.chunks) {
      const buf = new ArrayBuffer(c.byteLength)
      c.copyTo(buf)
      out.push({ type: c.type, timestamp: c.timestamp, duration: c.duration, data: buf })
    }
    self.postMessage(
      {
        type: 'encoded',
        wallMs: Math.round(performance.now() - started),
        chunkCount: out.length,
        totalBytes: out.reduce((s, c) => s + c.data.byteLength, 0),
        queueHighWater: r.highWater,
        framesClosed: r.framesClosed,
        errors: r.errors,
        wasCancelled: r.wasCancelled,
        chunks: out,
      },
      out.map((c) => c.data),
    )
  } catch (err) {
    self.postMessage({ type: 'encode-failed', error: String((err && err.message) || err) })
  }
}
