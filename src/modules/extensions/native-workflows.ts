/**
 * EXTENSION-PRO A08: the in-tree example extension's workflow presence.
 *
 * The example extension gains a deterministic tool (`health.ping`,
 * published into the AgentToolRuntime by the lifecycle while the
 * extension is enabled) and two code-registered workflow bindings:
 * an event-triggered health notification that runs the tool and then
 * notifies locally, and a quarter-hour schedule binding whose action
 * is the local notification itself. They exist so the workflow system
 * has a real native binding set to subscribe, fire and execute —
 * the same role the example descriptor plays for A07 surfaces.
 */
import type { RegisteredTool } from './agent-runtime'
import { registerWorkflowBinding, type WorkflowBinding } from './workflows'

export const EXAMPLE_PLUGIN = 'example.health-check'

/** Deterministic: the output is a pure function of the sanitized input. */
export const healthPingTool: RegisteredTool = {
  manifest: {
    name: 'health.ping',
    version: 1,
    input: { note: 'string?' },
    output: { status: 'string', note: 'string?' },
    permission: 'health.ping',
    dataSensitivity: 'member',
    rateLimit: '120/min',
    idempotency: 'supported',
    approval: 'never',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async (input) => ({
    status: 'healthy',
    note: typeof input.note === 'string' ? input.note : null,
  }),
}

export const healthNotifyBinding: WorkflowBinding = {
  id: 'example.health-check.health-notify',
  plugin: EXAMPLE_PLUGIN,
  label: 'Health check notification',
  trigger: { kind: 'event', event: 'example.health-check.checked' },
  action: { kind: 'tool', tool: 'health.ping' },
  grants: ['health.ping'],
  inputFields: [
    { name: 'note', type: 'text', maxLength: 200 },
    { name: 'recipientMemberId', type: 'text', maxLength: 64 },
  ],
  quotaPerMinute: 60,
  timeoutMs: 5_000,
  retry: { maxAttempts: 3, backoffMs: 1_000 },
  notifyOnComplete: true,
}

export const healthSweepBinding: WorkflowBinding = {
  id: 'example.health-check.health-sweep',
  plugin: EXAMPLE_PLUGIN,
  label: 'Quarter-hour health sweep notice',
  trigger: { kind: 'schedule', cron: '*/15 * * * *' },
  action: { kind: 'notification' },
  grants: [],
  inputFields: [],
  quotaPerMinute: 60,
  timeoutMs: 5_000,
  retry: { maxAttempts: 3, backoffMs: 1_000 },
  notifyOnComplete: false,
}

export const nativeWorkflowTools = (): readonly RegisteredTool[] => [healthPingTool]

let registered = false

/**
 * Register the in-tree workflow bindings exactly once per process.
 * Route handlers, task handlers and the workflow service factory call
 * this before composing a workflow service.
 */
export function ensureNativeWorkflows(): void {
  if (registered) return
  registerWorkflowBinding(healthNotifyBinding)
  registerWorkflowBinding(healthSweepBinding)
  registered = true
}
