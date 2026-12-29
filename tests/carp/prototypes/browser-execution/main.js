// CARP-05A prototype — page-side qualification driver.
//
// Collects, in order:
//   1. environment (secure context, UA, WebCodecs presence)
//   2. config support probes (H.264 encode/decode, AAC encode,
//      plus one deliberately unsupported config as the refusal path)
//   3. a Worker encode run (bounded queue, frame accounting)
//   4. a decode round-trip of the encoder's own chunks
//   5. a cancelled Worker run (cleanup path)
//   6. OPFS availability + storage estimate + a streamed write of
//      the encoded bytes, read back and byte-compared
// The full result lands on window.__CARP05A__ and is rendered as
// JSON into #out for the headless runner to scrape.

const result = {
  pass: 'tests/carp/prototypes/browser-execution',
  environment: {},
  probes: {},
  encode: null,
  decode: null,
  cancel: null,
  opfs: null,
  failures: [],
}
window.__CARP05A__ = result

const AVC_ENCODE = {
  codec: 'avc1.640028', // H.264 High, level 4.0
  width: 1280,
  height: 720,
  framerate: 30,
  bitrate: 2_500_000,
  avc: { format: 'avc' },
}
const AAC_ENCODE = {
  codec: 'mp4a.40.2',
  sampleRate: 48000,
  numberOfChannels: 2,
  bitrate: 128_000,
}
const ABSURD = {
  codec: 'avc1.640028',
  width: 16384,
  height: 16384,
  framerate: 240,
  bitrate: 400_000_000,
  avc: { format: 'avc' },
}

async function probe() {
  result.environment = {
    secureContext: window.isSecureContext,
    userAgent: navigator.userAgent,
    hasVideoEncoder: typeof VideoEncoder !== 'undefined',
    hasVideoDecoder: typeof VideoDecoder !== 'undefined',
    hasAudioEncoder: typeof AudioEncoder !== 'undefined',
    hasWorker: typeof Worker !== 'undefined',
    hasOPFS: !!(navigator.storage && navigator.storage.getDirectory),
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemory: navigator.deviceMemory ?? null,
  }
  if (typeof VideoEncoder !== 'undefined') {
    result.probes.avcEncode = await VideoEncoder.isConfigSupported(AVC_ENCODE).catch((e) => ({
      supported: false,
      error: String(e),
    }))
    result.probes.avcEncodeSupported = !!result.probes.avcEncode.supported
    result.probes.absurdRefused = !(
      await VideoEncoder.isConfigSupported(ABSURD).catch(() => ({ supported: true }))
    ).supported
  }
  if (typeof VideoDecoder !== 'undefined') {
    const dec = await VideoDecoder.isConfigSupported({
      codec: 'avc1.640028',
      codedWidth: 1280,
      codedHeight: 720,
    }).catch((e) => ({ supported: false, error: String(e) }))
    result.probes.avcDecodeSupported = !!dec.supported
  }
  if (typeof AudioEncoder !== 'undefined') {
    const aac = await AudioEncoder.isConfigSupported(AAC_ENCODE).catch((e) => ({
      supported: false,
      error: String(e),
    }))
    result.probes.aacEncodeSupported = !!aac.supported
  }
}

function runWorker(frames, cancelAfterMs) {
  return new Promise((resolve) => {
    const worker = new Worker('./worker.js')
    const timer = cancelAfterMs
      ? setTimeout(() => worker.postMessage({ type: 'cancel' }), cancelAfterMs)
      : null
    worker.onmessage = (e) => {
      if (timer) clearTimeout(timer)
      worker.terminate()
      resolve(e.data)
    }
    worker.onerror = (e) => {
      if (timer) clearTimeout(timer)
      worker.terminate()
      resolve({ type: 'worker-error', error: String(e.message || e) })
    }
    worker.postMessage({ type: 'run', config: AVC_ENCODE, frames })
  })
}

async function decodeRoundTrip(chunks, decoderConfig) {
  let decoded = 0
  let errors = 0
  const decoder = new VideoDecoder({
    output: (frame) => {
      decoded++
      frame.close()
    },
    error: () => {
      errors++
    },
  })
  decoder.configure(decoderConfig)
  for (const c of chunks) decoder.decode(new EncodedVideoChunk(c))
  await decoder.flush()
  decoder.close()
  return { decoded, errors }
}

async function opfsRoundTrip(bytes) {
  const root = await navigator.storage.getDirectory()
  const estimate = await navigator.storage.estimate()
  const handle = await root.getFileHandle('carp05a-out.mp4data', { create: true })
  const writable = await handle.createWritable()
  await writable.write(bytes)
  await writable.close()
  const file = await handle.getFile()
  const back = new Uint8Array(await file.arrayBuffer())
  const same = back.length === bytes.length && back.every((b, i) => b === bytes[i])
  await root.removeEntry('carp05a-out.mp4data')
  return { estimate, writtenBytes: bytes.length, readBackEqual: same }
}

async function main() {
  try {
    await probe()
    if (!result.environment.hasVideoEncoder || !result.probes.avcEncodeSupported) {
      result.failures.push('avc-encode-not-supported')
      return
    }
    const enc = await runWorker(90, 0)
    if (enc.type !== 'encoded') {
      result.failures.push(`encode-run:${enc.type}:${enc.error ?? ''}`)
      return
    }
    result.encode = {
      wallMs: enc.wallMs,
      chunkCount: enc.chunkCount,
      totalBytes: enc.totalBytes,
      queueHighWater: enc.queueHighWater,
      framesClosed: enc.framesClosed,
      errors: enc.errors,
    }
    if (enc.errors) result.failures.push('encode-errors')
    if (enc.framesClosed !== 90) result.failures.push('frame-accounting')

    const decoderConfig = result.probes.avcEncode.config
    if (decoderConfig) {
      result.decode = await decodeRoundTrip(enc.chunks, decoderConfig)
      if (result.decode.decoded !== 90)
        result.failures.push(`decode-count:${result.decode.decoded}`)
    } else {
      result.failures.push('no-decoder-config-from-encoder')
    }

    const cancelled = await runWorker(90, 25)
    result.cancel =
      cancelled.type === 'encoded'
        ? {
            wasCancelled: cancelled.wasCancelled,
            framesClosed: cancelled.framesClosed,
            chunkCount: cancelled.chunkCount,
          }
        : { wasCancelled: false, error: cancelled.error ?? cancelled.type }
    if (!result.cancel.wasCancelled) result.failures.push('cancel-not-honoured')

    if (result.environment.hasOPFS) {
      const bytes = new Uint8Array(enc.chunks.reduce((s, c) => s + c.data.byteLength, 0))
      let off = 0
      for (const c of enc.chunks) {
        bytes.set(new Uint8Array(c.data), off)
        off += c.data.byteLength
      }
      result.opfs = await opfsRoundTrip(bytes)
      if (!result.opfs.readBackEqual) result.failures.push('opfs-roundtrip')
    } else {
      result.opfs = { available: false }
    }
  } catch (err) {
    result.failures.push(`top-level:${String((err && err.message) || err)}`)
  } finally {
    document.getElementById('out').textContent = JSON.stringify(result, null, 2)
    document.title = 'CARP05A-DONE'
  }
}

main()
