import type { RegisteredTool } from './agent-runtime'
import type { ExtensionDescriptorV1 } from './contract-v1'
import type { ToolManifest } from './contracts'
import type { ExtensionActionGateway } from './package-gateway'
import { registerWorkflowBinding, validateWorkflowBinding, type WorkflowBinding } from './workflows'

/**
 * EXTENSION-PRO A08-fix — the package side of workflows and agent
 * tools (B06-rerun mounting gaps).
 *
 * As shipped in A08/A04, workflow bindings could only be
 * code-registered inside the host and a package's agent tools lived
 * only as entry exports the host never read — so a package could
 * surface neither, whatever it declared. The A08-fix contract
 * amendment makes both *descriptor declarations* (reviewed,
 * digest-bound data in contract-v1.ts). This module is the generic
 * host path that consumes them:
 *
 * - Bindings: a package's declared bindings materialize into the
 *   same `WorkflowBinding` registry the native bindings use
 *   (workflows.ts), validated by the same authority. Listing,
 *   subscribing, firing and executing them is the A08 service
 *   unchanged — including its execution-time authority re-checks
 *   (record effectively enabled, grant coverage, sensitivity,
 *   commit fence). A declaration that fails validation, or conflicts
 *   with a different binding already registered under its ID, is
 *   skipped with a diagnostic — never a silent pick, never a crash.
 *
 * - Agent tools: a package's declared tools mount into the shared
 *   AgentToolRuntime as proxies. The proxy's executor dispatches
 *   through the A04 action gateway under the descriptor command the
 *   declaration names, so a tool call gets the gateway's host gate,
 *   approval intersection, operation journal and commit fence — and
 *   the runtime's own rules (permission, rate limit, timeout, and
 *   the approval gate: an approval-`always` tool parks without a
 *   recorded approval) apply exactly as they do to native tools.
 *   Plugin, site and actor come from the host-resolved execution
 *   context, never from the tool input body.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function materializeBinding(
  descriptor: ExtensionDescriptorV1,
  declaration: NonNullable<ExtensionDescriptorV1['workflows']>[number],
): WorkflowBinding {
  const binding: WorkflowBinding = {
    id: declaration.id,
    plugin: descriptor.plugin,
    label: declaration.label,
    trigger: declaration.trigger,
    action: declaration.action,
    grants: declaration.grants,
    ...(declaration.sensitive !== undefined ? { sensitive: declaration.sensitive } : {}),
    inputFields: declaration.inputFields,
    quotaPerMinute: declaration.quotaPerMinute,
    timeoutMs: declaration.timeoutMs,
    retry: declaration.retry,
    notifyOnComplete: declaration.notifyOnComplete,
  }
  validateWorkflowBinding(binding)
  return binding
}

/** Materialize one descriptor's declared bindings into host bindings. Throws WorkflowError on an invalid declaration. */
export function packageWorkflowBindings(
  descriptor: ExtensionDescriptorV1,
): readonly WorkflowBinding[] {
  return (descriptor.workflows ?? []).map((declaration) =>
    materializeBinding(descriptor, declaration),
  )
}

export type PackageBindingRegistration = {
  registered: readonly string[]
  skipped: readonly { id: string; message: string }[]
}

/**
 * Register every declared binding of one package descriptor into the
 * shared registry. Identical re-registration is the registry's own
 * no-op; anything else that cannot register (invalid declaration,
 * conflicting ID) is reported in `skipped`, not thrown — composition
 * must never take the workflow service down over one package.
 */
export function registerPackageWorkflowBindings(
  descriptor: ExtensionDescriptorV1,
): PackageBindingRegistration {
  const registered: string[] = []
  const skipped: { id: string; message: string }[] = []
  for (const declaration of descriptor.workflows ?? []) {
    try {
      registerWorkflowBinding(materializeBinding(descriptor, declaration))
      registered.push(declaration.id)
    } catch (error) {
      skipped.push({
        id: declaration.id,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { registered, skipped }
}

/** The ToolManifest a declared package tool mounts under (the declaration minus its dispatch link). */
export function packageToolManifest(
  declaration: NonNullable<ExtensionDescriptorV1['tools']>[number],
): ToolManifest {
  return {
    name: declaration.name,
    version: declaration.version,
    input: { ...declaration.input },
    output: { ...declaration.output },
    permission: declaration.permission,
    dataSensitivity: declaration.dataSensitivity,
    rateLimit: declaration.rateLimit,
    idempotency: declaration.idempotency,
    approval: declaration.approval,
    timeoutMs: declaration.timeoutMs,
    audit: declaration.audit,
    rollback: declaration.rollback,
    ...(declaration.capability !== undefined ? { capability: declaration.capability } : {}),
  }
}

const ENVELOPE_KEYS = new Set(['v', 'id', 'status', 'code', 'correlationId', 'retryAfterSeconds'])

/**
 * Build the proxy tools for one package descriptor. Each proxy
 * dispatches through the gateway under its declared command; a
 * non-accepted gateway verdict fails the tool call (the runtime
 * records it as failed — never as a success with a hidden error).
 */
export function packageAgentTools(
  descriptor: ExtensionDescriptorV1,
  gateway: ExtensionActionGateway,
): readonly RegisteredTool[] {
  return (descriptor.tools ?? []).map((declaration) => {
    const manifest = packageToolManifest(declaration)
    return {
      manifest,
      execute: async (input, context) => {
        const response = await gateway.invoke({
          plugin: descriptor.plugin,
          action: declaration.command,
          site: context?.site ?? '',
          actor: context?.actor ?? {
            id: 'agent-runtime',
            grants: [declaration.permission],
          },
          body: input,
          // Durable commands journal on a caller key. The host-resolved
          // request ID (the workflow run, in the composed path) makes
          // the key stable per logical call; without a context there
          // is no key and a key-demanding command fails closed at the
          // gateway rather than dispatching unjournaled.
          ...(context?.requestId
            ? { key: `${context.requestId}:${declaration.name}`, requestId: context.requestId }
            : {}),
        })
        if (response.status !== 'accepted')
          throw new Error(
            `package tool ${declaration.name} was not accepted by the gateway (${response.status}${response.code ? `: ${response.code}` : ''})`,
          )
        const result = (response as Record<string, unknown>).result
        if (isRecord(result)) return result
        // No result object: the worker's promoted scalar fields are
        // the output (the workbook's flat committed-operation shape).
        return Object.fromEntries(
          Object.entries(response as Record<string, unknown>).filter(
            ([key]) => !ENVELOPE_KEYS.has(key),
          ),
        )
      },
    }
  })
}
