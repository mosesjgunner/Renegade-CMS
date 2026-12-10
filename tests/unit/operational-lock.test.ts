import { spawn } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireOperationalLock,
  operationalLockPath,
  parseOperationalLock,
} from '../../src/scripts/operational-lock'

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise<void>((resolve) => child.once('exit', () => resolve()))
  return child.pid!
}

describe('operational lock', () => {
  afterEach(() => {
    delete process.env.RENEGADE_OPERATIONS_LOCK_PID
  })

  it('parses holder records and rejects garbage', () => {
    expect(
      parseOperationalLock('{"pid": 42, "operation": "upgrade", "startedAt": "2026-12-10"}'),
    ).toEqual({ pid: 42, operation: 'upgrade', startedAt: '2026-12-10' })
    expect(parseOperationalLock('not json')).toBeNull()
    expect(parseOperationalLock('{"pid": -1}')).toBeNull()
  })

  it('refuses a second holder while the first is alive, and frees on release', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'renegade-lock-'))
    const envFile = path.join(dir, '.env.production')
    const release = await acquireOperationalLock(envFile, 'upgrade')
    await expect(acquireOperationalLock(envFile, 'rollback')).rejects.toThrow(
      'Another operational command holds the lock',
    )
    await release()
    const releaseAgain = await acquireOperationalLock(envFile, 'rollback')
    await releaseAgain()
  })

  it('takes over a lock whose holder process is gone', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'renegade-lock-'))
    const envFile = path.join(dir, '.env.production')
    await writeFile(
      operationalLockPath(envFile),
      JSON.stringify({ pid: await deadPid(), operation: 'upgrade', startedAt: 'earlier' }),
    )
    const release = await acquireOperationalLock(envFile, 'backup')
    const holder = parseOperationalLock(await readFile(operationalLockPath(envFile), 'utf8'))
    expect(holder?.pid).toBe(process.pid)
    expect(holder?.operation).toBe('backup')
    await release()
  })

  it('lets a child of the lock holder inherit instead of contending', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'renegade-lock-'))
    const envFile = path.join(dir, '.env.production')
    // A live "parent" process holding the lock; this process plays the
    // child it spawned (e.g. the backup an upgrade creates).
    const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore',
    })
    try {
      await writeFile(
        operationalLockPath(envFile),
        JSON.stringify({ pid: parent.pid, operation: 'upgrade', startedAt: 'now' }),
      )
      process.env.RENEGADE_OPERATIONS_LOCK_PID = String(parent.pid)
      const childRelease = await acquireOperationalLock(envFile, 'backup')
      await childRelease()
      // The child's release must not remove the parent's lock.
      const holder = parseOperationalLock(await readFile(operationalLockPath(envFile), 'utf8'))
      expect(holder?.pid).toBe(parent.pid)
    } finally {
      parent.kill()
    }
  })
})
