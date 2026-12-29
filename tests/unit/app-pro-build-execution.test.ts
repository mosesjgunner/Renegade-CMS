import { describe, it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runWithBuildLease } from '@/modules/app-builder/build-execution-lifecycle'
import { runBuildProcess } from '@/modules/app-builder/run-build-process'
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
describe('bounded app executor lifecycle', () => {
  it('fences before launch and refuses a late result on lost lease', async () => {
    let called = false
    expect(
      await runWithBuildLease(
        async () => false,
        async () => {
          called = true
          return 'unexpected'
        },
      ),
    ).toEqual({ state: 'fenced' })
    expect(called).toBe(false)
    let beats = 0,
      aborted = false
    expect(
      await runWithBuildLease(
        async () => ++beats < 2,
        async (signal) => {
          signal.addEventListener('abort', () => {
            aborted = true
          })
          await sleep(100)
          return 'late'
        },
        { heartbeatMs: 20, maximumMs: 1000 },
      ),
    ).toEqual({ state: 'fenced' })
    expect(aborted).toBe(true)
  })
  it('aborts on timeout, verifies the final lease, and suppresses internal errors', async () => {
    expect(
      await runWithBuildLease(
        async () => true,
        async (signal) => {
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
          return 'late'
        },
        { heartbeatMs: 20, maximumMs: 100 },
      ),
    ).toEqual({ state: 'timeout' })
    let beats = 0
    expect(
      await runWithBuildLease(
        async () => ++beats === 1,
        async () => 'late',
      ),
    ).toEqual({ state: 'fenced' })
    expect(
      await runWithBuildLease(
        async () => true,
        async () => {
          throw Error('private error')
        },
      ),
    ).toEqual({ state: 'failed' })
    expect(
      await runWithBuildLease(
        async () => true,
        async () => 'result',
      ),
    ).toEqual({ state: 'completed', value: 'result' })
  })
  it.skipIf(process.platform === 'win32')(
    'runs fixed POSIX tools and kills the process group on timeout or abort',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'app-build-execution-'))
      const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', NODE_ENV: 'test' as const }
      try {
        expect(
          (await runBuildProcess('/bin/sh', ['-c', 'printf verified'], dir, env, 1000)).stdout,
        ).toBe('verified')
        await expect(
          runBuildProcess('/bin/sh', ['-c', 'sleep 30 & wait'], dir, env, 100),
        ).rejects.toThrow('timeout')
        const controller = new AbortController()
        const promise = runBuildProcess(
          '/bin/sh',
          ['-c', 'sleep 30 & wait'],
          dir,
          env,
          2000,
          controller.signal,
        )
        setTimeout(() => controller.abort(), 100)
        await expect(promise).rejects.toThrow('cancelled')
        await expect(
          runBuildProcess('/bin/sh', ['-c', 'echo unexpected'], dir, env, 2000, controller.signal),
        ).rejects.toThrow('cancelled')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  )
})
