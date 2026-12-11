/**
 * PERF-14 (PERF-12 filing) — per-container pipeline tmp accounting.
 *
 * PERF-12's tmp accounting (tmp-accounting.ts) reads the temp root of
 * the process that runs it. In the composed deployment that is the
 * HOST's /tmp when the operator runs the status tool — but the worker
 * containers stage their pipeline intermediates in their own container
 * /tmp, which the host read cannot see. This module is the container
 * half: it builds the bounded enumeration command the status tool
 * runs inside each service container (`du -sk` per pipeline-prefixed
 * entry — available in both the glibc and busybox images this product
 * ships) and parses its output with the same prefix table.
 *
 * Container figures are APPROXIMATE by construction: `du` reports
 * allocated 1 KiB blocks, not exact file bytes, so `bytes` here is
 * KiB × 1024 and the account is flagged `approximate: true`. The host
 * read (tmp-accounting.ts) stays the exact figure for the host root.
 * Parsing never throws: malformed lines are counted and skipped,
 * because a status probe must stay useful on a sick box.
 */
import { PIPELINE_TMP_PREFIXES, type TmpPrefixAccount } from './tmp-accounting'

export type ContainerTmpAccount = {
  service: string
  totalEntries: number
  /** Allocated bytes (du KiB × 1024) — see the module note. */
  totalBytes: number
  byPrefix: TmpPrefixAccount[]
  approximate: true
  /** Output lines that could not be parsed and were skipped. */
  unparsed: number
}

/** Longest first: `renegade-video-probe-…` also starts with `renegade-video-`. */
const PREFIXES_LONGEST_FIRST = [...PIPELINE_TMP_PREFIXES].sort((a, b) => b.length - a.length)

export const pipelineTmpPrefixFor = (name: string): string | null => {
  for (const prefix of PREFIXES_LONGEST_FIRST) if (name.startsWith(prefix)) return prefix
  return null
}

/**
 * The `sh -c` body the status tool execs inside a container: one
 * `du -sk` line per pipeline-prefixed top-level /tmp entry. The
 * existence guard keeps unmatched globs (POSIX sh has no nullglob)
 * from producing errors; du failures are silenced per entry so one
 * unreadable directory cannot sink the whole enumeration.
 */
export const containerTmpCommand = (): string => {
  const globs = PIPELINE_TMP_PREFIXES.map((prefix) => `/tmp/${prefix}*`).join(' ')
  return `for d in ${globs}; do [ -e "$d" ] || continue; du -sk "$d" 2>/dev/null; done`
}

/** Parses `du -sk` output lines (`<KiB>\t<path>`) into a per-service account. */
export const parseContainerTmpOutput = (service: string, text: string): ContainerTmpAccount => {
  const byPrefix = new Map<string, TmpPrefixAccount>()
  let totalEntries = 0
  let totalBytes = 0
  let unparsed = 0
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = trimmed.match(/^(\d+)\s+(.+)$/)
    if (!match) {
      unparsed++
      continue
    }
    const entryPath = match[2].trim()
    const name = entryPath.split('/').pop() ?? ''
    const prefix = pipelineTmpPrefixFor(name)
    if (!prefix) {
      unparsed++
      continue
    }
    const bytes = Number(match[1]) * 1024
    let account = byPrefix.get(prefix)
    if (!account) {
      account = { prefix, entries: 0, bytes: 0 }
      byPrefix.set(prefix, account)
    }
    account.entries++
    account.bytes += bytes
    totalEntries++
    totalBytes += bytes
  }
  return {
    service,
    totalEntries,
    totalBytes,
    byPrefix: [...byPrefix.values()].sort((a, b) => a.prefix.localeCompare(b.prefix)),
    approximate: true,
    unparsed,
  }
}
