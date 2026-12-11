import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { accountPipelineTmp } from '../../src/modules/operations/tmp-accounting'

const roots: string[] = []

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'perf12-tmp-accounting-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PERF-12 pipeline tmp accounting (F-B11, adopted PERF-14)', () => {
  it('accounts bytes per pipeline prefix and ignores everything else', async () => {
    const root = await makeRoot()
    const peaks = path.join(root, 'renegade-peaks-aaa')
    await mkdir(path.join(peaks, 'nested'), { recursive: true })
    await writeFile(path.join(peaks, 'a.bin'), Buffer.alloc(1000))
    await writeFile(path.join(peaks, 'nested', 'b.bin'), Buffer.alloc(500))
    const probe = path.join(root, 'renegade-video-probe-bbb')
    await mkdir(probe)
    await writeFile(path.join(probe, 'source.mp4'), Buffer.alloc(200))
    const video = path.join(root, 'renegade-video-ccc')
    await mkdir(video)
    await writeFile(path.join(video, 'source.mp4'), Buffer.alloc(300))
    // Not pipeline temp: an unrelated directory and a test-harness
    // prefix are both excluded by design.
    const other = path.join(root, 'someone-elses-dir')
    await mkdir(other)
    await writeFile(path.join(other, 'big.bin'), Buffer.alloc(9999))
    const harness = path.join(root, 'hard11-heartbeat-ddd')
    await mkdir(harness)
    await writeFile(path.join(harness, 'beat.json'), Buffer.alloc(888))

    const accounting = await accountPipelineTmp({ root })
    expect(accounting.totalEntries).toBe(3)
    expect(accounting.totalBytes).toBe(2000)
    expect(accounting.truncated).toBe(false)
    expect(accounting.unreadable).toBe(0)
    const byPrefix = new Map(accounting.byPrefix.map((entry) => [entry.prefix, entry]))
    expect(byPrefix.get('renegade-peaks-')).toEqual({
      prefix: 'renegade-peaks-',
      entries: 1,
      bytes: 1500,
    })
    // Longest-prefix match: probe dirs are not folded into renegade-video-.
    expect(byPrefix.get('renegade-video-probe-')?.bytes).toBe(200)
    expect(byPrefix.get('renegade-video-')?.bytes).toBe(300)
  })

  it('reports the oldest entry age from real mtimes', async () => {
    const root = await makeRoot()
    const dir = path.join(root, 'renegade-conform-old')
    await mkdir(dir)
    const file = path.join(dir, 'chunk.wav')
    await writeFile(file, Buffer.alloc(64))
    const now = Date.now()
    const past = new Date(now - 120_000)
    await utimes(file, past, past)
    await utimes(dir, past, past)
    const accounting = await accountPipelineTmp({ root, now })
    expect(accounting.oldestEntryAgeMs).not.toBeNull()
    expect(accounting.oldestEntryAgeMs!).toBeGreaterThanOrEqual(119_000)
    expect(accounting.oldestEntryAgeMs!).toBeLessThanOrEqual(121_000)
  })

  it('flags truncation when the entry cap is hit', async () => {
    const root = await makeRoot()
    for (const name of ['renegade-peaks-1', 'renegade-peaks-2', 'renegade-peaks-3']) {
      const dir = path.join(root, name)
      await mkdir(dir)
      await writeFile(path.join(dir, 'x.bin'), Buffer.alloc(10))
    }
    const accounting = await accountPipelineTmp({ root, maxEntries: 2 })
    expect(accounting.truncated).toBe(true)
  })

  it('tolerates dangling symlinks and a missing root without throwing', async () => {
    const root = await makeRoot()
    const dir = path.join(root, 'renegade-peaks-links')
    await mkdir(dir)
    await symlink(path.join(root, 'does-not-exist'), path.join(dir, 'dangling'))
    const accounting = await accountPipelineTmp({ root })
    expect(accounting.totalEntries).toBe(1)
    expect(accounting.unreadable).toBeGreaterThanOrEqual(1)

    const missing = await accountPipelineTmp({ root: path.join(root, 'no-such-dir') })
    expect(missing.totalEntries).toBe(0)
    expect(missing.totalBytes).toBe(0)
    expect(missing.unreadable).toBeGreaterThanOrEqual(1)
  })
})
