import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildOperationalEvent } from '@/modules/core/observability'
import { recoverStaleOperationsJobs } from '@/modules/operations/tasks'

/**
 * HARD-14 / HC-137 + HC-138: HC-110 envelope adoption gate.
 *
 * HARD-12 adopted the envelope in exactly two operations tasks.
 * This pass completes the operations task family and adds the
 * messaging-gate dispatch outcome. The filing's condition — "the
 * redaction tests as the gate" — is enforced here three ways: a
 * source contract pins every adopted emitter (a refactor cannot
 * silently drop one), a behavioral run proves a real adopted seam
 * emits a valid envelope, and the redaction contract is re-proven
 * against the new emitters' detail shapes.
 */
const repoRoot = resolve(__dirname, '../..')
const tasksSource = readFileSync(join(repoRoot, 'src/modules/operations/tasks.ts'), 'utf8')
const outboxSource = readFileSync(join(repoRoot, 'src/modules/email/outbox.ts'), 'utf8')

const ADOPTED_OPERATIONS = [
  'operations.queue_depth.sampled',
  'operations.audit.retention_pruned',
  'operations.backup.completed',
  'operations.jobs.retention_pruned',
  'operations.jobs.stale_claims_recovered',
  'operations.job.forced_failure',
  'execution.outbox.dispatched',
  'execution.outbox.handled',
  'integrations.webhooks.dispatched',
] as const

describe('HARD-14 envelope adoption (HC-137)', () => {
  it('every adopted operations emitter is present in the task family source', () => {
    for (const operation of ADOPTED_OPERATIONS) {
      expect(tasksSource, `missing envelope emitter for ${operation}`).toContain(
        `operation: '${operation}'`,
      )
    }
    const emitterCount = tasksSource.match(/logOperationalEvent\(/g)?.length ?? 0
    expect(emitterCount).toBeGreaterThanOrEqual(ADOPTED_OPERATIONS.length)
  })

  it('the heartbeat stays envelope-free by design (5-minute liveness fixture)', () => {
    const heartbeat = tasksSource.slice(
      tasksSource.indexOf('operationalHeartbeatTask'),
      tasksSource.indexOf('forcedFailureTask'),
    )
    expect(heartbeat).not.toContain('logOperationalEvent')
  })
})

describe('HARD-14 envelope adoption (HC-138)', () => {
  it('email dispatch wraps its outcome in the envelope', () => {
    expect(outboxSource).toContain("operation: 'comms.email.dispatched'")
    expect(outboxSource).toContain('dispatchEmailIntentLocked')
  })
})

describe('adopted seams emit valid, redacted envelopes', () => {
  const lines: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
    if (typeof line === 'string') lines.push(line)
  })
  const errorSpy = vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
    if (typeof line === 'string') lines.push(line)
  })
  afterEach(() => {
    logSpy.mockClear()
    errorSpy.mockClear()
    lines.length = 0
  })

  it('stale-claim recovery emits the degraded envelope when it recovers a job', async () => {
    const stale = {
      id: 'job-1',
      taskSlug: 'operations-heartbeat',
      queue: 'operations',
      processing: true,
      totalTried: 0,
      updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    }
    const payload = {
      find: vi.fn(async (args: Record<string, unknown>) => {
        // The backup-threshold query filters taskSlug = operations-backup;
        // this stub job is a heartbeat, so only the first query sees it.
        const wantsBackup = JSON.stringify(args.where).includes(
          '"taskSlug":{"equals":"operations-backup"}',
        )
        return { docs: wantsBackup ? [] : [stale] }
      }),
      update: vi.fn(async () => ({})),
      collections: { 'payload-jobs': {} },
    } as never
    const recovered = await recoverStaleOperationsJobs(payload, 60_000)
    expect(recovered).toBe(1)
    const envelopeLine = lines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>
        } catch {
          return null
        }
      })
      .find((entry) => entry?.event === 'operations.jobs.stale_claims_recovered')
    expect(envelopeLine).toBeDefined()
    expect(envelopeLine?.outcome).toBe('degraded')
    expect(envelopeLine?.actorClass).toBe('worker')
    expect(envelopeLine?.correlationId).toEqual(expect.any(String))
    expect(JSON.stringify(envelopeLine)).not.toMatch(/secret|token|password/i)
  })

  it('the new emitters’ detail shapes pass the envelope redaction contract', () => {
    const event = buildOperationalEvent({
      actorClass: 'system',
      operation: 'comms.email.dispatched',
      outcome: 'failed',
      errorCode: 'provider_rejected',
      detail: {
        dispatchOutcome: 'rejected',
        purpose: 'admin-alert',
        recipientEmail: 'operator@example.com',
        provider: 'disabled',
      },
    })
    // `recipientEmail` is a sensitive-shaped key: refused outright,
    // never trusted to the redactor.
    expect(event.detail).not.toHaveProperty('recipientEmail')
    expect(event.detail).toMatchObject({ dispatchOutcome: 'rejected', purpose: 'admin-alert' })
  })
})
