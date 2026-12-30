import { jobsQueueScheduleGuard } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload task request types are collection-polymorphic. */
import type { TaskConfig } from 'payload'

import { createPayloadWorkflowService } from './workflow-service'

/**
 * EXTENSION-PRO A08: the Payload Jobs binding for extension
 * workflows. Both tasks are claimed by the optional integrations
 * module (module-registry), so a floor deployment registers neither —
 * and the workflow stores fail closed there before a job could ever
 * be queued. The run task executes exactly one run through the
 * workflow service's idempotent state machine; Payload's own task
 * retries re-enter the same machine, and the workflow layer's retry
 * policy (attempt budget, backoff, dead letters) governs the run.
 */
export const extensionWorkflowRunTask = {
  slug: 'extension-workflow-run',
  label: 'Execute an extension workflow run',
  inputSchema: [{ name: 'runId', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 250, type: 'exponential' } },
  concurrency: ({ input }: { input: { runId: string } }) => `extension.workflow:${input.runId}`,
  handler: async ({ input, req }: { input: { runId: string }; req: any }) => {
    const service = await createPayloadWorkflowService(req.payload)
    await service.executeRun(input.runId)
    return { output: {} }
  },
} as unknown as TaskConfig

/**
 * The dispatcher sweep: fires schedule subscriptions whose cron
 * boundary arrived and requeues runs whose retry time passed without
 * a live job (the execution-outbox dispatch pattern).
 */
export const extensionWorkflowDispatchTask = {
  slug: 'extension-workflow-dispatch',
  label: 'Dispatch due extension workflow schedules',
  inputSchema: [],
  outputSchema: [],
  retries: 0,
  concurrency: () => 'extension.workflow.dispatch',
  schedule: [
    { cron: '* * * * *', queue: 'operations', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req }: { req: any }) => {
    const service = await createPayloadWorkflowService(req.payload)
    await service.dispatchDue(new Date())
    return { output: {} }
  },
} as unknown as TaskConfig
