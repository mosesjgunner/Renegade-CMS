import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mediaStorage } from '../../src/modules/media/storage'
import {
  qualifyLongEditProxySnapshot,
  readLongEditProxySnapshotWindow,
} from '../../src/modules/creator-studio/video-project/long-edit-proxy-snapshot'

const ff = promisify(execFile)
const dir = await mkdtemp(join(tmpdir(), 'renegade-long-snapshot-'))
const source = process.argv[2]
const vfr = process.argv[3]
assert(source && vfr, 'Pass the CFR and VFR fixtures from long-cfr-source-window.py')
const good = join(dir, 'tagged.mp4')
const signal = AbortSignal.timeout(60_000)
const secret = randomBytes(32).toString('hex')
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const pinFor = (bytes: Uint8Array) => ({
  versionKey: sha('synthetic site owner private master pin'),
  checksum: `sha256:${sha(bytes)}`,
  size: bytes.length,
})
const unsafe = /could not be verified/

try {
  await ff(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-i',
      source,
      '-map',
      '0:v:0',
      '-c:v',
      'copy',
      '-bsf:v',
      'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
      '-color_range',
      'tv',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-movflags',
      '+faststart+write_colr',
      good,
    ],
    { signal },
  )
  const bytes = await readFile(good)
  const original = await readFile(source)
  const pin = pinFor(bytes)
  const privateRoot = join(dir, 'storage')
  const key = 'synthetic-site/private-source.mp4'
  const storage = mediaStorage({
    storage: { driver: 'local', mediaDir: privateRoot },
  } as Parameters<typeof mediaStorage>[0])
  await storage.put(key, bytes, 'video/mp4')
  const receipt = await qualifyLongEditProxySnapshot(good, pin, secret, signal)
  assert(receipt.body.length < 256 * 1024)
  const reads: [number, number][] = []
  const open = (start: number, end: number) => {
    reads.push([start, end])
    return storage.open(key, start, end)
  }
  const window = { start: 1919, end: 1979 }
  const compile = (r = receipt, p = pin, s = secret) =>
    readLongEditProxySnapshotWindow(r, p, s, window, open, signal)
  const fragment = await compile()
  assert.equal(fragment.decodeFrames, 120)
  assert.equal(fragment.trimStart, 59)
  assert.equal(fragment.trimEnd, 119)
  assert.equal(reads.length, 1)
  const [[first, last]] = reads.splice(0)
  assert(first > bytes.length * 0.9 && last - first + 1 < bytes.length * 0.07)
  const stream = join(dir, 'window.h264')
  await writeFile(stream, fragment.annexB, { mode: 0o600 })
  const { stdout } = await ff(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-threads',
      '2',
      '-protocol_whitelist',
      'file',
      '-r',
      '30',
      '-f',
      'h264',
      '-i',
      stream,
      '-an',
      '-vf',
      `trim=start_frame=${fragment.trimStart}:end_frame=${fragment.trimEnd},crop=96:20:0:0,format=gray`,
      '-filter_threads',
      '1',
      '-threads',
      '1',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { signal, encoding: 'buffer', maxBuffer: 512 * 1024 },
  )
  assert.equal(stdout.length, (window.end - window.start) * 96 * 20)
  for (let i = 0; i < window.end - window.start; i++) {
    let id = 0
    for (let bit = 0; bit < 12; bit++)
      if (stdout[(i * 20 + 10) * 96 + bit * 8 + 4] > 128) id |= 1 << bit
    assert.equal(id, window.start + i)
  }
  await assert.rejects(compile({ ...receipt, body: receipt.body + ' ' }), unsafe)
  await assert.rejects(compile(receipt, { ...pin, versionKey: sha('different pin') }), unsafe)
  await assert.rejects(compile(receipt, pin, randomBytes(32).toString('hex')), unsafe)
  assert.deepEqual(reads, [])
  await assert.rejects(
    qualifyLongEditProxySnapshot(source, pinFor(original), secret, signal),
    unsafe,
  )
  await assert.rejects(
    qualifyLongEditProxySnapshot(vfr, pinFor(await readFile(vfr)), secret, signal),
    unsafe,
  )
  await assert.rejects(
    qualifyLongEditProxySnapshot(
      good,
      { ...pin, checksum: `sha256:${sha('wrong')}` },
      secret,
      signal,
    ),
    unsafe,
  )
  const changed = Buffer.from(bytes)
  changed[first + 20] ^= 1
  await storage.put(key, changed, 'video/mp4')
  await assert.rejects(compile(), unsafe)
  await storage.put(key, bytes, 'video/mp4')
  const replay = await compile()
  assert.deepEqual(replay.annexB, fragment.annexB)
  assert.deepEqual(await readFile(good), bytes)
  console.log({
    sourceBytes: bytes.length,
    receiptBytes: receipt.body.length,
    boundedReadBytes: last - first + 1,
    framesProven: 60,
  })
} finally {
  await rm(dir, { recursive: true, force: true })
}
