/**
 * HARD-11 / HC-100..HC-102: restart-on-unhealthy watch policy.
 *
 * Docker Compose restarts a container whose process exits
 * (`restart: unless-stopped`), but nothing restarts a container whose
 * healthcheck merely reports `unhealthy` — a hung worker with a stale
 * heartbeat stayed down until an operator noticed (HARD-10 / HC-85
 * filed shipping a watcher to this pass). This module is the pure
 * decision core of `operational-watch`: given one `docker compose ps`
 * snapshot and the persisted watch state, it decides which services
 * to restart, which to alarm on, and which to leave alone. The CLI
 * shell (operational-watch.ts) owns Docker I/O and the state file;
 * everything here is deterministic and unit-tested.
 *
 * Three guards keep the watcher from becoming the outage:
 *
 * - Grace: a service must report unhealthy continuously for the whole
 *   grace period before the watcher acts, so a transient healthcheck
 *   failure (a slow cycle, a brief dependency blip) never restarts
 *   anything.
 * - Dependency awareness: when a service's dependency (in practice
 *   PostgreSQL) is itself not healthy, the dependent's unreadiness is
 *   explained by the dependency — restarting the dependent cannot fix
 *   it and a fleet-wide restart burst the moment the dependency
 *   returns is exactly a restart storm. The dependent's grace clock
 *   is reset while a blocker is down; the watcher acts on the
 *   dependency itself.
 * - Budget: each service gets a bounded number of watcher restarts
 *   per rolling window. On exhaustion the watcher stops restarting
 *   that service and raises a latched alarm (operator-visible signal)
 *   instead of looping forever against a service that is broken in a
 *   way a restart cannot fix. The alarm clears when the service
 *   reports healthy again.
 */

export type ServiceHealth = {
  service: string
  /** Compose container state, e.g. 'running', 'exited', 'restarting'. */
  state: string
  /** Healthcheck status: 'healthy' | 'unhealthy' | 'starting' | '' (no healthcheck). */
  health: string
}

export type WatchServiceState = {
  /** ISO timestamp since which the service has been continuously unhealthy. */
  unhealthySince?: string
  /** ISO timestamps of watcher-initiated restarts still inside the window. */
  restarts: string[]
  /** Latched when the restart budget ran out; cleared on recovery. */
  alarmed?: boolean
}

export type WatchState = {
  version: 1
  services: Record<string, WatchServiceState>
}

export type WatchOptions = {
  graceMs: number
  maxRestarts: number
  windowMs: number
  /** service -> services whose ill health suppresses restarting it. */
  dependencyBlockers: Readonly<Record<string, readonly string[]>>
}

/**
 * The production stack's dependency shape: every application service
 * reads PostgreSQL, and the web tier's readiness probe itself fails
 * when the database is down — so a database outage marks the whole
 * stack unhealthy without any of it being the dependents' fault.
 */
export const PRODUCTION_DEPENDENCY_BLOCKERS: Readonly<Record<string, readonly string[]>> = {
  'renegade-web': ['postgres'],
  'renegade-worker': ['postgres'],
  'email-account-worker': ['postgres'],
  'media-worker': ['postgres'],
  'media-heavy': ['postgres'],
}

export const DEFAULT_WATCH_OPTIONS: WatchOptions = {
  graceMs: 120_000,
  maxRestarts: 3,
  windowMs: 3_600_000,
  dependencyBlockers: PRODUCTION_DEPENDENCY_BLOCKERS,
}

export function emptyWatchState(): WatchState {
  return { version: 1, services: {} }
}

/**
 * Parse `docker compose ps --format json` output. Compose emits one
 * JSON object per line on some versions and a JSON array on others;
 * both are accepted. Unparseable lines are skipped, never thrown —
 * the watcher must degrade to "no information", not crash.
 */
export function parseComposePs(text: string): ServiceHealth[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  const rows: unknown[] = []
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) rows.push(...parsed)
    } catch {
      return []
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        rows.push(JSON.parse(line))
      } catch {
        // Skip the malformed line; the rest of the snapshot still counts.
      }
    }
  }
  const services: ServiceHealth[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    const service = typeof record.Service === 'string' ? record.Service : ''
    if (!service) continue
    services.push({
      service,
      state: typeof record.State === 'string' ? record.State.toLowerCase() : '',
      health: typeof record.Health === 'string' ? record.Health.toLowerCase() : '',
    })
  }
  return services
}

export type WatchDecision =
  | { action: 'restart'; service: string; reason: string }
  | { action: 'alarm'; service: string; reason: string }
  | { action: 'suppressed'; service: string; reason: string }
  | { action: 'none'; service: string; reason: string }

const isDown = (entry: ServiceHealth | undefined): boolean =>
  !entry || entry.state !== 'running' || entry.health === 'unhealthy'

export function evaluateWatch(
  snapshot: readonly ServiceHealth[],
  previous: WatchState,
  now: Date,
  options: WatchOptions = DEFAULT_WATCH_OPTIONS,
): { decisions: WatchDecision[]; state: WatchState } {
  const nowMs = now.getTime()
  const byService = new Map(snapshot.map((entry) => [entry.service, entry]))
  const next: WatchState = { version: 1, services: {} }
  const decisions: WatchDecision[] = []

  for (const entry of snapshot) {
    const prior: WatchServiceState = previous.services[entry.service] ?? { restarts: [] }
    const restarts = prior.restarts.filter((stamp) => {
      const at = Date.parse(stamp)
      return Number.isFinite(at) && nowMs - at < options.windowMs
    })
    const current: WatchServiceState = { restarts }

    if (entry.state !== 'running' || entry.health !== 'unhealthy') {
      // Not an actionable observation. A healthy report is a recovery:
      // it clears the grace clock and the latched alarm.
      if (entry.health === 'healthy' && prior.alarmed)
        decisions.push({
          action: 'none',
          service: entry.service,
          reason: 'recovered: service reports healthy again; alarm cleared',
        })
      next.services[entry.service] = current
      continue
    }

    // The service is running but unhealthy. Dependency check first: if
    // a blocker is down, this unreadiness is explained — suppress the
    // restart and reset the grace clock so recovery of the dependency
    // does not trigger a burst of dependent restarts.
    const downBlockers = (options.dependencyBlockers[entry.service] ?? []).filter((blocker) =>
      isDown(byService.get(blocker)),
    )
    if (downBlockers.length) {
      decisions.push({
        action: 'suppressed',
        service: entry.service,
        reason: `dependency not healthy: ${downBlockers.join(', ')}; restart suppressed and grace clock reset`,
      })
      next.services[entry.service] = current
      continue
    }

    const sinceMs = prior.unhealthySince ? Date.parse(prior.unhealthySince) : NaN
    if (!Number.isFinite(sinceMs)) {
      current.unhealthySince = now.toISOString()
      decisions.push({
        action: 'none',
        service: entry.service,
        reason: 'unhealthy observed; grace period started',
      })
      next.services[entry.service] = current
      continue
    }
    current.unhealthySince = prior.unhealthySince

    if (nowMs - sinceMs < options.graceMs) {
      decisions.push({
        action: 'none',
        service: entry.service,
        reason: `unhealthy for ${nowMs - sinceMs}ms of ${options.graceMs}ms grace`,
      })
      next.services[entry.service] = current
      continue
    }

    if (restarts.length >= options.maxRestarts) {
      current.alarmed = true
      if (!prior.alarmed)
        decisions.push({
          action: 'alarm',
          service: entry.service,
          reason: `restart budget exhausted (${options.maxRestarts} restarts in ${options.windowMs}ms) and service is still unhealthy; operator intervention required`,
        })
      else
        decisions.push({
          action: 'none',
          service: entry.service,
          reason: 'restart budget exhausted; alarm already raised',
        })
      next.services[entry.service] = current
      continue
    }

    current.restarts = [...restarts, now.toISOString()]
    // The restart earns the service a fresh grace period: the watcher
    // only acts again if it is STILL unhealthy after another full
    // grace, which is what turns "restart once" into "restart at most
    // once per grace + window budget" instead of a loop.
    delete current.unhealthySince
    decisions.push({
      action: 'restart',
      service: entry.service,
      reason: `unhealthy continuously for ${nowMs - sinceMs}ms (grace ${options.graceMs}ms); restart ${current.restarts.length} of ${options.maxRestarts} in window`,
    })
    next.services[entry.service] = current
  }

  return { decisions, state: next }
}
