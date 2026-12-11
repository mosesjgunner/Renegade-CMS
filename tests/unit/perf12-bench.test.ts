/**
 * PERF-12 BENCH harness (evidence copy lives in
 * docs/v1/perf/evidence/PERF-12/bench-perf12.tsx). Proves the F-B12
 * subprocess instrumentation end to end: a real ffmpeg transcode of a
 * generated fixture through LocalFfmpegVideoProcessor reports the
 * measured peak RSS and CPU time of every spawned command (probe +
 * baseline + HLS + poster + contact sheet). The gated assertions are
 * the deterministic facts — the aggregate exists, the accounting
 * source for the run is /proc, all five commands reported, and the
 * aggregate is positive. Short processes can finish before a useful sample.
 * The actual RSS/CPU numbers are host-dependent and are reported in
 * BENCH.md, never thresholded (the PERF-10/11 treatment).
 */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { resolveFfmpegBinary } from '@/modules/media/ffmpeg'
import { LocalFfmpegVideoProcessor, localVideoRecipe } from '@/modules/media/video'

const execFileAsync = promisify(execFile)

describe('PERF-12 bench', () => {
  it('instrumented transcode: probe + 4 ffmpeg commands report peak RSS and CPU', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'perf12-bench-'))
    try {
      const fixture = path.join(directory, 'fixture.mp4')
      await execFileAsync(resolveFfmpegBinary(), [
        '-hide_banner',
        '-nostdin',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=duration=6:size=640x360:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=6',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-c:a',
        'aac',
        '-shortest',
        fixture,
      ])
      const source = await readFile(fixture)
      const result = await new LocalFfmpegVideoProcessor().process({
        source,
        recipe: localVideoRecipe,
      })
      console.log('PERF12_BENCH_SUBPROCESS', JSON.stringify(result.subprocess))
      expect(result.outputs.length).toBeGreaterThanOrEqual(4)
      const subprocess = result.subprocess
      expect(subprocess).toBeDefined()
      expect(subprocess!.accountingSource).toBe('proc')
      expect(subprocess!.commands).toBe(5)
      expect(subprocess!.perCommand).toHaveLength(5)
      for (const entry of subprocess!.perCommand) {
        expect(entry.wallMs).toBeGreaterThanOrEqual(0)
        expect(entry.accountingSource).toBe(entry.samples > 0 ? 'proc' : 'unavailable')
        expect(entry.peakRssBytes).toBeGreaterThanOrEqual(0)
        expect(entry.cpuMs).toBeGreaterThanOrEqual(0)
        if (entry.samples === 0) {
          expect(entry.peakRssBytes).toBe(0)
          expect(entry.cpuMs).toBe(0)
        }
      }
      expect(subprocess!.peakRssBytes).toBe(
        Math.max(...subprocess!.perCommand.map((entry) => entry.peakRssBytes)),
      )
      expect(subprocess!.cpuMs).toBe(
        subprocess!.perCommand.reduce((total, entry) => total + entry.cpuMs, 0),
      )
      expect(subprocess!.peakRssBytes).toBeGreaterThan(10 * 1024 * 1024)
      expect(subprocess!.cpuMs).toBeGreaterThan(0)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 120_000)
})
