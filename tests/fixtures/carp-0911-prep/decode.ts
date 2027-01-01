/**
 * CARP-09/11 prep — transport encoding for the binary fixtures.
 *
 * The two binary fixtures (`graphics/source.png`, `waveform/source.wav`)
 * are committed base64-encoded (`*.b64` companions) because the delivery
 * route for this repo is text-only and rejects raw binary files — the
 * same pattern as `handoff/platform/v1/assets/` (base64 + manifest).
 * The encoded forms are the committed source of truth for those bytes;
 * the raw files are materialized locally by `materializeBinaryFixtures`
 * (via `generate.ts --decode`, and automatically by the validation
 * suite's setup) and are gitignored, never tracked.
 *
 * Integrity is unchanged: the decoded bytes must match the SHA-256
 * digests pinned in `manifest.json`, which the validation suite checks.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const BINARY_FIXTURES = [
  { encoded: 'graphics/source.png.b64', raw: 'graphics/source.png' },
  { encoded: 'waveform/source.wav.b64', raw: 'waveform/source.wav' },
] as const

/** Base64, wrapped at 76 columns, LF line endings, trailing newline. */
export const encodeBase64 = (bytes: Uint8Array): string => {
  const base64 = Buffer.from(bytes).toString('base64')
  const lines = base64.match(/.{1,76}/g) ?? []
  return `${lines.join('\n')}\n`
}

export const decodeBase64 = (text: string): Buffer =>
  Buffer.from(text.replace(/\s+/g, ''), 'base64')

const fixtureDir = path.dirname(fileURLToPath(import.meta.url))

/**
 * Materialize every raw binary fixture from its committed `.b64` form.
 * Idempotent: always writes the exact encoded bytes.
 */
export async function materializeBinaryFixtures(baseDir: string = fixtureDir): Promise<void> {
  for (const { encoded, raw } of BINARY_FIXTURES) {
    const text = await readFile(path.join(baseDir, encoded), 'utf8')
    const target = path.join(baseDir, raw)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, decodeBase64(text))
  }
}
