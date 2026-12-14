import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import type { Payload } from 'payload'
import type { AppConfig } from '../core/config'
import { mediaStorage } from '../media/storage'
import { editConflict, editHash, ownedEditSource, type Dependency } from './media-edit-projects'
import type { SubmissionActor } from './submission-targets'

export async function materializeEditSources(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  dependencies: readonly Dependency[],
  directory: string,
  signal: AbortSignal,
) {
  const files = new Map<string, { filename: string; mimeType: string }>()
  const storage = mediaStorage(config)
  for (const [index, expected] of dependencies.entries()) {
    const { key, dependency } = await ownedEditSource(payload, actor, expected.id)
    if (editHash(dependency) !== editHash(expected))
      throw editConflict('A source has changed since this version was saved.')
    const stream = await storage.open(key, 0, expected.size - 1)
    if (!stream) throw editConflict('A source is missing from storage.')
    const filename = `source-${index}`
    const hash = createHash('sha256')
    let count = 0
    await pipeline(
      Readable.fromWeb(stream as NodeReadableStream<Uint8Array>),
      async function* (chunks) {
        for await (const chunk of chunks) {
          count += chunk.length
          if (count > expected.size) throw editConflict('Source bytes exceed the saved size.')
          hash.update(chunk)
          yield chunk
        }
      },
      createWriteStream(path.join(directory, filename), { mode: 0o600 }),
      { signal },
    )
    if (count !== expected.size || `sha256:${hash.digest('hex')}` !== expected.checksum)
      throw editConflict('Source integrity verification failed.')
    files.set(expected.id, { filename, mimeType: expected.mimeType })
  }
  return files
}
