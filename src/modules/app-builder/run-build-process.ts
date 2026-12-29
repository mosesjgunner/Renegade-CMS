import { spawn } from 'node:child_process'

/** Execute a fixed, internally selected tool in the already-isolated worker.
 * The caller must supply a minimal explicit environment. No shell, inherited
 * credentials or caller-controlled executable flags. Abort/timeout kill the
 * whole POSIX process group, including Gradle's single-use daemon. */
export function runBuildProcess(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
  terminationGraceMs = 0,
): Promise<{ stdout: string; stderr: string }> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 15 * 60 * 1000)
    return Promise.reject(Error('Invalid build process duration.'))
  if (
    !Number.isSafeInteger(terminationGraceMs) ||
    terminationGraceMs < 0 ||
    terminationGraceMs > 5000
  )
    return Promise.reject(Error('Invalid build process termination grace.'))
  if (signal?.aborted) return Promise.reject(Error('Build process cancelled.'))
  return new Promise((resolve, reject) => {
    // Linux is the qualified build host. Never imply tree cleanup on Windows.
    if (process.platform === 'win32') {
      reject(Error('Isolated POSIX build host required.'))
      return
    }
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: true,
    })
    let stdout = '',
      stderr = '',
      done = false,
      interruption: 'timeout' | 'cancelled' | null = null
    let forceKill: ReturnType<typeof setTimeout> | undefined
    const killGroup = (signal: NodeJS.Signals = 'SIGKILL') => {
      if (child.pid) {
        try {
          process.kill(-child.pid, signal)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(signal)
        }
      }
    }
    const cleanup = () => {
      clearTimeout(timer)
      if (forceKill) clearTimeout(forceKill)
      signal?.removeEventListener('abort', abort)
    }
    const stop = (kind: 'timeout' | 'cancelled') => {
      if (done || interruption) return
      interruption = kind
      if (terminationGraceMs) {
        // Only a trusted cooperative wrapper may receive a grace period to
        // abort its own separately spawned child groups before it exits.
        killGroup('SIGTERM')
        forceKill = setTimeout(() => killGroup(), terminationGraceMs)
      } else killGroup()
    }
    const abort = () => stop('cancelled'),
      timer = setTimeout(() => stop('timeout'), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    child.stdout.on('data', (c) => {
      stdout = (stdout + String(c)).slice(-64000)
    })
    child.stderr.on('data', (c) => {
      stderr = (stderr + String(c)).slice(-64000)
    })
    child.on('error', () => {
      if (done) return
      done = true
      cleanup()
      reject(Error('Build tool could not start.'))
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      cleanup()
      if (interruption) reject(Error('Build process ' + interruption + '.'))
      else if (code !== 0)
        reject(Error('Offline build tool failed (' + String(code) + '). ' + stderr.slice(-1500)))
      else resolve({ stdout, stderr })
    })
  })
}
