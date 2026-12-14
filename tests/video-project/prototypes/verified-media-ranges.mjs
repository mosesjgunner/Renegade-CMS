import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

// Isolated proof only. Private-worker authority is an input, not established here.
// Endpoints are inclusive, matching mediaStorage.open.
const CHUNK = 256 * 1024
const MAX_MASTER = 64 * 1024 * 1024
const MAX_READ = 8 * 1024 * 1024
const MAX_RANGES = 120
const HEX = /^[a-f0-9]{64}$/
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fail = (code) => Object.assign(new Error(code), { code })
const validDigest = (s) => typeof s === 'string' && HEX.test(s)
const fixedEqual = (x, y) =>
  validDigest(x) && validDigest(y) && timingSafeEqual(Buffer.from(x, 'hex'), Buffer.from(y, 'hex'))

function context(master) {
  if (
    !master ||
    !Number.isSafeInteger(master.size) ||
    master.size < 1 ||
    master.size > MAX_MASTER ||
    !validDigest(master.checksum) ||
    !validDigest(master.pin) ||
    !validDigest(master.indexHash) ||
    master.profile !== 'avc-cfr30-closed-gop-proof-v1'
  ) {
    throw fail('UNSUPPORTED_MASTER')
  }
  return [master.pin, master.checksum, master.size, master.profile, master.indexHash]
}

function tag(secret, scope, chunks) {
  if (!Buffer.isBuffer(secret) || secret.length < 32) throw fail('RECEIPT_KEY_REQUIRED')
  return createHmac('sha256', secret)
    .update(JSON.stringify(['renegade-video-range-proof-v1', CHUNK, scope, chunks]))
    .digest('hex')
}

// Abort promptly even if a proof adapter leaves a read unresolved. Dispose late streams.
// The production adapter still needs transport-level cancellation for in-flight opens.
function abortable(work, signal, late = () => {}) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted()
        return work()
      })
      .then(
        (value) => {
          signal.removeEventListener('abort', abort)
          if (signal.aborted) {
            void Promise.resolve()
              .then(() => late(value))
              .catch(() => {})
            reject(signal.reason)
          } else resolve(value)
        },
        (error) => {
          signal.removeEventListener('abort', abort)
          reject(error)
        },
      )
  })
}

async function consume(open, first, last, signal, accept) {
  const stream = await abortable(
    () => open(first, last, signal),
    signal,
    (late) => late?.cancel(),
  )
  if (!stream) throw fail('SOURCE_UNAVAILABLE')
  const reader = stream.getReader()
  const expected = last - first + 1
  let read = 0
  let done = false
  try {
    while (true) {
      const result = await abortable(() => reader.read(), signal)
      if (result.done) break
      const bytes = result.value
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > expected - read) {
        throw fail('IMPOSSIBLE_RANGE_LENGTH')
      }
      accept(bytes, read)
      read += bytes.length
    }
    if (read !== expected) throw fail('INCOMPLETE_RANGE')
    done = true
  } finally {
    if (!done) {
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}

export async function attest({ master, open, secret, signal }) {
  const scope = context(master)
  const size = scope[2]
  const whole = createHash('sha256')
  let part = createHash('sha256')
  let filled = 0
  const chunks = []
  await consume(open, 0, size - 1, signal, (bytes) => {
    whole.update(bytes)
    for (let i = 0; i < bytes.length; ) {
      const need = Math.min(CHUNK - filled, bytes.length - i)
      part.update(bytes.subarray(i, i + need))
      i += need
      filled += need
      if (filled === CHUNK) {
        chunks.push(part.digest('hex'))
        part = createHash('sha256')
        filled = 0
      }
    }
  })
  if (filled) chunks.push(part.digest('hex'))
  signal.throwIfAborted()
  if (!fixedEqual(whole.digest('hex'), scope[1])) throw fail('MASTER_CHANGED')
  return { version: 1, chunks, tag: tag(secret, scope, chunks) }
}

export async function readVerified({ master, receipt, ranges, open, secret, signal }) {
  signal.throwIfAborted()
  const scope = context(master)
  const size = scope[2]
  const count = Math.ceil(size / CHUNK)
  if (receipt?.version !== 1 || !Array.isArray(receipt.chunks) || receipt.chunks.length !== count) {
    throw fail('INVALID_RECEIPT')
  }
  const hashes = [...receipt.chunks]
  if (!hashes.every(validDigest) || !fixedEqual(receipt.tag, tag(secret, scope, hashes))) {
    throw fail('INVALID_RECEIPT')
  }
  if (!Array.isArray(ranges) || ranges.length < 1 || ranges.length > MAX_RANGES) {
    throw fail('INVALID_RANGES')
  }
  const requested = []
  const needed = new Set()
  let output = 0
  for (const bounds of ranges) {
    if (!Array.isArray(bounds) || bounds.length !== 2) throw fail('INVALID_RANGES')
    const [first, last] = bounds
    if (
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first < 0 ||
      last < first ||
      last >= size
    ) {
      throw fail('INVALID_RANGES')
    }
    // Repeated spans may share physical reads but still incur output allocation.
    output += last - first + 1
    if (output > MAX_READ) throw fail('RANGE_BUDGET')
    requested.push([first, last])
    for (let id = Math.floor(first / CHUNK); id <= Math.floor(last / CHUNK); id++) needed.add(id)
  }
  const ids = [...needed].sort((a, b) => a - b)
  const bytes = ids.reduce((sum, id) => sum + Math.min(CHUNK, size - id * CHUNK), 0)
  if (bytes > MAX_READ) throw fail('RANGE_BUDGET')
  const groups = []
  for (const id of ids) {
    if (groups.at(-1)?.at(-1) === id - 1) groups.at(-1).push(id)
    else groups.push([id])
  }
  // Retained groups are request-local. No unverified bytes are returned to the caller.
  const verified = new Map()
  for (const group of groups) {
    const first = group[0] * CHUNK
    const last = Math.min(size, (group.at(-1) + 1) * CHUNK) - 1
    const body = Buffer.alloc(last - first + 1)
    await consume(open, first, last, signal, (chunk, read) => body.set(chunk, read))
    for (const id of group) {
      const offset = id * CHUNK - first
      const chunk = body.subarray(offset, offset + CHUNK)
      if (!fixedEqual(sha(chunk), hashes[id])) throw fail('CHANGED_CHUNK')
      verified.set(id, chunk)
    }
  }
  signal.throwIfAborted()
  return requested.map(([first, last]) => {
    const result = Buffer.alloc(last - first + 1)
    for (let i = first; i <= last; ) {
      const chunk = verified.get(Math.floor(i / CHUNK))
      const offset = i % CHUNK
      const take = Math.min(chunk.length - offset, last - i + 1)
      chunk.copy(result, i - first, offset, offset + take)
      i += take
    }
    return result
  })
}
