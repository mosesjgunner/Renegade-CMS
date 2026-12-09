import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'
import { consumeRateLimit } from '../ai/rate-limit'
import type { ToolManifest } from '../extensions/contracts'
import {
  executeWithTimeout,
  newToolRateLimiter,
  parseRateLimitPerMinute,
  toolRateLimitScope,
} from '../extensions/tool-enforcement'
import { invokeScopedAgentTool, type ScopedAgentRun } from '../ai/agents'

type Pool = {
  query: (sql: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}
const poolFor = (payload: Payload): Pool => (payload.db as typeof payload.db & { pool: Pool }).pool

const legacyLimiter = newToolRateLimiter()

type AgentToolInput = {
  run: ScopedAgentRun
  manifest: ToolManifest | undefined
  tool: string
  target: { siteId: string; publicationId?: string | null; spaceId?: string | null }
  grants: readonly string[]
  idempotencyKey?: string
  approved?: boolean
  execute: () => Promise<Record<string, unknown>>
  completed: Map<string, Record<string, unknown>>
  /** RC4-08: when a Payload instance is supplied, the invocation is
   * persisted to the durable agent run/tool-call store and the rate
   * limit is counted in the database (cross-process). Without one, the
   * legacy in-memory path applies the same declared limits in-process. */
  payload?: Payload
  actorId?: string
  signal?: AbortSignal
}

/** Integration-facing agent adapter: contracts are checked before canonical services run. */
export async function invokeIntegrationAgentTool(input: AgentToolInput) {
  const preflight = invokeScopedAgentTool(input)
  if (preflight.status === 'denied') return { run: preflight, output: null, rollback: null }
  // The durable store needs the Postgres pool; payload doubles without one
  // (unit mocks) take the in-memory path, which enforces the same limits.
  const pool = (input.payload?.db as { pool?: unknown } | undefined)?.pool
  if (input.payload && pool) return invokeDurableAgentTool(input, preflight)
  return invokeInMemoryAgentTool(input, preflight)
}

async function invokeInMemoryAgentTool(
  input: AgentToolInput,
  preflight: ScopedAgentRun,
): Promise<{ run: ScopedAgentRun; output: Record<string, unknown> | null; rollback: unknown }> {
  const rollback = input.manifest?.rollback ?? 'none'
  if (input.manifest?.approval === 'always' && !input.approved)
    return { run: { ...preflight, status: 'awaiting-approval' as const }, output: null, rollback }
  if (input.manifest?.idempotency === 'required' && !input.idempotencyKey)
    return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
  if (input.manifest) {
    const parsed = parseRateLimitPerMinute(input.manifest.rateLimit)
    if (!parsed) return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
    if (
      !legacyLimiter.consume(
        // Scoped site + actor, mirroring the durable seam: a fresh run
        // must not reset the declared window (HARD-04 F-3).
        toolRateLimitScope(
          input.manifest,
          `${input.run.siteId}:${input.actorId ?? 'unattributed'}`,
        ),
        parsed.limit,
        parsed.windowMs,
      )
    )
      return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
  }
  const key = `${input.tool}:${input.idempotencyKey ?? ''}`
  if (input.idempotencyKey && input.completed.has(key))
    return {
      run: { ...preflight, status: 'completed' as const },
      output: input.completed.get(key)!,
      rollback,
    }
  const executed = input.manifest
    ? await executeWithTimeout(input.execute, input.manifest.timeoutMs, input.signal)
    : ({ status: 'completed', value: await input.execute() } as const)
  if (executed.status !== 'completed')
    return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
  if (input.idempotencyKey) input.completed.set(key, executed.value)
  return { run: { ...preflight, status: 'completed' as const }, output: executed.value, rollback }
}

type CallRow = {
  id: string
  status: string
  output: Record<string, unknown> | null
  audit_id: string
  outcome_unknown: boolean
}

async function invokeDurableAgentTool(
  input: AgentToolInput,
  preflight: ScopedAgentRun,
): Promise<{ run: ScopedAgentRun; output: Record<string, unknown> | null; rollback: unknown }> {
  const payload = input.payload!
  const pool = poolFor(payload)
  const manifest = input.manifest
  const rollback = manifest?.rollback ?? 'none'
  const auditId = `audit:${randomUUID()}`
  const finish = async (
    status: ScopedAgentRun['status'],
    auditStatus: string,
    output: Record<string, unknown> | null,
    callId?: string,
  ) => {
    await pool.query(`UPDATE agent_runs SET status = $2, updated_at = now() WHERE id = $1`, [
      input.run.id,
      status,
    ])
    return {
      run: {
        ...input.run,
        status,
        audit: [...input.run.audit, { tool: input.tool, status: auditStatus, id: auditId }],
        ...(callId ? { toolCallId: callId } : {}),
      } as ScopedAgentRun,
      output,
      rollback,
    }
  }

  await pool.query(
    `INSERT INTO agent_runs (id, agent_id, site_id, publication_id, space_id, actor_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'running')
     ON CONFLICT (id) DO NOTHING`,
    [
      input.run.id,
      'integrations',
      input.run.siteId,
      input.run.publicationId,
      input.run.spaceId,
      input.actorId ?? null,
    ],
  )

  // Durable idempotency: a prior call with the same (tool, key) decides
  // this invocation. Completed calls replay their recorded output;
  // timed-out calls are NOT re-executed (their outcome is unknown);
  // awaiting-approval calls resume only with an explicit approval.
  let call: CallRow | null = null
  if (input.idempotencyKey) {
    const existing = await pool.query(
      `SELECT id, status, output, audit_id, outcome_unknown FROM agent_tool_calls
       WHERE tool = $1 AND idempotency_key = $2`,
      [input.tool, input.idempotencyKey],
    )
    call = (existing.rows[0] as unknown as CallRow) ?? null
  }
  if (call?.status === 'completed') return finish('completed', 'completed', call.output, call.id)
  if (call?.status === 'timed-out') return finish('denied', 'timed-out', null, call.id)
  if (call?.status === 'awaiting-approval' && !input.approved)
    return finish('awaiting-approval', 'approval-requested', null, call.id)

  if (!call) {
    const id = randomUUID()
    const inserted = await pool.query(
      `INSERT INTO agent_tool_calls (id, run_id, tool, input, status, audit_id, idempotency_key)
       VALUES ($1, $2, $3, $4, 'proposed', $5, $6)
       ON CONFLICT (tool, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id, status, output, audit_id, outcome_unknown`,
      [id, input.run.id, input.tool, JSON.stringify({}), auditId, input.idempotencyKey ?? null],
    )
    call =
      (inserted.rows[0] as unknown as CallRow) ??
      ((
        await pool.query(
          `SELECT id, status, output, audit_id, outcome_unknown FROM agent_tool_calls
         WHERE tool = $1 AND idempotency_key = $2`,
          [input.tool, input.idempotencyKey],
        )
      ).rows[0] as unknown as CallRow)
    if (call.status === 'completed') return finish('completed', 'completed', call.output, call.id)
    if (call.status === 'timed-out') return finish('denied', 'timed-out', null, call.id)
    if (call.status === 'awaiting-approval' && !input.approved)
      return finish('awaiting-approval', 'approval-requested', null, call.id)
  }

  const setCall = (status: string, extra: Record<string, unknown> = {}) =>
    pool.query(
      `UPDATE agent_tool_calls SET status = $2, output = $3, outcome_unknown = $4, error = $5, updated_at = now() WHERE id = $1`,
      [
        call!.id,
        status,
        extra.output === undefined ? null : JSON.stringify(extra.output),
        Boolean(extra.outcomeUnknown),
        (extra.error as string) ?? null,
      ],
    )

  if (manifest?.approval === 'always' && !input.approved) {
    await setCall('awaiting-approval')
    return finish('awaiting-approval', 'approval-requested', null, call.id)
  }
  if (manifest?.idempotency === 'required' && !input.idempotencyKey) {
    await setCall('denied', { error: 'Idempotency key required.' })
    return finish('denied', 'denied', null, call.id)
  }
  if (manifest) {
    const parsed = parseRateLimitPerMinute(manifest.rateLimit)
    if (!parsed) {
      await setCall('denied', { error: 'Rate limit declaration could not be parsed.' })
      return finish('denied', 'denied', null, call.id)
    }
    const allowed = await consumeRateLimit(
      payload,
      toolRateLimitScope(manifest, `${input.run.siteId}:${input.actorId ?? 'unattributed'}`),
      parsed.limit,
    ).catch(() => false)
    if (!allowed) {
      await setCall('rate-limited', { error: 'Declared tool rate limit reached.' })
      return finish('denied', 'rate-limited', null, call.id)
    }
  }
  await setCall('approved')
  const executed = manifest
    ? await executeWithTimeout(input.execute, manifest.timeoutMs, input.signal)
    : ({ status: 'completed', value: await input.execute() } as const)
  if (executed.status === 'completed') {
    await setCall('completed', { output: executed.value })
    return finish('completed', 'completed', executed.value, call.id)
  }
  if (executed.status === 'timed-out') {
    await setCall('timed-out', {
      outcomeUnknown: true,
      error: 'Tool exceeded its declared timeout.',
    })
    return finish('denied', 'timed-out', null, call.id)
  }
  if (executed.status === 'cancelled') {
    await setCall('cancelled', {
      outcomeUnknown: executed.outcomeUnknown,
      error: 'Invocation cancelled.',
    })
    return finish('denied', 'cancelled', null, call.id)
  }
  await setCall('failed', { error: executed.error })
  return finish('denied', 'failed', null, call.id)
}
