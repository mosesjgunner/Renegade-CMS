/**
 * PERF-14 (PERF-12 filing) — web-process event-loop delay instrumentation.
 *
 * Before this module, nothing in the product could say whether the web
 * process's event loop was stalling: the operations diagnostics `web`
 * section was a stub that reported `healthy` unconditionally, and the
 * only latency evidence lived outside the process (client timings).
 * This module keeps a `perf_hooks` event-loop-delay histogram for the
 * current process and exposes snapshots of it:
 *
 *   - mean / p50 / p95 / p99 / max delay in milliseconds, measured
 *     since process start (or the last `resetEventLoopStats()`).
 *
 * The histogram is a passive observer: `monitorEventLoopDelay` adds a
 * low-resolution timer (20 ms) and never blocks the loop it measures.
 * Snapshotting never throws — on a platform without the histogram the
 * result reports `available: false` with zeroed figures rather than
 * inventing numbers.
 *
 * Surfaced through the operator diagnostics snapshot
 * (`buildOperationsDiagnostics`), NOT the public health route: HC-114
 * pins that route to exactly `{ status: 'live' }`, and event-loop
 * internals are operator information, not a public contract.
 *
 * Dependency-free (node:perf_hooks only) and free of `process.env`
 * reads.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks'

export type EventLoopSnapshot = {
  available: boolean
  /** Mean event-loop delay, ms. */
  meanMs: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  /** Largest single observed delay, ms — the stall headline. */
  maxMs: number
}

const UNAVAILABLE: EventLoopSnapshot = {
  available: false,
  meanMs: 0,
  p50Ms: 0,
  p95Ms: 0,
  p99Ms: 0,
  maxMs: 0,
}

type DelayHistogram = ReturnType<typeof monitorEventLoopDelay>

let histogram: DelayHistogram | null = null

const ensureHistogram = (): DelayHistogram | null => {
  if (histogram) return histogram
  try {
    histogram = monitorEventLoopDelay({ resolution: 20 })
    histogram.enable()
    return histogram
  } catch {
    return null
  }
}

const nsToMs = (ns: number): number => Math.round((ns / 1e6) * 1000) / 1000

/** Current event-loop delay snapshot for this process. Never throws. */
export const eventLoopSnapshot = (): EventLoopSnapshot => {
  const active = ensureHistogram()
  if (!active) return { ...UNAVAILABLE }
  try {
    const figures = {
      meanMs: nsToMs(active.mean),
      p50Ms: nsToMs(active.percentile(50)),
      p95Ms: nsToMs(active.percentile(95)),
      p99Ms: nsToMs(active.percentile(99)),
      maxMs: nsToMs(active.max),
    }
    // Before the first sample lands the histogram reports NaN
    // percentiles; a snapshot with no reading behind it is reported
    // unavailable rather than dressed up as zeros.
    if (!Object.values(figures).every((value) => Number.isFinite(value))) {
      return { ...UNAVAILABLE }
    }
    return { available: true, ...figures }
  } catch {
    return { ...UNAVAILABLE }
  }
}

/** Restarts the measurement window (tests and windowed operator reads). */
export const resetEventLoopStats = (): void => {
  const active = ensureHistogram()
  try {
    active?.reset()
  } catch {
    // A failed reset leaves the previous window in place; snapshots
    // remain truthful about the window they cover.
  }
}
