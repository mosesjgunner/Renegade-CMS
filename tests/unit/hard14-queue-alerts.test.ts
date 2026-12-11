import { describe, expect, it, vi } from 'vitest'
import {
  assessQueueAlertTransitions,
  deliverQueueAlerts,
  queueAlertTransitions,
} from '@/modules/operations/queue-alerts'
import type { QueueDepthSample } from '@/modules/operations/queue-history'

/**
 * HARD-14 / HC-139: queue-alert delivery through the messaging gate.
 * The pure half proves the edge-trigger semantics on fabricated
 * histories; the delivery half proves the outbox seam is used with
 * the frozen `admin-alert` purpose, that an unconfigured recipient
 * records-and-skips, and that a calm history sends nothing.
 */
const ENV = { JOBS_QUEUE_CAP_MEDIA: '100' } as unknown as NodeJS.ProcessEnv
const NOW = new Date('2026-12-11T06:00:00.000Z')

const sample = (minutesAgo: number, pending: number): QueueDepthSample => ({
  sampledAt: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
  queue: 'media',
  pending,
  cap: 100,
})

describe('queue alert transitions (edge-triggered)', () => {
  it('alerts when a queue first reaches near-cap', () => {
    const transitions = assessQueueAlertTransitions([sample(10, 10), sample(5, 85)], NOW, ENV)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ queue: 'media', from: 'none', to: 'near-cap' })
  })

  it('alerts when the third consecutive near-cap sample forms sustained-near-cap', () => {
    const transitions = assessQueueAlertTransitions(
      [sample(15, 85), sample(10, 85), sample(5, 85)],
      NOW,
      ENV,
    )
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ from: 'near-cap', to: 'sustained-near-cap' })
  })

  it('alerts on escalation to at-cap', () => {
    const transitions = assessQueueAlertTransitions([sample(10, 85), sample(5, 100)], NOW, ENV)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ from: 'near-cap', to: 'at-cap' })
  })

  it('does not re-alert while a queue stays parked at the wall', () => {
    const transitions = assessQueueAlertTransitions([sample(10, 100), sample(5, 100)], NOW, ENV)
    expect(transitions).toEqual([])
  })

  it('alerts again after a recovery and a fresh escalation', () => {
    const transitions = assessQueueAlertTransitions(
      [sample(15, 100), sample(10, 10), sample(5, 90)],
      NOW,
      ENV,
    )
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ from: 'none', to: 'near-cap' })
  })

  it('a first-ever observation already at cap is an escalation from none', () => {
    const transitions = assessQueueAlertTransitions([sample(5, 100)], NOW, ENV)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ from: 'none', to: 'at-cap' })
  })

  it('queueAlertTransitions ignores de-escalation and steady states', () => {
    const transitions = queueAlertTransitions(
      [{ queue: 'media', alert: 'at-cap' } as never],
      [{ queue: 'media', alert: 'near-cap' } as never],
    )
    expect(transitions).toEqual([])
  })
})

function stubPayload(samples: QueueDepthSample[]) {
  return {
    find: vi.fn(async () => ({
      docs: samples.map((entry) => ({ ...entry })),
    })),
    collections: { 'operations-queue-samples': {} },
  } as never
}

describe('deliverQueueAlerts', () => {
  const escalating = [sample(10, 85), sample(5, 100)]

  it('records and skips when no recipient is configured — nothing is enqueued', async () => {
    const enqueue = vi.fn(async (_payload: unknown, _input: unknown) => ({ id: 'intent-1' }))
    const dispatch = vi.fn(async () => 'accepted' as const)
    const summary = await deliverQueueAlerts(stubPayload(escalating), NOW, ENV, {
      enqueue: enqueue as never,
      dispatch: dispatch as never,
    })
    expect(summary.transitions).toBe(1)
    expect(summary.recipientConfigured).toBe(false)
    expect(summary.delivered).toBe(0)
    expect(enqueue).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('enqueues an admin-alert intent and dispatches it through the gate seam', async () => {
    const enqueue = vi.fn(async (_payload: unknown, _input: unknown) => ({ id: 'intent-1' }))
    const dispatch = vi.fn(async () => 'accepted' as const)
    const summary = await deliverQueueAlerts(
      stubPayload(escalating),
      NOW,
      { ...ENV, OPERATIONS_ALERT_EMAIL: 'operator@example.com' },
      { enqueue: enqueue as never, dispatch: dispatch as never },
    )
    expect(summary.delivered).toBe(1)
    expect(summary.outcomes).toEqual([{ queue: 'media', to: 'at-cap', outcome: 'accepted' }])
    const input = enqueue.mock.calls[0][1] as unknown as Record<string, unknown>
    expect(input.purpose).toBe('admin-alert')
    expect(input.recipientEmail).toBe('operator@example.com')
    expect(String(input.idempotencyKey)).toContain('queue-alert:media:at-cap:')
    expect(dispatch).toHaveBeenCalledWith(expect.anything(), 'intent-1')
  })

  it('sends nothing for a calm history', async () => {
    const enqueue = vi.fn(async (_payload: unknown, _input: unknown) => ({ id: 'intent-1' }))
    const dispatch = vi.fn(async () => 'accepted' as const)
    const summary = await deliverQueueAlerts(
      stubPayload([sample(10, 5), sample(5, 7)]),
      NOW,
      { ...ENV, OPERATIONS_ALERT_EMAIL: 'operator@example.com' },
      { enqueue: enqueue as never, dispatch: dispatch as never },
    )
    expect(summary.transitions).toBe(0)
    expect(enqueue).not.toHaveBeenCalled()
  })
})
