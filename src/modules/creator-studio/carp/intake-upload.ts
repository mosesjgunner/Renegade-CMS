/**
 * CARP-06 — browser client for the CARP-04 media intake contract.
 *
 * Speaks exactly the frozen contract published in
 * `src/modules/media/upload-staging.ts` (`mediaIntakeContract` v1):
 *
 * - `POST /api/media/sessions` creates a session (expected size,
 *   optional `sha256:` checksum, allowlisted filename); the server
 *   answers with its own chunk size (≤ 8 MiB) — the client never
 *   assumes one.
 * - Chunks go one at a time with `Content-Range: bytes a-b/total`
 *   and `x-upload-chunk-index`. A retry re-slices the identical byte
 *   range — the server refuses different bytes for a received chunk
 *   with 409, and this client treats any 409 as fatal rather than
 *   trying to overwrite.
 * - `GET` returns the received chunk indexes, so an interrupted
 *   upload resumes where it stopped instead of restarting.
 * - `POST /api/media/sessions/[id]` finalizes: the server assembles
 *   the chunks, re-verifies every chunk hash and the declared
 *   checksum, and only then does an asset exist. This client never
 *   claims verification — finalize's answer is the server's word.
 * - `DELETE` cancels the session.
 *
 * Fetch is injected so the whole state machine is unit-testable
 * without a server; the browser caller passes the global fetch.
 */

export const INTAKE_ROUTES = {
  createSession: '/api/media/sessions',
  session: (id: string) => `/api/media/sessions/${encodeURIComponent(id)}`,
} as const

export type IntakeSession = {
  id: string
  chunkSize: number
  state: string
  expiresAt?: string
  receivedChunks: number[]
  size?: number
}

export type IntakeSource = {
  size: number
  slice: (start: number, end: number) => Promise<Uint8Array>
}

type FetchLike = (
  url: string,
  init?: {
    method?: string
    headers?: Record<string, string>
    body?: unknown
    signal?: AbortSignal
  },
) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
  text: () => Promise<string>
}>

export class IntakeUploadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'IntakeUploadError'
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

async function responseJson(response: {
  json: () => Promise<unknown>
}): Promise<Record<string, unknown>> {
  try {
    return asRecord(await response.json())
  } catch {
    return {}
  }
}

async function requireOk(
  response: {
    ok: boolean
    status: number
    json: () => Promise<unknown>
    text: () => Promise<string>
  },
  action: string,
): Promise<Record<string, unknown>> {
  if (response.ok) return responseJson(response)
  const body = await responseJson(response)
  const message =
    typeof body.error === 'string' ? body.error : `${action} failed (${response.status}).`
  throw new IntakeUploadError(message, response.status)
}

const sessionFrom = (body: Record<string, unknown>): IntakeSession => {
  const session = asRecord(body.session)
  return {
    id: String(session.id ?? ''),
    chunkSize: Number(session.chunkSize ?? 0),
    state: String(session.state ?? ''),
    expiresAt: typeof session.expiresAt === 'string' ? session.expiresAt : undefined,
    receivedChunks: Array.isArray(session.receivedChunks)
      ? session.receivedChunks.map(Number).filter((index) => Number.isInteger(index) && index >= 0)
      : [],
    size: typeof session.size === 'number' ? session.size : undefined,
  }
}

export class IntakeUploadClient {
  constructor(
    private readonly fetchFn: FetchLike,
    private readonly baseUrl: string = '',
  ) {}

  async createSession(input: {
    siteId: string
    filename: string
    size: number
    checksum?: string
    title?: string
  }): Promise<IntakeSession> {
    const response = await this.fetchFn(`${this.baseUrl}${INTAKE_ROUTES.createSession}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scopeKind: 'site',
        siteId: input.siteId,
        filename: input.filename,
        size: input.size,
        ...(input.checksum ? { checksum: input.checksum } : {}),
        ...(input.title ? { title: input.title } : {}),
      }),
    })
    const session = sessionFrom(await requireOk(response, 'Create upload session'))
    if (!session.id || !session.chunkSize)
      throw new IntakeUploadError('The server returned an unusable upload session.')
    return session
  }

  async readSession(id: string): Promise<IntakeSession> {
    const response = await this.fetchFn(`${this.baseUrl}${INTAKE_ROUTES.session(id)}`)
    return sessionFrom(await requireOk(response, 'Read upload session'))
  }

  async cancelSession(id: string): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}${INTAKE_ROUTES.session(id)}`, {
      method: 'DELETE',
    })
    await requireOk(response, 'Cancel upload session')
  }

  async finalizeSession(id: string): Promise<{ assetId: string; url: string }> {
    const response = await this.fetchFn(`${this.baseUrl}${INTAKE_ROUTES.session(id)}`, {
      method: 'POST',
    })
    const body = await requireOk(response, 'Finalize upload')
    const asset = asRecord(body.asset)
    return { assetId: String(asset.id ?? ''), url: String(body.url ?? '') }
  }

  /**
   * Upload the whole source, resuming from the session's received
   * chunk indexes when `sessionId` names an existing session.
   * Progress reports bytes the server has acknowledged (a chunk
   * counts only after its 2xx), never bytes merely sent.
   */
  async upload(
    source: IntakeSource,
    input: {
      siteId: string
      filename: string
      checksum?: string
      title?: string
      sessionId?: string
      onProgress?: (acknowledgedBytes: number, totalBytes: number) => void
      signal?: AbortSignal
    },
  ): Promise<{ session: IntakeSession; assetId: string; url: string }> {
    let session = input.sessionId
      ? await this.readSession(input.sessionId)
      : await this.createSession({
          siteId: input.siteId,
          filename: input.filename,
          size: source.size,
          checksum: input.checksum,
          title: input.title,
        })
    if (session.state && session.state !== 'open' && session.state !== 'receiving')
      throw new IntakeUploadError(`Upload session is ${session.state}, not open.`)
    const chunkSize = session.chunkSize
    const chunkCount = Math.ceil(source.size / chunkSize)
    const received = new Set(session.receivedChunks)
    let acknowledged = [...received].reduce(
      (sum, index) => sum + Math.min(chunkSize, source.size - index * chunkSize),
      0,
    )
    input.onProgress?.(acknowledged, source.size)

    for (let index = 0; index < chunkCount; index++) {
      if (received.has(index)) continue
      if (input.signal?.aborted) throw new IntakeUploadError('Upload cancelled.')
      const start = index * chunkSize
      const end = Math.min(source.size, start + chunkSize)
      const bytes = await source.slice(start, end)
      const response = await this.fetchFn(`${this.baseUrl}${INTAKE_ROUTES.session(session.id)}`, {
        method: 'PATCH',
        headers: {
          'content-range': `bytes ${start}-${end - 1}/${source.size}`,
          'x-upload-chunk-index': String(index),
          'content-type': 'application/octet-stream',
        },
        body: bytes,
        signal: input.signal,
      })
      if (response.status === 409) {
        // The server already holds different bytes for this chunk, or
        // the session moved on. Never overwrite: surface it.
        const body = await responseJson(response)
        throw new IntakeUploadError(
          typeof body.error === 'string' ? body.error : 'Chunk conflict (409).',
          409,
        )
      }
      await requireOk(response, `Upload chunk ${index}`)
      acknowledged += bytes.byteLength
      input.onProgress?.(acknowledged, source.size)
    }

    const finalized = await this.finalizeSession(session.id)
    session = await this.readSession(session.id).catch(() => session)
    return { session, assetId: finalized.assetId, url: finalized.url }
  }
}

/** An IntakeSource over an in-memory byte array (tests, small files). */
export const memoryIntakeSource = (bytes: Uint8Array): IntakeSource => ({
  size: bytes.byteLength,
  slice: async (start, end) => bytes.slice(start, end),
})

/** An IntakeSource over a Blob/File — slices lazily, never loads the
 * whole file into memory. */
export const blobIntakeSource = (blob: Blob): IntakeSource => ({
  size: blob.size,
  slice: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
})
