import { open, readFile, rm } from 'node:fs/promises'
import { rmSync } from 'node:fs'

/**
 * HARD-10 / F-06: the operational verbs (backup, restore, upgrade,
 * rollback, maintenance) mutate the same installation. Before this
 * lock, two concurrent invocations interleaved pull/stop/migrate/start
 * freely — only the migration lock timeout protected the database.
 *
 * The lock is a file next to the target env file (`<envFile>.operations.lock`)
 * created exclusively and recording the holder's pid, operation and
 * start time. A lock whose holder is gone is stale and is taken over;
 * a lock held by a live process refuses the second command, naming the
 * holder. A child operational script spawned by a lock holder (upgrade
 * creating its backup) inherits the holder's pid via
 * RENEGADE_OPERATIONS_LOCK_PID and proceeds without taking a second
 * lock — and never releases the parent's.
 */
export type OperationalLockHolder = {
  pid: number
  operation: string
  startedAt: string
}

export function operationalLockPath(envFile: string) {
  return `${envFile}.operations.lock`
}

export function parseOperationalLock(text: string): OperationalLockHolder | null {
  try {
    const parsed = JSON.parse(text) as Partial<OperationalLockHolder>
    if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0)
      return null
    return {
      pid: parsed.pid,
      operation: typeof parsed.operation === 'string' ? parsed.operation : 'unknown',
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : 'unknown',
    }
  } catch {
    return null
  }
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function acquireOperationalLock(
  envFile: string,
  operation: string,
): Promise<() => Promise<void>> {
  const lockPath = operationalLockPath(envFile)

  const inheritedPid = Number(process.env.RENEGADE_OPERATIONS_LOCK_PID)
  if (Number.isInteger(inheritedPid) && inheritedPid > 0 && inheritedPid !== process.pid) {
    try {
      const holder = parseOperationalLock(await readFile(lockPath, 'utf8'))
      if (holder?.pid === inheritedPid) return async () => undefined
    } catch {
      // No readable lock file: fall through and take our own lock.
    }
  }

  const holder: OperationalLockHolder = {
    pid: process.pid,
    operation,
    startedAt: new Date().toISOString(),
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx')
      try {
        await handle.writeFile(JSON.stringify(holder))
      } finally {
        await handle.close()
      }
      // Best-effort cleanup if the process dies without releasing.
      process.once('exit', () => {
        try {
          rmSync(lockPath)
        } catch {
          // The lock is stale-checked by pid on the next run.
        }
      })
      // Children spawned from here (e.g. upgrade creating its backup)
      // inherit the lock instead of contending for it.
      process.env.RENEGADE_OPERATIONS_LOCK_PID = String(process.pid)
      let released = false
      return async () => {
        if (released) return
        released = true
        await rm(lockPath, { force: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let existing: OperationalLockHolder | null = null
      try {
        existing = parseOperationalLock(await readFile(lockPath, 'utf8'))
      } catch {
        existing = null
      }
      if (existing && processIsAlive(existing.pid))
        throw new Error(
          `Another operational command holds the lock for ${envFile}: ${existing.operation} (pid ${existing.pid}, started ${existing.startedAt}). Wait for it to finish. If that process is gone, delete ${lockPath}.`,
        )
      // Stale or unreadable lock: the holder is gone. Take it over once.
      await rm(lockPath, { force: true })
    }
  }
  throw new Error(`Could not acquire the operational lock at ${lockPath}.`)
}
