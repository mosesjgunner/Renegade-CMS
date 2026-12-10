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
import { sha256Canonical } from '../core/canonical'

type Pool = {
  query: (sql: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}
const poolFor = (payload: Payload): Pool => (payload.db as typeof payload.db & { pool: Pool }).pool

const legacyLimiter = newToolRateLimiter()

/**
 * HARD-06 F6-1/F6-2 (HARD-04 F-4): an idempotency key is bound to the
 * operation it first executed — the tool, its canonical input, and its
 * target scope. The binding hash is the sha256 of the canonical
 * (sorted-key) JSON of `{ tool, toolInput, target }`, using the same
 * canonical stringify as commerce evidence hashing
 * (modules/core/canonical). Reusing a key for a different input or
 * target must never replay the first call's output and must never
 * silently re-execute: the invocation is refused.
 */
export const IDEMPOTENCY_KEY_REUSE_ERROR =
  'Idempotency key was already used for a different tool input or target.'

export function agentIdempotencyBinding(input: {
  tool: string
  toolInput?: Record<string, unknown>
  target: { siteId: string; publicationId?: string | null; spaceId?: string | null }
}): { binding: Record<string, unknown>; bindingHash: string } {
  const toolInput = input.toolInput ?? {}
  const target = {
    siteId: input.target.siteId,
    publicationId: input.target.publicationId ?? null,
    spaceId: input.target.spaceId ?? null,
  }
  const bindingHash = sha256Canonical({ tool: input.tool, toolInput, target })
  return { binding: { v: 1, toolInput, target, bindingHash }, bindingHash }
}

/** The binding hash recorded on a stored durable call row, or null
 * when the row is a legacy (pre-binding) row whose `input` is `{}`. */
function storedBindingHash(storedInput: unknown): string | null {
  if (!storedInput || typeof storedInput !== 'object' || Array.isArray(storedInput)) return null
  const record = storedInput as Record<string, unknown>
  if (Object.keys(record).length === 0) return null
  return typeof record.bindingHash === 'string' ? record.bindingHash : null
}

type AgentToolInput = {
  run: ScopedAgentRun
  manifest: ToolManifest | undefined
  tool: string
  target: { siteId: string; publicationId?: string | null; spaceId?: string | null }
  grants: readonly string[]
  idempotencyKey?: string
  approved?: boolean
  /** HARD-06 F6-1 (HARD-04 F-4): the canonical tool input the
   * idempotency key is bound to (e.g. `{ contentId }` for
   * `agent.draft-read`). A key replayed with a different toolInput or
   * target is refused instead of replaying the first call's output. */
  toolInput?: Record<string, unknown>
  execute: () => Promise<Record<string, unknown>>
  completed: Map<string, Record<string, unknown>>
  /** HARD-06 F6-2: parallel binding map for the in-memory seam, keyed
   * exactly like `completed`; holds the binding hash per key. When
   * absent (legacy test doubles), the in-memory seam falls back to
   * the pre-binding behaviour. */
  completedBindings?: Map<string, string>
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
  const { bindingHash } = agentIdempotencyBinding(input)
  if (input.idempotencyKey && input.completed.has(key)) {
    // F6-2: a hit replays only when the recorded binding matches this
    // call's binding. Callers that do not supply `completedBindings`
    // (legacy test doubles) keep the pre-binding behaviour.
    const recorded = input.completedBindings?.get(key)
    if (recorded !== undefined && recorded !== bindingHash)
      return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
    if (recorded === undefined) input.completedBindings?.set(key, bindingHash)
    return {
      run: { ...preflight, status: 'completed' as const },
      output: input.completed.get(key)!,
      rollback,
    }
  }
  const executed = input.manifest
    ? await executeWithTimeout(input.execute, input.manifest.timeoutMs, input.signal)
    : ({ status: 'completed', value: await input.execute() } as const)
  if (executed.status !== 'completed')
    return { run: { ...preflight, status: 'denied' as const }, output: null, rollback }
  if (input.idempotencyKey) {
    input.completed.set(key, executed.value)
    input.completedBindings?.set(key, bindingHash)
  }
  return { run: { ...preflight, status: 'completed' as const }, output: executed.value, rollback }
}

type CallRow = {
  id: string
  status: string
  output: Record<string, unknown> | null
  input: Record<string, unknown> | null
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
  //
  // HARD-06 F6-1 (HARD-04 F-4): the key is bound to the operation via
  // the binding stored in the call row's `input` jsonb (no new column —
  // the column exists since the RC4-08 migration and previously only
  // ever received `{}`). A replay whose binding hash differs from the
  // caller's is refused with the distinct `idempotency-key-reuse` audit
  // status: the stored output is never replayed and the tool is never
  // silently re-executed. No second call row is created (the unique
  // index forbids it); the refusal is recorded on this run's audit.
  //
  // Legacy grace (one generation): rows written before this binding
  // existed carry the literal `{}` as `input`. They are unbound — the
  // replay proceeds as before, and the row's `input` is stamped with
  // the caller's binding on that contact so subsequent replays are
  // checked. No backfill.
  const { binding, bindingHash } = agentIdempotencyBinding(input)
  const checkBinding = async (row: CallRow): Promise<'match' | 'mismatch' | 'legacy'> => {
    const stored = storedBindingHash(row.input)
    if (stored === null) {
      await pool.query(`UPDATE agent_tool_calls SET input = $2 WHERE id = $1`, [
        row.id,
        JSON.stringify(binding),
      ])
      row.input = binding
      return 'legacy'
    }
    return stored === bindingHash ? 'match' : 'mismatch'
  }
  const refuseKeyReuse = (row: CallRow) => finish('denied', 'idempotency-key-reuse', null, row.id)
  let call: CallRow | null = null
  if (input.idempotencyKey) {
    const existing = await pool.query(
      `SELECT id, status, output, input, audit_id, outcome_unknown FROM agent_tool_calls
       WHERE tool = $1 AND idempotency_key = $2`,
      [input.tool, input.idempotencyKey],
    )
    call = (existing.rows[0] as unknown as CallRow) ?? null
  }
  if (call) {
    if ((await checkBinding(call)) === 'mismatch') return refuseKeyReuse(call)
    if (call.status === 'completed') return finish('completed', 'completed', call.output, call.id)
    if (call.status === 'timed-out') return finish('denied', 'timed-out', null, call.id)
    if (call.status === 'awaiting-approval' && !input.approved)
      return finish('awaiting-approval', 'approval-requested', null, call.id)
  }

  if (!call) {
    const id = randomUUID()
    const inserted = await pool.query(
      `INSERT INTO agent_tool_calls (id, run_id, tool, input, status, audit_id, idempotency_key)
       VALUES ($1, $2, $3, $4, 'proposed', $5, $6)
       ON CONFLICT (tool, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id, status, output, input, audit_id, outcome_unknown`,
      [
        id,
        input.run.id,
        input.tool,
        JSON.stringify(binding),
        auditId,
        input.idempotencyKey ?? null,
      ],
    )
    call =
      (inserted.rows[0] as unknown as CallRow) ??
      ((
        await pool.query(
          `SELECT id, status, output, input, audit_id, outcome_unknown FROM agent_tool_calls
         WHERE tool = $1 AND idempotency_key = $2`,
          [input.tool, input.idempotencyKey],
        )
      ).rows[0] as unknown as CallRow)
    // The insert lost a race: the winning row's binding decides, exactly
    // as on the pre-check path above.
    if ((await checkBinding(call)) === 'mismatch') return refuseKeyReuse(call)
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
