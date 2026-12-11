/**
 * PERF-12 / F-B11 — pipeline temporary-storage accounting.
 *
 * Media, podcast and creator pipelines stage intermediates in
 * per-job directories under the OS temp root. Those bytes
 * were invisible to storage accounting: the operational status report
 * could say how much of the filesystem was free, but not how much of
 * the used space was pipeline temp — so a temp leak looked exactly
 * like media growth until the disk filled. This module accounts the
 * known pipeline prefixes: entry counts, total bytes, and the oldest
 * entry's age, per prefix and in total.
 *
 * The walk is bounded (entry and depth caps, with a `truncated` flag
 * when a cap is hit) and never throws: unreadable entries are skipped
 * and counted, because a status probe must stay useful on a sick box.
 * Accounting is read-only — removal of stranded directories is the
 * worker startup sweep's job, not this module's.
 *
 * The prefix list is the inventory of production temp-directory
 * call sites (media peaks/video, podcast render/conform/
 * transcription, creator studio, room-check). Test-harness prefixes (for example
 * `hard11-heartbeat-`) are deliberately excluded: they are not
 * product temp and counting them would inflate the product figure on
 * a development box.
 */
import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const PIPELINE_TMP_PREFIXES = [
  'renegade-peaks-',
  'renegade-video-',
  'renegade-video-probe-',
  'renegade-podcast-render-',
  'renegade-conform-',
  'renegade-creator-edit-',
  'renegade-edited-still-',
  'creator-dub-',
  'creator-transcript-',
  'studio-upload-',
  'pod14-transcribe-',
  'room-check-',
] as const

export type TmpPrefixAccount = {
  prefix: string
  entries: number
  bytes: number
}

export type TmpAccounting = {
  root: string
  totalEntries: number
  totalBytes: number
  /** Age of the oldest accounted entry, ms; null when nothing was found. */
  oldestEntryAgeMs: number | null
  byPrefix: TmpPrefixAccount[]
  /** True when an entry/depth cap stopped the walk early. */
  truncated: boolean
  /** Entries or files that could not be read and were skipped. */
  unreadable: number
}

export type TmpAccountingOptions = {
  /** Directory to account; defaults to the OS temp root. */
  root?: string
  /** Total directory entries to visit before truncating. */
  maxEntries?: number
  /** Maximum directory depth below an accounted entry. */
  maxDepth?: number
  now?: number
}

const DEFAULT_MAX_ENTRIES = 5_000
const DEFAULT_MAX_DEPTH = 4

/** Longest first: `renegade-video-probe-…` also starts with `renegade-video-`. */
const PREFIXES_LONGEST_FIRST = [...PIPELINE_TMP_PREFIXES].sort((a, b) => b.length - a.length)

const prefixFor = (name: string): string | null => {
  for (const prefix of PREFIXES_LONGEST_FIRST) if (name.startsWith(prefix)) return prefix
  return null
}

export async function accountPipelineTmp(
  options: TmpAccountingOptions = {},
): Promise<TmpAccounting> {
  const root = options.root ?? os.tmpdir()
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  const now = options.now ?? Date.now()
  const byPrefix = new Map<string, TmpPrefixAccount>()
  let totalEntries = 0
  let totalBytes = 0
  let oldestMtimeMs: number | null = null
  let visited = 0
  let truncated = false
  let unreadable = 0

  const accountFile = (size: number, mtimeMs: number) => {
    totalBytes += size
    if (oldestMtimeMs == null || mtimeMs < oldestMtimeMs) oldestMtimeMs = mtimeMs
  }

  const walk = async (
    directory: string,
    depth: number,
    account: TmpPrefixAccount,
  ): Promise<void> => {
    let names: string[]
    try {
      names = await readdir(directory)
    } catch {
      unreadable++
      return
    }
    for (const name of names) {
      if (visited >= maxEntries) {
        truncated = true
        return
      }
      visited++
      const entryPath = path.join(directory, name)
      let entryStat
      try {
        entryStat = await stat(entryPath)
      } catch {
        unreadable++
        continue
      }
      if (entryStat.isDirectory()) {
        if (depth < maxDepth) await walk(entryPath, depth + 1, account)
        else truncated = true
      } else if (entryStat.isFile()) {
        account.bytes += entryStat.size
        accountFile(entryStat.size, entryStat.mtimeMs)
      }
    }
  }

  let topLevel: string[] = []
  try {
    topLevel = await readdir(root)
  } catch {
    unreadable++
  }
  for (const name of topLevel) {
    const prefix = prefixFor(name)
    if (!prefix) continue
    if (visited >= maxEntries) {
      truncated = true
      break
    }
    visited++
    const entryPath = path.join(root, name)
    let entryStat
    try {
      entryStat = await stat(entryPath)
    } catch {
      unreadable++
      continue
    }
    let account = byPrefix.get(prefix)
    if (!account) {
      account = { prefix, entries: 0, bytes: 0 }
      byPrefix.set(prefix, account)
    }
    account.entries++
    totalEntries++
    if (entryStat.isDirectory()) {
      if (entryStat.mtimeMs != null) accountFile(0, entryStat.mtimeMs)
      await walk(entryPath, 1, account)
    } else if (entryStat.isFile()) {
      account.bytes += entryStat.size
      accountFile(entryStat.size, entryStat.mtimeMs)
    }
  }

  return {
    root,
    totalEntries,
    totalBytes,
    oldestEntryAgeMs: oldestMtimeMs == null ? null : Math.max(0, now - oldestMtimeMs),
    byPrefix: [...byPrefix.values()].sort((a, b) => a.prefix.localeCompare(b.prefix)),
    truncated,
    unreadable,
  }
}
