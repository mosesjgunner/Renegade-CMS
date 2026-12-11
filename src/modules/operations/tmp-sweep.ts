import { readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Worker-startup sweep for stranded pipeline temp directories
 * (PERF-11 F-B8).
 *
 * Every media/podcast/creator pipeline below creates its scratch
 * directory with mkdtemp under os.tmpdir() and removes it in a
 * `finally`. A SIGKILLed or crashed process never reaches the finally,
 * so its directory — potentially gigabytes of intermediate media —
 * strands forever; before this sweep nothing ever reaped them.
 *
 * Safety: the sweep runs once at worker startup and only removes
 * directories whose mtime is older than `minAgeMs` (default 2 hours).
 * A live sibling worker's active directory keeps a fresh mtime as its
 * pipeline creates files in it, and every individual subprocess in
 * these pipelines is bounded well under the default age (the longest
 * spawn cap is 30 minutes), so an in-flight directory cannot look
 * stranded. Removal failures are reported, never thrown — a sweep
 * problem must not block the worker.
 */
export const STRANDED_TEMP_PREFIXES = [
  'renegade-podcast-render-',
  'renegade-video-',
  'renegade-peaks-',
  'renegade-conform-',
  'renegade-creator-edit-',
  'renegade-edited-still-',
  'studio-upload-',
  'creator-dub-',
  'creator-transcript-',
  'room-check-',
  'pod14-transcribe-',
] as const

export const DEFAULT_TMP_SWEEP_MIN_AGE_MS = 2 * 60 * 60_000

export type TmpSweepReport = {
  scanned: number
  removed: string[]
  skippedRecent: number
  failures: Array<{ name: string; message: string }>
}

export async function sweepStrandedTempDirs(
  options: { tmpDir?: string; minAgeMs?: number; now?: number } = {},
): Promise<TmpSweepReport> {
  const tmpDir = options.tmpDir ?? os.tmpdir()
  const minAgeMs = options.minAgeMs ?? DEFAULT_TMP_SWEEP_MIN_AGE_MS
  const now = options.now ?? Date.now()
  const report: TmpSweepReport = { scanned: 0, removed: [], skippedRecent: 0, failures: [] }
  const entries = await readdir(tmpDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (!STRANDED_TEMP_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue
    report.scanned++
    const target = path.join(tmpDir, entry.name)
    try {
      const info = await stat(target)
      if (now - info.mtimeMs < minAgeMs) {
        report.skippedRecent++
        continue
      }
      await rm(target, { recursive: true, force: true })
      report.removed.push(entry.name)
    } catch (error) {
      report.failures.push({
        name: entry.name,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return report
}
