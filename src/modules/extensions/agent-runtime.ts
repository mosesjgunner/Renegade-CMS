import type { FixedWindowRateLimiter } from '../ai/rate-limit'
import { sha256Canonical } from '../core/canonical'
import type { ExtensionRecordsClientV1 } from './contract-v1'
import type { AgentRun, ApprovalRequest, ToolCall, ToolManifest } from './contracts'
import {
  executeWithTimeout,
  newToolRateLimiter,
  parseRateLimitPerMinute,
  toolRateLimitScope,
} from './tool-enforcement'
/**
 * Host-resolved execution context for one tool call (A04). The in-process
 * agent runtime invokes executors with the input only; the supervised
 * package boundary also passes the context the host bound to the invoke
 * (plugin, site, actor, action, request ID) so package tools can scope
 * their work to the tenant the host resolved — never to a value the
 * caller supplied inside the input body.
 */
export type ToolExecutionContext = {
  plugin: string
  site: string
  actor: { id: string; grants: readonly string[] }
  action: string
  requestId: string
  /**
   * A07-fix: the worker records client, bound by the host bootstrap
   * to this operation's context (the plugin's own declared record
   * definitions, this site, this actor). Present on the supervised
   * package boundary; absent for in-process native tools, which use
   * the host's record service directly.
   */
  records?: ExtensionRecordsClientV1
}
export type ToolExecutor = (
  input: Record<string, unknown>,
  context?: ToolExecutionContext,
) => Promise<Record<string, unknown>>

/**
 * RC4-08 / RAI-00: AgentToolRuntime now enforces what ToolManifest
 * declares. Permission and the approval gate existed before; this pass
 * adds the declared rate limit (fail closed when the declaration cannot
 * be parsed), the declared timeout (a timed-out call is recorded with
 * `outcomeUnknown` — the tool may have acted), idempotency dedupe
 * within the run, and cancellation via AbortSignal. The durable,
 * cross-process form of the same enforcement lives in the integration
 * agent service's database-backed path.
 */
export type RegisteredTool = { manifest: ToolManifest; execute: ToolExecutor }

export class AgentToolRuntime {
  private readonly limiter: FixedWindowRateLimiter
  private readonly tools: Map<string, RegisteredTool>

  constructor(
    tools: Record<string, RegisteredTool>,
    options: { limiter?: FixedWindowRateLimiter } = {},
  ) {
    this.tools = new Map(Object.entries(tools))
    this.limiter = options.limiter ?? newToolRateLimiter()
  }

  /** Register (or replace) a tool at runtime; used by the extension lifecycle. */
  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.manifest.name, tool)
  }

  /** Remove a tool so later invocations are denied as unknown. */
  unregisterTool(name: string): void {
    this.tools.delete(name)
  }

  hasTool(name: string): boolean {
    return this.tools.has(name)
  }

  /** The declared manifest for a registered tool, when present (A08: sensitivity checks). */
  toolManifest(name: string): ToolManifest | undefined {
    return this.tools.get(name)?.manifest
  }

  async invoke(
    run: AgentRun,
    toolName: string,
    input: Record<string, unknown>,
    permissions: readonly string[],
    options: {
      idempotencyKey?: string
      signal?: AbortSignal
      approved?: boolean
      /**
       * A08-fix: the host-resolved execution context, passed through
       * to the executor's second argument. In-process tools ignore
       * it; package tool proxies (package-workflows.ts) dispatch on
       * it — plugin, site and actor are resolved by the host caller,
       * never taken from the tool input.
       */
      context?: ToolExecutionContext
    } = {},
  ): Promise<{ run: AgentRun; approval?: ApprovalRequest }> {
    const tool = this.tools.get(toolName)
    const auditId = `audit:${run.id}:${toolName}`
    const deny = (status: ToolCall['status'], runStatus: AgentRun['status'] = 'denied') => ({
      run: {
        ...run,
        status: runStatus,
        toolCalls: [
          ...run.toolCalls,
          {
            id: crypto.randomUUID(),
            tool: toolName,
            input,
            status,
            auditId,
            ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
          },
        ],
      },
    })
    if (!tool || !permissions.includes(tool.manifest.permission)) return deny('denied')
    const { manifest } = tool
    // Idempotency: a manifest that requires idempotency refuses keyless
    // calls outright — a keyless call cannot be deduped, so executing it
    // would risk a duplicate effect. This mirrors the refusal in the
    // integration agent service (in-memory and durable seams). Keyed
    // calls are deduped below; manifests that do not require a key still
    // execute keyless.
    if (manifest.idempotency === 'required' && !options.idempotencyKey) return deny('denied')
    if (options.idempotencyKey && manifest.idempotency !== 'none') {
      const prior = run.toolCalls.find(
        (call) =>
          call.tool === toolName &&
          call.idempotencyKey === options.idempotencyKey &&
          call.status === 'completed',
      )
      if (prior) {
        // HARD-06 F6-3 (HARD-04 F-4): the key is bound to the input it
        // first executed with. A true match replays the prior call's
        // output; the same key with a different input is a reuse
        // attempt and is denied, never silently replayed or
        // re-executed.
        if (sha256Canonical(prior.input) !== sha256Canonical(input)) return deny('denied')
        return {
          run: {
            ...run,
            status: 'completed',
            toolCalls: [
              ...run.toolCalls,
              {
                id: crypto.randomUUID(),
                tool: toolName,
                input,
                status: 'completed' as const,
                auditId,
                idempotencyKey: options.idempotencyKey,
                ...(prior.output ? { output: prior.output } : {}),
              },
            ],
          },
        }
      }
    }
    const call: ToolCall = {
      id: crypto.randomUUID(),
      tool: toolName,
      input,
      status: 'proposed',
      auditId,
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    }
    // A tool that declares approval 'always' parks here — the tool has
    // NOT executed — unless the caller carries an explicit recorded
    // approval (`approved`), the same resume contract the durable
    // integration agent service applies (A08's workflow layer records
    // the approval on the run before passing this flag).
    if (manifest.approval === 'always' && !options.approved)
      return {
        run: { ...run, status: 'awaiting-approval', toolCalls: [...run.toolCalls, call] },
        approval: {
          id: crypto.randomUUID(),
          toolCallId: call.id,
          reason: 'Tool requires human approval',
          status: 'pending',
        },
      }
    const parsed = parseRateLimitPerMinute(manifest.rateLimit)
    if (!parsed) return deny('denied')
    // The window is scoped to the agent, not the run: a fresh run must
    // not reset the declared limit (HARD-04 F-3).
    if (
      !this.limiter.consume(
        toolRateLimitScope(manifest, run.agentId),
        parsed.limit,
        parsed.windowMs,
      )
    )
      return deny('rate-limited')
    if (options.signal?.aborted)
      return {
        run: {
          ...run,
          status: 'cancelled',
          toolCalls: [...run.toolCalls, { ...call, status: 'cancelled' }],
        },
      }
    const result = await executeWithTimeout(
      () => tool.execute(input, options.context),
      manifest.timeoutMs,
      options.signal,
    )
    if (result.status === 'completed')
      return {
        run: {
          ...run,
          status: 'completed',
          toolCalls: [...run.toolCalls, { ...call, status: 'completed', output: result.value }],
        },
      }
    if (result.status === 'timed-out')
      return {
        run: {
          ...run,
          status: 'failed',
          toolCalls: [...run.toolCalls, { ...call, status: 'timed-out', outcomeUnknown: true }],
        },
      }
    if (result.status === 'cancelled')
      return {
        run: {
          ...run,
          status: 'cancelled',
          toolCalls: [
            ...run.toolCalls,
            { ...call, status: 'cancelled', outcomeUnknown: result.outcomeUnknown },
          ],
        },
      }
    return {
      run: {
        ...run,
        status: 'failed',
        toolCalls: [...run.toolCalls, { ...call, status: 'failed' }],
      },
    }
  }
}
export const RENEGRADE_TOOL_MANIFESTS: readonly ToolManifest[] = [
  {
    name: 'content.draft.read',
    version: 1,
    input: { id: 'uuid' },
    output: { draft: 'object' },
    permission: 'content.read.draft',
    dataSensitivity: 'staff',
    rateLimit: '60/min',
    idempotency: 'none',
    approval: 'never',
    timeoutMs: 5000,
    audit: 'required',
    rollback: 'none',
  },
  {
    name: 'content.draft.propose_change',
    version: 1,
    input: { id: 'uuid', patch: 'object' },
    output: { proposal: 'object' },
    permission: 'content.draft.propose',
    dataSensitivity: 'staff',
    rateLimit: '30/min',
    idempotency: 'required',
    approval: 'never',
    timeoutMs: 5000,
    audit: 'required',
    rollback: 'none',
  },
  {
    name: 'payments.refund',
    version: 1,
    input: { orderId: 'uuid' },
    output: { request: 'object' },
    permission: 'payments.refund',
    dataSensitivity: 'restricted',
    rateLimit: '10/min',
    idempotency: 'required',
    approval: 'always',
    timeoutMs: 10000,
    audit: 'required',
    rollback: 'compensating-action',
  },
]
