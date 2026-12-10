import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { captureDocker, has, runDocker, value, type ComposeTarget } from './operational-compose'
import {
  DEFAULT_WATCH_OPTIONS,
  emptyWatchState,
  evaluateWatch,
  parseComposePs,
  type WatchOptions,
  type WatchState,
} from './operational-watch-policy'

/**
 * HARD-11 / HC-100: the shipped restart-on-unhealthy watcher filed
 * forward by HARD-10 (HC-85). Compose restarts containers whose
 * process exits; this watcher covers the other failure — a container
 * that stays alive but reports `unhealthy` (a hung worker with a
 * stale heartbeat) — under the policy guards in
 * operational-watch-policy.ts (grace period, dependency awareness,
 * per-service restart budget with a latched operator alarm).
 *
 * Run it under any supervisor the operator already trusts (a systemd
 * service, a cron-invoked `--once`, or a long-lived shell):
 *
 *   npm run watch:operational -- --env-file .env.production
 *   npm run watch:operational -- --env-file .env.production --once --dry-run
 *
 * Every cycle prints one JSON line per decision to stdout, so the
 * watcher's own output is the operator-visible signal; alarms are
 * additionally latched in the state file until the service recovers.
 */

const target: ComposeTarget = {
  composeFile: value('--compose-file', 'compose.production.yaml')!,
  envFile: value('--env-file', '.env.production')!,
}

function boundedEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max)
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  return parsed
}

const options: WatchOptions = {
  graceMs: boundedEnv('WATCH_GRACE_MS', DEFAULT_WATCH_OPTIONS.graceMs, 10_000, 1_800_000),
  maxRestarts: boundedEnv('WATCH_MAX_RESTARTS', DEFAULT_WATCH_OPTIONS.maxRestarts, 1, 20),
  windowMs: boundedEnv('WATCH_WINDOW_MS', DEFAULT_WATCH_OPTIONS.windowMs, 60_000, 86_400_000),
  dependencyBlockers: DEFAULT_WATCH_OPTIONS.dependencyBlockers,
}
const intervalMs = boundedEnv('WATCH_INTERVAL_MS', 30_000, 5_000, 300_000)
const once = has('--once')
const dryRun = has('--dry-run')
const stateFile =
  value('--state-file') ??
  path.join(path.dirname(path.resolve(target.envFile)), '.renegade-watch-state.json')

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...fields }))
}

async function loadState(): Promise<WatchState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(stateFile, 'utf8'))
    if (
      parsed &&
      typeof parsed === 'object' &&
      (parsed as { version?: unknown }).version === 1 &&
      typeof (parsed as { services?: unknown }).services === 'object'
    )
      return parsed as WatchState
    log('operations.watch.state_reset', { reason: 'state file has an unexpected shape' })
  } catch {
    // A missing state file is the normal first run; a corrupt one is
    // reported by the shape check above on the next successful parse.
  }
  return emptyWatchState()
}

async function saveState(state: WatchState) {
  const temporary = `${stateFile}.tmp-${process.pid}`
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`)
  await rename(temporary, stateFile)
}

async function cycle() {
  let text: string
  try {
    text = await captureDocker(target, ['ps', '--format', 'json'])
  } catch (error) {
    // Daemon unreachable (or Docker absent): the watcher cannot know
    // anything, so it does nothing — and says so, every cycle, rather
    // than guessing at restarts it cannot verify.
    log('operations.watch.daemon_unreachable', {
      error: error instanceof Error ? error.message : String(error),
    })
    return
  }
  const snapshot = parseComposePs(text)
  const state = await loadState()
  const { decisions, state: nextState } = evaluateWatch(snapshot, state, new Date(), options)
  for (const decision of decisions) {
    if (decision.action === 'restart') {
      if (dryRun) {
        log('operations.watch.restart_dry_run', {
          service: decision.service,
          reason: decision.reason,
        })
        continue
      }
      try {
        await runDocker(target, ['restart', decision.service])
        log('operations.watch.restart', { service: decision.service, reason: decision.reason })
      } catch (error) {
        log('operations.watch.restart_failed', {
          service: decision.service,
          reason: decision.reason,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    } else if (decision.action === 'alarm') {
      log('operations.watch.alarm', { service: decision.service, reason: decision.reason })
    } else if (decision.action === 'suppressed') {
      log('operations.watch.suppressed', { service: decision.service, reason: decision.reason })
    }
  }
  if (!dryRun) await saveState(nextState)
}

log('operations.watch.started', {
  composeFile: target.composeFile,
  envFile: target.envFile,
  stateFile,
  once,
  dryRun,
  ...options,
  dependencyBlockers: undefined,
})

await cycle()
if (!once) {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    await cycle()
  }
}
