/**
 * Shared HTTP byte-range serving for media bytes (extracted from the
 * public media route in POD-03 so the token-scoped podcast enclosure
 * route reuses the exact same range semantics instead of duplicating
 * them). Pure helpers: callers own auth/entitlement checks and storage
 * lookups; this module only turns bytes + a Range header into a
 * 200 / 206 / 416 response.
 */

export type ByteRange = { from: number; to: number }

/**
 * Parses a single `bytes=` range header against a body length.
 * Returns the range, `null` for a malformed/unsatisfiable range
 * (caller answers 416), or `undefined` when no usable range was sent.
 */
export function parseByteRange(
  header: string | null,
  length: number,
): ByteRange | null | undefined {
  if (!header?.startsWith('bytes=')) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match) return null
  const start = match[1] ? Number(match[1]) : undefined
  const end = match[2] ? Number(match[2]) : undefined
  const from = start ?? (end === undefined ? 0 : Math.max(0, length - end))
  const to = start === undefined ? length - 1 : Math.min(end ?? length - 1, length - 1)
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > to || from >= length)
    return null
  return { from, to }
}

/**
 * Builds the response for a full media body, honouring the request's
 * Range header (206 + Content-Range) and If-None-Match (304) exactly
 * like the public `/media/[id]` original-bytes path.
 */
export function mediaBytesResponse(input: {
  bytes: Uint8Array
  mimeType: string
  checksum?: string
  rangeHeader: string | null
  ifNoneMatch?: string | null
  headers?: Record<string, string>
}): Response {
  const { bytes } = input
  const checksum = input.checksum ?? ''
  if (input.ifNoneMatch && checksum && input.ifNoneMatch === checksum) {
    return new Response(null, {
      status: 304,
      headers: { ...(input.headers ?? {}), ETag: checksum },
    })
  }
  const headers: Record<string, string> = {
    'Content-Type': input.mimeType,
    'Content-Length': String(bytes.byteLength),
    ...(input.headers ?? {}),
    ...(checksum ? { ETag: checksum } : {}),
    'X-Content-Type-Options': 'nosniff',
  }
  const range = parseByteRange(input.rangeHeader, bytes.byteLength)
  if (range === null)
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${bytes.byteLength}`, 'Accept-Ranges': 'bytes' },
    })
  if (range) {
    const body = bytes.slice(range.from, range.to + 1)
    return new Response(Buffer.from(body), {
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(body.byteLength),
        'Content-Range': `bytes ${range.from}-${range.to}/${bytes.byteLength}`,
        'Accept-Ranges': 'bytes',
      },
    })
  }
  headers['Accept-Ranges'] = 'bytes'
  return new Response(Buffer.from(bytes), { headers })
}

/** Bounded original-object serving. Authorization and key resolution are still
 * the caller's responsibility. Stat and open the verified range instead of
 * materializing the entire media file in memory. Exact stream length is checked
 * even if an adapter returns an unexpectedly short or oversized body. */
export async function streamOriginalMedia(input: {
  storage: {
    size(key: string): Promise<number | undefined>
    open(
      key: string,
      start: number,
      end: number,
      expectedTotal: number,
    ): Promise<ReadableStream<Uint8Array> | null>
  }
  key: string
  mimeType: string
  checksum?: string
  rangeHeader: string | null
  ifNoneMatch?: string | null
  head: boolean
  headers?: Record<string, string>
}): Promise<Response | undefined> {
  const size = await input.storage.size(input.key)
  if (size === undefined) return undefined
  if (!Number.isSafeInteger(size) || size < 0) throw Error('Invalid original media length.')
  const checksum = input.checksum ?? ''
  if (input.ifNoneMatch && checksum && input.ifNoneMatch === checksum)
    return new Response(null, {
      status: 304,
      headers: { ...(input.headers ?? {}), ETag: checksum },
    })
  const headers: Record<string, string> = {
    'Content-Type': input.mimeType,
    'Content-Length': String(size),
    ...(input.headers ?? {}),
    ...(checksum ? { ETag: checksum } : {}),
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  }
  const range = parseByteRange(input.rangeHeader, size)
  if (range === null)
    return new Response(null, {
      status: 416,
      headers: {
        ...(input.headers ?? {}),
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': 'bytes',
      },
    })
  const from = range?.from ?? 0,
    to = range?.to ?? size - 1,
    expected = to - from + 1
  headers['Content-Length'] = String(expected)
  if (range) headers['Content-Range'] = `bytes ${from}-${to}/${size}`
  const status = range ? 206 : 200
  if (input.head || expected === 0) return new Response(null, { status, headers })
  const stream = await input.storage.open(input.key, from, to, size)
  if (!stream) return undefined
  let count = 0
  const bounded = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        count += chunk.byteLength
        if (count > expected) throw Error('Original media range exceeded declared length.')
        controller.enqueue(chunk)
      },
      flush() {
        if (count !== expected) throw Error('Original media range ended early.')
      },
    }),
  )
  return new Response(bounded, { status, headers })
}
