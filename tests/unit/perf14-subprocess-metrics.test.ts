import { spawn } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import {
  aggregateSubprocessMetrics,
  SubprocessSampler,
  trackSubprocess,
  type SubprocessMetrics,
} from '../../src/modules/core/subprocess-metrics'

const MB = 1024 * 1024

describe('PERF-12 subprocess instrumentation (F-B12, adopted PERF-14)', () => {
  it('measures peak RSS and CPU of a real child process through /proc', async () => {
    // A child that retains 48 MB of touched heap and burns CPU for
    // ~400 ms of wall time: both figures must show up in the sample.
    const child = spawn(
      process.execPath,
      [
        '-e',
        'globalThis.hog = Buffer.alloc(48 * 1024 * 1024, 1); const end = Date.now() + 400; while (Date.now() < end) {}',
      ],
      { stdio: 'ignore' },
    )
    const tracker = trackSubprocess(child, { intervalMs: 10 })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', () => resolve())
    })
    const metrics = tracker.stop()
    expect(metrics.accountingSource).toBe('proc')
    expect(metrics.samples).toBeGreaterThan(0)
    // Node's own baseline plus the retained 48 MB must be visible.
    expect(metrics.peakRssBytes).toBeGreaterThanOrEqual(48 * MB)
    expect(metrics.peakHwmBytes).toBeGreaterThanOrEqual(metrics.peakRssBytes)
    // A 400 ms busy loop accrues CPU time even under host contention.
    expect(metrics.cpuMs).toBeGreaterThanOrEqual(200)
    expect(metrics.wallMs).toBeGreaterThanOrEqual(300)
  }, 20_000)

  it('reports unavailable instead of inventing figures when /proc is absent', () => {
    const sampler = new SubprocessSampler(1, { procRoot: '/nonexistent-perf12-proc' })
    const metrics = sampler.stop()
    expect(metrics.accountingSource).toBe('unavailable')
    expect(metrics.peakRssBytes).toBe(0)
    expect(metrics.cpuMs).toBe(0)
    expect(metrics.samples).toBe(0)
  })

  it('reports unavailable for a pid that never existed', () => {
    const sampler = new SubprocessSampler(999_999_999)
    const metrics = sampler.stop()
    expect(metrics.accountingSource).toBe('unavailable')
    expect(metrics.samples).toBe(0)
  })

  it('aggregates sequential commands: max peak, summed CPU and wall', () => {
    const entry = (peak: number, cpu: number, wall: number): SubprocessMetrics => ({
      accountingSource: 'proc',
      peakRssBytes: peak,
      peakHwmBytes: peak,
      cpuMs: cpu,
      wallMs: wall,
      samples: 3,
    })
    const aggregate = aggregateSubprocessMetrics([entry(100, 10, 50), entry(250, 20, 70)])
    expect(aggregate.commands).toBe(2)
    expect(aggregate.peakRssBytes).toBe(250)
    expect(aggregate.cpuMs).toBe(30)
    expect(aggregate.wallMs).toBe(120)
    expect(aggregate.accountingSource).toBe('proc')
    expect(aggregateSubprocessMetrics([]).accountingSource).toBe('unavailable')
  })
})
