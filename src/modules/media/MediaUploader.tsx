'use client'

import { useId, useRef, useState } from 'react'

type Props = {
  siteId: string
  siteName?: string
  maxUploadBytes?: number
  onComplete?: (asset: { id: string; url: string }) => void
  accept?: string
}

type Phase =
  | 'checking'
  | 'uploading'
  | 'finalizing'
  | 'cancelling'
  | 'complete'
  | 'failed'
  | 'cancelled'

type Upload = {
  id: number
  name: string
  progress: number
  phase: Phase
  error?: string
  cancel?: () => void
  retry?: () => void
}

class UploadResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function readResponse(response: Response) {
  const body = await response.json().catch(() => null)
  if (!response.ok)
    throw new UploadResponseError(body?.error || 'The upload request failed.', response.status)
  return body
}

const digest = async (file: File) => {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

const phaseLabels: Record<Phase, string> = {
  checking: 'Checking file and looking for saved progress…',
  uploading: 'Uploading file',
  finalizing: 'File sent. Verifying and saving to the library…',
  cancelling: 'Cancelling upload…',
  complete: 'Saved to the library.',
  failed: 'Upload did not finish.',
  cancelled: 'Upload cancelled.',
}

/** Reusable, keyboard-accessible uploader. It exposes asset URLs, not storage locations. */
export function MediaUploader({ siteId, siteName, maxUploadBytes, onComplete, accept }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const helpId = useId()
  const nextId = useRef(0)
  const activeFiles = useRef(new Map<string, number>())
  const [uploads, setUploads] = useState<Upload[]>([])

  async function start(file: File, id: number, first: boolean, previousSession = '') {
    let stopped = false
    let finished = false
    let sessionId = ''
    let finalizing = false
    let creationUncertain = false
    let resumeKey = ''
    let identity = ''
    const update = (patch: Partial<Upload>) =>
      setUploads((all) => all.map((item) => (item.id === id ? { ...item, ...patch } : item)))
    const forget = () => {
      if (!resumeKey) return
      try {
        sessionStorage.removeItem(resumeKey)
      } catch {
        // Uploads also work when the browser blocks storage.
      }
    }
    const cancelSession = async () => {
      update({ phase: 'cancelling', error: undefined, cancel: undefined, retry: undefined })
      try {
        if (creationUncertain && !sessionId) {
          update({
            phase: 'failed',
            error:
              'Stopped before sending file bytes. The server did not confirm whether it opened a staging session; unused staging expires automatically.',
            retry,
          })
          return
        }
        if (sessionId) {
          const response = await fetch(`/api/media/sessions/${sessionId}`, { method: 'DELETE' })
          if (!response.ok && response.status !== 404) await readResponse(response)
        }
        forget()
        update({ phase: 'cancelled' })
      } catch {
        update({
          phase: 'failed',
          error:
            'Cancellation could not be confirmed. Check your connection, then try cancelling again or check the upload.',
          cancel: cancelSession,
          retry,
        })
      }
    }
    const cancel = () => {
      if (finished || finalizing) return
      stopped = true
      update({ phase: 'cancelling', error: undefined, cancel: undefined, retry: undefined })
    }
    const retry = () => void start(file, id, false, sessionId || previousSession)
    const initial: Upload = { id, name: file.name, progress: 0, phase: 'checking', cancel }
    if (first) setUploads((all) => [...all, initial])
    else update({ ...initial, error: undefined, retry: undefined })

    try {
      if (!file.size)
        throw new UploadResponseError('This file is empty. Choose a different file.', 413)
      if (maxUploadBytes && file.size > maxUploadBytes)
        throw new UploadResponseError(
          'This file is larger than this site allows. Choose a smaller file.',
          413,
        )
      const checksum = await digest(file)
      if (stopped) return
      // Scope cached session IDs to their file and site. The server still checks ownership.
      identity = `${checksum}:${file.name}`
      if (activeFiles.current.has(identity))
        throw new UploadResponseError(
          'This file is already uploading. Use the existing upload row.',
          409,
        )
      activeFiles.current.set(identity, id)
      resumeKey = `renegade.media-upload:${siteId}:${identity}`
      let remembered: string | null = previousSession || null
      try {
        remembered ||= sessionStorage.getItem(resumeKey)
      } catch {
        // Current-tab retry is still available when persistence is blocked.
      }

      let received = new Set<number>()
      let chunkSize = 0
      let finalizeOnly = false
      if (remembered) {
        const response = await fetch(`/api/media/sessions/${remembered}`)
        if ([403, 404, 410].includes(response.status)) {
          forget()
        } else {
          const { session } = await readResponse(response)
          if (
            ['open', 'failed', 'finalizing', 'completed'].includes(session.state) &&
            Number(session.expectedSize) === file.size
          ) {
            sessionId = remembered
            chunkSize = Number(session.chunkSize)
            received = new Set((session.receivedChunks ?? []).map(Number))
            finalizeOnly = ['finalizing', 'completed'].includes(session.state)
          } else forget()
        }
      }
      if (stopped) return
      if (!sessionId) {
        creationUncertain = true
        const response = await fetch('/api/media/sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            siteId,
            filename: file.name,
            title: file.name,
            size: file.size,
            checksum,
          }),
        })
        if (!response.ok && response.status < 500) creationUncertain = false
        const { session } = await readResponse(response)
        sessionId = session.id
        creationUncertain = false
        chunkSize = Number(session.chunkSize)
        try {
          sessionStorage.setItem(resumeKey, sessionId)
        } catch {
          // Server expiry reclaims abandoned staging.
        }
      }
      if (stopped) return
      if (!finalizeOnly) {
        if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0)
          throw new Error('The server did not return a valid upload session.')
        update({ phase: 'uploading' })
        for (let index = 0, offset = 0; offset < file.size; index++, offset += chunkSize) {
          if (stopped) return
          const end = Math.min(offset + chunkSize, file.size)
          if (!received.has(index)) {
            const response = await fetch(`/api/media/sessions/${sessionId}`, {
              method: 'PATCH',
              headers: {
                'content-range': `bytes ${offset}-${end - 1}/${file.size}`,
                'x-upload-chunk-index': String(index),
              },
              body: file.slice(offset, end),
            })
            if (!response.ok) await readResponse(response)
          }
          if (!stopped) update({ progress: Math.floor((end / file.size) * 100) })
        }
      }
      if (stopped) return
      finalizing = true
      update({ progress: 100, phase: 'finalizing', cancel: undefined })
      const body = await readResponse(
        await fetch(`/api/media/sessions/${sessionId}`, { method: 'POST' }),
      )
      forget()
      update({ phase: 'complete', retry: undefined })
      onComplete?.({ id: body.asset.id, url: body.url })
    } catch (error) {
      if (!stopped) {
        const status = error instanceof UploadResponseError ? error.status : undefined
        const reason =
          status === 413 ||
          status === 415 ||
          status === 422 ||
          status === 409 ||
          status === 429 ||
          status === 507
            ? error instanceof Error
              ? error.message
              : 'Choose a different file.'
            : status === 401 || status === 403
              ? 'Upload access was denied. Check your sign-in and site access, then retry.'
              : 'Check your connection, then retry. Saved chunks are reused when available.'
        update({
          phase: 'failed',
          error: reason,
          retry: [413, 415, 422].includes(status ?? 0) ? undefined : retry,
          cancel: sessionId ? cancelSession : undefined,
        })
      }
    } finally {
      finished = true
      if (stopped) await cancelSession()
      if (activeFiles.current.get(identity) === id) activeFiles.current.delete(identity)
    }
  }

  const select = (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) void start(file, ++nextId.current, true)
  }

  return (
    <section
      aria-label="Media uploader"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        select(event.dataTransfer.files)
      }}
    >
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple
        hidden
        onChange={(event) => {
          select(event.target.files)
          event.target.value = ''
        }}
      />
      <button type="button" aria-describedby={helpId} onClick={() => input.current?.click()}>
        Choose files or drop files here
      </button>
      <p id={helpId}>
        Upload target:{' '}
        {siteName ? `${siteName} Media Library` : 'the selected site’s Media Library'}. Supported
        files include images, PDF, audio, MP4 and VTT captions. Files are checked before they’re
        saved.
        {maxUploadBytes
          ? ` Limit: ${new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(maxUploadBytes / 1024 ** 2)} MiB per file.`
          : ''}{' '}
        If interrupted, retry or choose the same file again in this tab to resume saved chunks.
      </p>
      <ul>
        {uploads.map((upload) => (
          <li key={upload.id}>
            <p role="status">
              {upload.name}: {phaseLabels[upload.phase]}
            </p>
            {upload.phase === 'uploading' && (
              <progress
                aria-label={`Upload progress for ${upload.name}`}
                value={upload.progress}
                max={100}
              />
            )}
            {upload.error && <p role="alert">{upload.error}</p>}
            {upload.cancel && (
              <button
                type="button"
                aria-label={`Cancel upload of ${upload.name}`}
                onClick={upload.cancel}
              >
                Cancel upload
              </button>
            )}
            {upload.retry && (
              <button
                type="button"
                aria-label={`Retry upload of ${upload.name}`}
                onClick={upload.retry}
              >
                Retry upload
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
