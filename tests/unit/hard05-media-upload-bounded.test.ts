import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/(frontend)/api/media/upload/route'
import { uploadMedia } from '@/modules/media/workflow'

/**
 * HARD-05 / F-7 (P3): POST /api/media/upload used to check only the
 * DECLARED Content-Length and then buffer the entire body via
 * formData()/file.arrayBuffer() — a chunked or lying-length oversized
 * body was fully buffered before the workflow's real cap applied.
 * The route now reads the body through readBoundedUploadBody (the
 * bounded streaming reader the studio upload paths use), so an
 * oversized body is refused 413 as soon as it crosses the cap.
 *
 * Against the old implementation the chunked/lying-length requests
 * below are handed to formData() and fail as unparseable (400), not
 * 413, so those tests fail pre-fix. The happy-path test pins the
 * external contract (201 + { asset, url }) both ways.
 */

vi.mock('@payload-config', () => ({ default: {} }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({
    auth: vi.fn(async () => ({ user: { id: 'user-1' } })),
  })),
}))

vi.mock('@/modules/core/config', () => ({
  loadConfig: () => ({ storage: { maxUploadBytes: 1024 } }),
}))

vi.mock('@/modules/media/workflow', () => ({
  MediaWorkflowError: class MediaWorkflowError extends Error {
    constructor(
      message: string,
      readonly status = 400,
    ) {
      super(message)
    }
  },
  uploadMedia: vi.fn(async () => ({ id: 'asset-1' })),
}))

const uploadUrl = 'http://localhost/api/media/upload'
// Route cap: maxUploadBytes (1024) + 1 MB multipart slack.
const CAP = 1024 + 1_000_000

const chunkedRequest = (totalBytes: number, headers: Record<string, string> = {}) => {
  const chunk = new Uint8Array(256 * 1024)
  let sent = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close()
        return
      }
      const next = Math.min(chunk.byteLength, totalBytes - sent)
      controller.enqueue(chunk.subarray(0, next))
      sent += next
    },
  })
  return new Request(uploadUrl, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=hard05', ...headers },
    body: stream,
    // Node's fetch requires duplex for stream request bodies.
    duplex: 'half',
  } as RequestInit & { duplex: 'half' })
}

describe('HARD-05 F-7 media upload bounded body', () => {
  beforeEach(() => {
    vi.mocked(uploadMedia).mockClear()
  })

  it('refuses a chunked oversized body with 413 without invoking the workflow', async () => {
    const response = await POST(chunkedRequest(CAP + 256 * 1024))
    expect(response.status).toBe(413)
    expect(uploadMedia).not.toHaveBeenCalled()
  })

  it('refuses a lying Content-Length body with 413 once the real bytes cross the cap', async () => {
    const response = await POST(chunkedRequest(CAP + 256 * 1024, { 'content-length': '64' }))
    expect(response.status).toBe(413)
    expect(uploadMedia).not.toHaveBeenCalled()
  })

  it('keeps the happy-path contract: a valid multipart upload returns 201 { asset, url }', async () => {
    const form = new FormData()
    form.set('siteId', 'site-1')
    form.set('file', new File([new Uint8Array([1, 2, 3, 4])], 'pic.png', { type: 'image/png' }))
    const request = new Request(uploadUrl, { method: 'POST', body: form })
    const response = await POST(request)
    expect(response.status).toBe(201)
    await expect(response.json()).resolves.toEqual({
      asset: { id: 'asset-1' },
      url: '/media/asset-1',
    })
    expect(uploadMedia).toHaveBeenCalledTimes(1)
    const input = vi.mocked(uploadMedia).mock.calls[0][2] as unknown as {
      bytes: Uint8Array
      originalFilename: string
    }
    expect(Array.from(input.bytes)).toEqual([1, 2, 3, 4])
    expect(input.originalFilename).toBe('pic.png')
  })
})
