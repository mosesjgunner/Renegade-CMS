import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { attest, readVerified } from './verified-media-ranges.mjs'

const CHUNK = 256 * 1024
const hash = (value) => createHash('sha256').update(value).digest('hex')
const goodSignal = () => new AbortController().signal
const bytes = randomBytes(12 * 1024 * 1024 + 731)
const secret = randomBytes(32)
const master = {
  size: bytes.length,
  checksum: hash(bytes),
  pin: hash('synthetic site-and-version authority'),
  indexHash: hash('trusted packet map'),
  profile: 'avc-cfr30-closed-gop-proof-v1',
}
const one = (chunk) =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(chunk)
      controller.close()
    },
  })

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'renegade-private-range-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'master')
  await writeFile(file, bytes, { mode: 0o600 })
  const opened = []
  const open = (start, end, signal) => {
    opened.push([start, end])
    return Readable.toWeb(createReadStream(file, { start, end, signal }))
  }
  const input = { master, secret, open, signal: goodSignal() }
  const receipt = await attest(input)
  assert.deepEqual(opened.splice(0), [[0, bytes.length - 1]])
  assert.equal(receipt.chunks.length, 49)
  assert.equal(receipt.chunks.at(-1), hash(bytes.subarray(48 * CHUNK)))
  const read = (ranges, overrides = {}) => readVerified({ ...input, receipt, ranges, ...overrides })
  return { opened, read, receipt, input, file }
}

test('one full admission then exact, coalesced real disk reads; no global rescan', async (t) => {
  const { opened, read } = await fixture(t)
  const ranges = [
    [CHUNK - 11, CHUNK + 31],
    [CHUNK + 10, CHUNK + 20],
    [CHUNK * 2 + 10, CHUNK * 2 + 29],
    [bytes.length - 2, bytes.length - 1],
    [0, 0],
  ]
  assert.deepEqual(
    await read(ranges),
    ranges.map(([a, b]) => bytes.subarray(a, b + 1)),
  )
  assert.deepEqual(opened.splice(0), [
    [0, CHUNK * 3 - 1],
    [CHUNK * 48, bytes.length - 1],
  ])
  // A second request still owns only its own verified chunks.
  await read([[CHUNK + 2, CHUNK + 2]])
  assert.deepEqual(opened, [[CHUNK, CHUNK * 2 - 1]])
})

test('receipt binds trusted source version, index, profile, size and key before I/O', async (t) => {
  const { receipt, read, opened } = await fixture(t)
  const range = [[0, 20]]
  for (const override of [
    { master: { ...master, pin: hash('different tenant or version') } },
    { master: { ...master, indexHash: hash('different packet map') } },
    { master: { ...master, size: master.size - 1 } },
    { master: { ...master, checksum: hash('different original') } },
    { receipt: { ...receipt, chunks: [hash('other'), ...receipt.chunks.slice(1)] } },
    { receipt: { ...receipt, tag: hash('different tag') } },
    { secret: randomBytes(32) },
  ]) {
    await assert.rejects(read(range, override), { code: 'INVALID_RECEIPT' })
  }
  await assert.rejects(read(range, { master: { ...master, profile: 'other' } }), {
    code: 'UNSUPPORTED_MASTER',
  })
  assert.deepEqual(opened, [])
})

test('same-length replacements: touched bytes fail; no claim about untouched bytes', async (t) => {
  const { file, opened, read, input } = await fixture(t)
  const replacement = Buffer.from(bytes)
  replacement[CHUNK * 30 + 5] ^= 1
  await writeFile(file, replacement)
  const first = await read([[0, 99]])
  assert.deepEqual(first[0], bytes.subarray(0, 100))
  assert.deepEqual(opened.splice(0), [[0, CHUNK - 1]])
  // Includes a good window before the corrupted one; no partial result is returned.
  await assert.rejects(
    read([
      [0, 99],
      [CHUNK * 30, CHUNK * 30 + 4],
    ]),
    {
      code: 'CHANGED_CHUNK',
    },
  )
  await assert.rejects(attest(input), { code: 'MASTER_CHANGED' })
})

test('short, missing, oversized and interrupted storage responses fail closed', async (t) => {
  const { read } = await fixture(t)
  const range = [[0, 8]]
  await assert.rejects(read(range, { open: () => null }), { code: 'SOURCE_UNAVAILABLE' })
  await assert.rejects(read(range, { open: () => one(bytes.subarray(0, CHUNK - 1)) }), {
    code: 'INCOMPLETE_RANGE',
  })
  await assert.rejects(read(range, { open: () => one(bytes.subarray(0, CHUNK + 1)) }), {
    code: 'IMPOSSIBLE_RANGE_LENGTH',
  })
  await assert.rejects(
    read(range, {
      open: () => new ReadableStream({ pull: (c) => c.error(new Error('backing unavailable')) }),
    }),
    /backing unavailable/,
  )
})

test('output duplication and scattered overread independently hit budget before I/O', async (t) => {
  const { read, opened } = await fixture(t)
  const overOutput = Array.from({ length: 6 }, () => [0, CHUNK * 6 - 1])
  const overRead = Array.from({ length: 33 }, (_, i) => [i * CHUNK, i * CHUNK])
  await assert.rejects(read(overOutput), { code: 'RANGE_BUDGET' })
  await assert.rejects(read(overRead), { code: 'RANGE_BUDGET' })
  for (const bad of [[[0, master.size]], [[1, 0]], [[-1, 0]], [[0, 1.5]], []]) {
    await assert.rejects(read(bad), { code: 'INVALID_RANGES' })
  }
  assert.deepEqual(opened, [])
})

test('aborting a stalled range cancels its reader and forbids bytes', async (t) => {
  const { read } = await fixture(t)
  const controller = new AbortController()
  let cancelled = false
  let start
  const pulling = new Promise((resolve) => (start = resolve))
  const reading = read([[0, 8]], {
    signal: controller.signal,
    open: () =>
      new ReadableStream({
        pull() {
          start()
          return new Promise(() => {})
        },
        cancel() {
          cancelled = true
        },
      }),
  })
  await pulling
  controller.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  assert.equal(cancelled, true)
})

test('aborting a stalled open releases a late-returned stream', async (t) => {
  const { read } = await fixture(t)
  const controller = new AbortController()
  let release
  let started
  let cleaned
  const begin = new Promise((resolve) => (started = resolve))
  const cleanup = new Promise((resolve) => (cleaned = resolve))
  const reading = read([[0, 8]], {
    signal: controller.signal,
    open: () =>
      new Promise((resolve) => {
        release = resolve
        started()
      }),
  })
  await begin
  controller.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  release(new ReadableStream({ cancel: cleaned }))
  await cleanup
})
