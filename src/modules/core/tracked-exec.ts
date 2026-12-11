/**
 * PERF-14 / F-B12 — `execFile` with subprocess instrumentation.
 *
 * Several adapters (creator-studio transcript assist, synthetic dub)
 * run operator-configured local commands through promisified
 * `execFile`, which hides the ChildProcess handle and therefore hid
 * those commands from the F-B12 sampler that `trackSubprocess`
 * (subprocess-metrics.ts) needs. This helper keeps execFile's exact
 * semantics — same options (timeout, maxBuffer), same error object on
 * failure, utf8 stdout/stderr — while attaching the sampler and
 * pushing the finished metrics into the caller's sink.
 *
 * Kept separate from subprocess-metrics.ts so that module stays
 * byte-identical to the copy PERF-12 shipped (the two lanes merge
 * without a conflict on the shared sampler).
 */
import { execFile, type ExecFileOptions } from 'node:child_process'

import { trackSubprocess, type SubprocessMetrics } from './subprocess-metrics'

export const execFileTracked = (
  command: string,
  args: string[],
  options: ExecFileOptions,
  metrics?: SubprocessMetrics[],
): Promise<{ stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, options, (error, stdout, stderr) => {
      metrics?.push(tracker.stop())
      if (error) reject(error)
      else resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
    const tracker = trackSubprocess(child)
  })
