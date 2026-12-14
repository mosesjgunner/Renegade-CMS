import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mediaStorage } from '../../../src/modules/media/storage.ts'
import { attest, readVerified } from './verified-media-ranges.mjs'

const CHUNK = 256 * 1024
const object = 'private-test/site-asset-source.mp4'
const bytes = randomBytes(4 * 1024 * 1024 + 541)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const master = {
  size: bytes.length,
  checksum: hash(bytes),
  pin: hash('test source authority'),
  indexHash: hash('test decode map'),
  profile: 'avc-cfr30-closed-gop-proof-v1',
}
const ranges = [
  [CHUNK - 9, CHUNK + 2],
  [bytes.length - 93, bytes.length - 1],
]
const expected = ranges.map(([start, end]) => bytes.subarray(start, end + 1))

function using(storage) {
  const reads = []
  return {
    reads,
    input: {
      master,
      secret: randomBytes(32),
      signal: AbortSignal.timeout(5_000),
      open: (start, end) => {
        reads.push([start, end])
        return storage.open(object, start, end)
      },
    },
  }
}

test('Renegade local media adapter opens only the admitted chunk groups', async (t) => {
  const mediaDir = await mkdtemp(join(tmpdir(), 'renegade-media-range-adapter-'))
  t.after(() => rm(mediaDir, { recursive: true, force: true }))
  const storage = mediaStorage({ storage: { driver: 'local', mediaDir } })
  await storage.put(object, bytes, 'video/mp4')
  const { input, reads } = using(storage)
  const receipt = await attest(input)
  assert.deepEqual(reads.splice(0), [[0, bytes.length - 1]])
  assert.deepEqual(await readVerified({ ...input, receipt, ranges }), expected)
  assert.deepEqual(reads, [
    [0, 2 * CHUNK - 1],
    [16 * CHUNK, bytes.length - 1],
  ])
  const moved = Buffer.from(bytes)
  moved[bytes.length - 1] ^= 1
  await storage.put(object, moved, 'video/mp4')
  await assert.rejects(readVerified({ ...input, receipt, ranges }), { code: 'CHANGED_CHUNK' })
})

test('Renegade S3 adapter emits exact ranges to a loopback fixture; no provider contacted', async (t) => {
  let behavior = 'correct'
  const heard = []
  const server = createServer((request, response) => {
    const range = request.headers.range
    heard.push({ path: request.url, range })
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? []
    const actual = bytes.subarray(Number(start), Number(end) + 1)
    if (behavior === 'ignore') {
      response.writeHead(200)
      response.end('not ranged')
    } else if (behavior === 'wrong-bytes') {
      response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` })
      response.end(Buffer.alloc(actual.length))
    } else {
      response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` })
      response.end(actual)
    }
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')
  const storage = mediaStorage({
    storage: {
      driver: 's3',
      s3: {
        endpoint: `http://127.0.0.1:${server.address().port}`,
        region: 'test',
        bucket: 'proof',
        accessKeyId: 'local-fixture',
        secretAccessKey: 'local-fixture',
      },
    },
  })
  const { input } = using(storage)
  const receipt = await attest(input)
  assert.deepEqual(await readVerified({ ...input, receipt, ranges }), expected)
  assert.deepEqual(
    heard.splice(0).map((call) => call.range),
    [
      `bytes=0-${bytes.length - 1}`,
      `bytes=0-${2 * CHUNK - 1}`,
      `bytes=${16 * CHUNK}-${bytes.length - 1}`,
    ],
  )
  behavior = 'wrong-bytes'
  await assert.rejects(readVerified({ ...input, receipt, ranges }), { code: 'CHANGED_CHUNK' })
  behavior = 'ignore'
  await assert.rejects(
    readVerified({ ...input, receipt, ranges }),
    /did not honor the media byte range/,
  )
  assert(heard.every((call) => call.path === '/proof/' + object))
})

test(
  'real AVC input: near-EOF packet window uses bounded authenticated bytes',
  { skip: !process.env.RENEGADE_AVC_RANGE_FIXTURE },
  async (t) => {
    const { execFile } = await import('node:child_process')
    const { readFile } = await import('node:fs/promises')
    const { promisify } = await import('node:util')
    const filename = process.env.RENEGADE_AVC_RANGE_FIXTURE
    const source = await readFile(filename)
    assert.equal(source.subarray(4, 8).toString(), 'ftyp')
    const { stdout } = await promisify(execFile)('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_packets',
      '-show_entries',
      'packet=pos,size,flags',
      '-of',
      'json',
      filename,
    ])
    const packets = JSON.parse(stdout).packets
    assert.equal(packets.length, 1980)
    const key = packets.findLastIndex((packet) => packet.flags.includes('K'))
    assert.equal(packets.length - key, 60)
    const spans = packets.slice(key).map((packet) => {
      const from = Number(packet.pos)
      return [from, from + Number(packet.size) - 1]
    })
    const mediaDir = await mkdtemp(join(tmpdir(), 'renegade-avc-range-adapter-'))
    t.after(() => rm(mediaDir, { recursive: true, force: true }))
    const storage = mediaStorage({ storage: { driver: 'local', mediaDir } })
    await storage.put(object, source, 'video/mp4')
    const { input, reads } = using(storage)
    input.master = {
      ...master,
      size: source.length,
      checksum: hash(source),
      indexHash: hash(stdout),
    }
    const receipt = await attest(input)
    assert.deepEqual(reads.splice(0), [[0, source.length - 1]])
    const actual = await readVerified({ ...input, receipt, ranges: spans })
    assert.deepEqual(
      actual,
      spans.map(([from, to]) => source.subarray(from, to + 1)),
    )
    assert.equal(reads.length, 1)
    const [from, to] = reads[0]
    assert(from > source.length * 0.9 && to - from + 1 < source.length * 0.05)
    t.diagnostic(
      `Authenticated 60 packets in ${to - from + 1} of ${source.length} bytes, including chunk alignment`,
    )
  },
)
