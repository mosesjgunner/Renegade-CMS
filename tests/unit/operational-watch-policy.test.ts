import { describe, expect, it } from 'vitest'

import {
  evaluateWatch,
  emptyWatchState,
  parseComposePs,
  type ServiceHealth,
  type WatchOptions,
  type WatchState,
} from '../../src/scripts/operational-watch-policy'

const t0 = Date.parse('2026-12-10T00:00:00.000Z')
const at = (ms: number) => new Date(t0 + ms)

const options: WatchOptions = {
  graceMs: 120_000,
  maxRestarts: 2,
  windowMs: 3_600_000,
  dependencyBlockers: { 'renegade-worker': ['postgres'] },
}

const svc = (service: string, state: string, health: string): ServiceHealth => ({
  service,
  state,
  health,
})

const healthyStack = [
  svc('postgres', 'running', 'healthy'),
  svc('renegade-worker', 'running', 'healthy'),
]
const sickWorker = [
  svc('postgres', 'running', 'healthy'),
  svc('renegade-worker', 'running', 'unhealthy'),
]

function run(
  state: WatchState,
  snapshot: ServiceHealth[],
  ms: number,
): { state: WatchState; actions: string[] } {
  const result = evaluateWatch(snapshot, state, at(ms), options)
  return {
    state: result.state,
    actions: result.decisions.map((d) => `${d.service}:${d.action}`),
  }
}

describe('parseComposePs', () => {
  it('parses JSON-lines output', () => {
    const text = [
      JSON.stringify({ Service: 'postgres', State: 'running', Health: 'healthy' }),
      JSON.stringify({ Service: 'renegade-worker', State: 'running', Health: 'unhealthy' }),
    ].join('\n')
    expect(parseComposePs(text)).toEqual([
      { service: 'postgres', state: 'running', health: 'healthy' },
      { service: 'renegade-worker', state: 'running', health: 'unhealthy' },
    ])
  })

  it('parses a JSON array and tolerates malformed lines and empty input', () => {
    expect(parseComposePs('[{"Service":"postgres","State":"running","Health":""}]')).toEqual([
      { service: 'postgres', state: 'running', health: '' },
    ])
    expect(parseComposePs('not json\n{"Service":"x","State":"exited","Health":""}')).toEqual([
      { service: 'x', state: 'exited', health: '' },
    ])
    expect(parseComposePs('')).toEqual([])
    expect(parseComposePs('   ')).toEqual([])
  })
})

describe('evaluateWatch', () => {
  it('does nothing for a healthy stack and carries no phantom state', () => {
    const { state, actions } = run(emptyWatchState(), healthyStack, 0)
    expect(actions).toEqual([])
    expect(state.services['renegade-worker']).toEqual({ restarts: [] })
  })

  it('starts the grace clock on first sighting and restarts only after a full grace', () => {
    let step = run(emptyWatchState(), sickWorker, 0)
    expect(step.actions).toEqual(['renegade-worker:none'])
    step = run(step.state, sickWorker, 119_000)
    expect(step.actions).toEqual(['renegade-worker:none'])
    step = run(step.state, sickWorker, 120_000)
    expect(step.actions).toEqual(['renegade-worker:restart'])
    expect(step.state.services['renegade-worker']?.restarts).toHaveLength(1)
    expect(step.state.services['renegade-worker']?.unhealthySince).toBeUndefined()
  })

  it('requires a fresh grace after each restart, then alarms when the budget is spent', () => {
    let step = run(emptyWatchState(), sickWorker, 0)
    step = run(step.state, sickWorker, 120_000) // restart 1
    expect(step.actions).toContain('renegade-worker:restart')
    step = run(step.state, sickWorker, 130_000) // new grace starts
    expect(step.actions).toEqual(['renegade-worker:none'])
    step = run(step.state, sickWorker, 250_000) // restart 2
    expect(step.actions).toContain('renegade-worker:restart')
    step = run(step.state, sickWorker, 260_000) // third grace starts
    step = run(step.state, sickWorker, 380_000) // budget exhausted -> alarm
    expect(step.actions).toContain('renegade-worker:alarm')
    expect(step.state.services['renegade-worker']?.alarmed).toBe(true)
    step = run(step.state, sickWorker, 500_000) // alarm latched, not repeated
    expect(step.actions).toEqual(['renegade-worker:none'])
    step = run(step.state, healthyStack, 600_000) // recovery clears the alarm
    expect(step.state.services['renegade-worker']?.alarmed).toBeUndefined()
  })

  it('prunes restarts outside the rolling window so an old restart stops counting', () => {
    const seeded: WatchState = {
      version: 1,
      services: {
        'renegade-worker': {
          restarts: [
            new Date(t0 - 3_700_000).toISOString(),
            new Date(t0 - 3_650_000).toISOString(),
          ],
          unhealthySince: new Date(t0 - 200_000).toISOString(),
        },
      },
    }
    const { state, actions } = run(seeded, sickWorker, 0)
    expect(actions).toContain('renegade-worker:restart')
    expect(state.services['renegade-worker']?.restarts).toHaveLength(1)
  })

  it('suppresses dependent restarts while PostgreSQL is down and acts on PostgreSQL itself', () => {
    const dbDown = [
      svc('postgres', 'running', 'unhealthy'),
      svc('renegade-worker', 'running', 'unhealthy'),
    ]
    let step = run(emptyWatchState(), dbDown, 0)
    expect(step.actions).toContain('renegade-worker:suppressed')
    step = run(step.state, dbDown, 120_000)
    expect(step.actions).toContain('postgres:restart')
    expect(step.actions).toContain('renegade-worker:suppressed')
    expect(step.state.services['renegade-worker']?.restarts).toEqual([])
    // The worker's grace clock was reset throughout, so when the
    // database recovers the worker still needs a full fresh grace.
    step = run(step.state, sickWorker, 130_000)
    expect(step.actions).toEqual(['renegade-worker:none'])
  })

  it('treats a missing or exited dependency as down', () => {
    const dbGone = [svc('renegade-worker', 'running', 'unhealthy')]
    const { actions } = run(emptyWatchState(), dbGone, 0)
    expect(actions).toEqual(['renegade-worker:suppressed'])
  })

  it('never acts on non-running services or services without a healthcheck', () => {
    const snapshot = [
      svc('postgres', 'running', 'healthy'),
      svc('renegade-worker', 'exited', 'unhealthy'),
      svc('migrate', 'exited', ''),
    ]
    const { actions } = run(emptyWatchState(), snapshot, 10_000_000)
    expect(actions).toEqual([])
  })

  it('drops state for services that left the snapshot', () => {
    const seeded: WatchState = {
      version: 1,
      services: { ghost: { restarts: [], unhealthySince: new Date(t0).toISOString() } },
    }
    const { state } = run(seeded, healthyStack, 0)
    expect(state.services.ghost).toBeUndefined()
  })
})
