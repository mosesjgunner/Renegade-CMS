import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localMediaStorage } from '@/modules/media/storage'
import { streamOriginalMedia } from '@/modules/media/range-serving'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('bounded original media serving for native podcast playback', () => {
  it('reads a tiny range of a sparse 1GiB file without loading the original', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'renegade-public-media-range-'))
    dirs.push(dir)
    const size = 1024 * 1024 * 1024,
      offset = size - 4
    const file = await open(join(dir, 'audio.bin'), 'wx')
    try {
      await file.truncate(size)
      await file.write(Buffer.from([3, 1, 4, 1]), 0, 4, offset)
    } finally {
      await file.close()
    }
    const storage = localMediaStorage(dir)
    const fullRead = vi
      .spyOn(storage, 'get')
      .mockRejectedValue(new Error('whole-file read forbidden'))
    const result = await streamOriginalMedia({
      storage,
      key: 'audio.bin',
      mimeType: 'audio/mpeg',
      checksum: 'sha256:fixture',
      rangeHeader: 'bytes=' + offset + '-',
      head: false,
      headers: { 'Cache-Control': 'public, max-age=0, must-revalidate' },
    })
    expect(result?.status).toBe(206)
    expect(result?.headers.get('Content-Range')).toBe(
      'bytes ' + offset + '-' + (size - 1) + '/' + size,
    )
    expect(result?.headers.get('Content-Length')).toBe('4')
    expect(Buffer.from(await result!.arrayBuffer())).toEqual(Buffer.from([3, 1, 4, 1]))
    expect(fullRead).not.toHaveBeenCalled()
    const head = await streamOriginalMedia({
      storage,
      key: 'audio.bin',
      mimeType: 'audio/mpeg',
      rangeHeader: null,
      head: true,
    })
    expect(head?.status).toBe(200)
    expect(head?.headers.get('Content-Length')).toBe(String(size))
    expect(head?.body).toBeNull()
    expect(fullRead).not.toHaveBeenCalled()
  })
  it('returns 416/304/missing and rejects a changed range object without opening its body', async () => {
    const storage = { size: vi.fn(async () => 10), open: vi.fn(async () => null) }
    const args = {
      storage,
      key: 'fixture',
      mimeType: 'audio/mpeg',
      checksum: 'sha256:fixture',
      head: false,
    }
    const invalid = await streamOriginalMedia({ ...args, rangeHeader: 'bytes=20-' })
    expect(invalid?.status).toBe(416)
    expect(invalid?.headers.get('Content-Range')).toBe('bytes */10')
    const cached = await streamOriginalMedia({
      ...args,
      rangeHeader: 'bytes=0-2',
      ifNoneMatch: 'sha256:fixture',
    })
    expect(cached?.status).toBe(304)
    expect(storage.open).not.toHaveBeenCalled()
    expect(await streamOriginalMedia({ ...args, rangeHeader: 'bytes=0-2' })).toBeUndefined()
    expect(storage.open).toHaveBeenCalledWith('fixture', 0, 2, 10)
  })
  it('fails short or oversized streams and propagates downstream cancellation', async () => {
    for (const bytes of [Uint8Array.from([1, 2]), Uint8Array.from([1, 2, 3, 4])]) {
      const storage = {
        size: async () => 10,
        open: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes)
              controller.close()
            },
          }),
      }
      const result = await streamOriginalMedia({
        storage,
        key: 'fixture',
        mimeType: 'audio/mpeg',
        head: false,
        rangeHeader: 'bytes=0-2',
      })
      await expect(result!.arrayBuffer()).rejects.toThrow(/declared length|ended early/)
    }
    const cancel = vi.fn()
    const storage = {
      size: async () => 10,
      open: async () => new ReadableStream<Uint8Array>({ pull() {}, cancel }),
    }
    const result = await streamOriginalMedia({
      storage,
      key: 'fixture',
      mimeType: 'audio/mpeg',
      head: false,
      rangeHeader: 'bytes=0-2',
    })
    await result!.body!.cancel('client left')
    expect(cancel).toHaveBeenCalledWith('client left')
  })
})
