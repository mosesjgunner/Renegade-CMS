/**
 * PERF-12 / F-B12 — subprocess resource instrumentation.
 *
 * Before this module, nothing in the product could say how much memory
 * or CPU a spawned subprocess (ffmpeg, ffprobe, …) actually used: the
 * media lane bounded subprocesses by wall-clock timeouts and output
 * caps, but peak RSS and CPU time were unmeasured, so the appliance
 * resource envelope had no per-subprocess evidence. This module
 * samples a child process and its descendants through Linux `/proc`:
 *
 *   - peak RSS — the maximum, over all samples, of the summed VmRSS of
 *     the process tree. This is a sampled lower bound on the true
 *     peak; `peakHwmBytes` (summed VmHWM, each process's own
 *     peak-so-far) is sampled alongside as an upper-bound companion.
 *   - CPU time — summed utime+stime of the tree at the last sample,
 *     converted with USER_HZ = 100 (the Linux value on every platform
 *     this product deploys to; `/proc` exposes no runtime query).
 *
 * Accounting is best-effort and never throws: on a platform without a
 * readable `/proc` (or when every sample misses a short-lived child)
 * the result reports `accountingSource: 'unavailable'` with zeroed
 * figures rather than inventing numbers. Sampling runs on an unref'd
 * interval, so an attached sampler can never keep a worker alive.
 *
 * Dependency-free (node:fs + node:child_process types only) and free
 * of `process.env` reads: configuration arrives as parameters.
 */
import type { ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

export type SubprocessMetrics = {
  accountingSource: 'proc' | 'unavailable'
  /** Max sampled sum of VmRSS across the process tree, in bytes. */
  peakRssBytes: number
  /** Max sampled sum of VmHWM across the process tree, in bytes. */
  peakHwmBytes: number
  /** Summed user+system CPU time of the tree at the final sample, ms. */
  cpuMs: number
  /** Wall-clock time between sampler start and stop, ms. */
  wallMs: number
  /** Number of samples that observed at least one tree process. */
  samples: number
}

export type SubprocessAggregate = {
  accountingSource: 'proc' | 'unavailable'
  commands: number
  /** Largest single-command peak RSS (commands run sequentially). */
  peakRssBytes: number
  /** Summed CPU time across all commands, ms. */
  cpuMs: number
  /** Summed wall time across all commands, ms. */
  wallMs: number
  perCommand: SubprocessMetrics[]
}

const USER_HZ = 100
const DEFAULT_INTERVAL_MS = 50
const DEFAULT_PROC_ROOT = '/proc'

type ProcessStat = {
  ppid: number
  cpuTicks: number
  rssBytes: number
  hwmBytes: number
}

/** Parses one `/proc/<pid>/stat` + `/status` pair; null when unreadable. */
const readProcessStat = (procRoot: string, pid: number): ProcessStat | null => {
  try {
    const stat = readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf8')
    // comm (field 2) is parenthesized and may itself contain spaces or
    // parentheses; everything after the LAST ')' is space-separated
    // fields starting at field 3 (state).
    const close = stat.lastIndexOf(')')
    if (close < 0) return null
    const fields = stat.slice(close + 2).split(' ')
    const ppid = Number(fields[1])
    const utime = Number(fields[11])
    const stime = Number(fields[12])
    if (!Number.isFinite(ppid) || !Number.isFinite(utime) || !Number.isFinite(stime)) return null
    let rssBytes = 0
    let hwmBytes = 0
    try {
      const status = readFileSync(path.join(procRoot, String(pid), 'status'), 'utf8')
      for (const line of status.split('\n')) {
        if (line.startsWith('VmRSS:')) rssBytes = Number(line.split(/\s+/)[1]) * 1024
        else if (line.startsWith('VmHWM:')) hwmBytes = Number(line.split(/\s+/)[1]) * 1024
      }
    } catch {
      // stat alone still yields CPU; RSS stays 0 for this process.
    }
    return { ppid, cpuTicks: utime + stime, rssBytes, hwmBytes }
  } catch {
    return null
  }
}

/** All pids in the tree rooted at `rootPid` (inclusive), via one /proc scan. */
const processTreePids = (procRoot: string, rootPid: number): number[] => {
  let names: string[]
  try {
    names = readdirSync(procRoot)
  } catch {
    return []
  }
  const parents = new Map<number, number>()
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    const stat = readProcessStat(procRoot, pid)
    if (stat) parents.set(pid, stat.ppid)
  }
  if (!parents.has(rootPid)) return []
  const tree = [rootPid]
  const seen = new Set(tree)
  for (let i = 0; i < tree.length; i++) {
    for (const [pid, ppid] of parents) {
      if (ppid === tree[i] && !seen.has(pid)) {
        seen.add(pid)
        tree.push(pid)
      }
    }
  }
  return tree
}

export type SubprocessSamplerOptions = {
  procRoot?: string
  intervalMs?: number
}

/**
 * Samples one process tree until `stop()` is called. Constructing the
 * sampler starts sampling immediately (including one synchronous
 * sample), so attach it as soon as the child is spawned.
 */
export class SubprocessSampler {
  private readonly procRoot: string
  private readonly available: boolean
  private readonly startedAt = Date.now()
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private peakRssBytes = 0
  private peakHwmBytes = 0
  private cpuTicks = 0
  private samples = 0

  constructor(
    private readonly rootPid: number,
    options: SubprocessSamplerOptions = {},
  ) {
    this.procRoot = options.procRoot ?? DEFAULT_PROC_ROOT
    this.available = existsSync(this.procRoot)
    if (!this.available) return
    this.sample()
    const intervalMs =
      Number.isFinite(options.intervalMs) && options.intervalMs! > 0
        ? options.intervalMs!
        : DEFAULT_INTERVAL_MS
    this.timer = setInterval(() => this.sample(), intervalMs)
    this.timer.unref?.()
  }

  private sample(): void {
    const pids = processTreePids(this.procRoot, this.rootPid)
    if (pids.length === 0) return
    let rss = 0
    let hwm = 0
    let cpu = 0
    let observed = 0
    for (const pid of pids) {
      const stat = readProcessStat(this.procRoot, pid)
      if (!stat) continue
      observed++
      rss += stat.rssBytes
      hwm += stat.hwmBytes
      cpu += stat.cpuTicks
    }
    if (observed === 0) return
    this.samples++
    if (rss > this.peakRssBytes) this.peakRssBytes = rss
    if (hwm > this.peakHwmBytes) this.peakHwmBytes = hwm
    if (cpu > this.cpuTicks) this.cpuTicks = cpu
  }

  /** Takes a final sample and returns the collected metrics. Idempotent. */
  stop(): SubprocessMetrics {
    if (!this.stopped) {
      this.stopped = true
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      if (this.available) this.sample()
    }
    return {
      accountingSource: this.available && this.samples > 0 ? 'proc' : 'unavailable',
      peakRssBytes: this.peakRssBytes,
      peakHwmBytes: this.peakHwmBytes,
      cpuMs: Math.round((this.cpuTicks * 1000) / USER_HZ),
      wallMs: Date.now() - this.startedAt,
      samples: this.samples,
    }
  }
}

/**
 * Attaches a sampler to a spawned child. Returns a handle whose
 * `stop()` is safe to call from the child's close/error handlers.
 */
export const trackSubprocess = (
  child: ChildProcess,
  options: SubprocessSamplerOptions = {},
): { stop: () => SubprocessMetrics } => {
  if (child.pid == null) {
    return {
      stop: () => ({
        accountingSource: 'unavailable',
        peakRssBytes: 0,
        peakHwmBytes: 0,
        cpuMs: 0,
        wallMs: 0,
        samples: 0,
      }),
    }
  }
  const sampler = new SubprocessSampler(child.pid, options)
  return { stop: () => sampler.stop() }
}

/** Combines sequential per-command metrics into one job-level summary. */
export const aggregateSubprocessMetrics = (
  perCommand: SubprocessMetrics[],
): SubprocessAggregate => ({
  accountingSource: perCommand.some((entry) => entry.accountingSource === 'proc')
    ? 'proc'
    : 'unavailable',
  commands: perCommand.length,
  peakRssBytes: perCommand.reduce((max, entry) => Math.max(max, entry.peakRssBytes), 0),
  cpuMs: perCommand.reduce((sum, entry) => sum + entry.cpuMs, 0),
  wallMs: perCommand.reduce((sum, entry) => sum + entry.wallMs, 0),
  perCommand,
})
