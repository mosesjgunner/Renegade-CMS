import { jobsQueueScheduleGuard } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload task request types are collection-polymorphic. */
import type { TaskConfig } from 'payload'

import { createPayloadCommerceService } from './commerce-service'

/**
 * EXTENSION-PRO A09: the outbox delivery pump as a Payload Job.
 * Claimed by the optional integrations module (module-registry), so
 * a floor deployment registers neither the task nor the commerce
 * collections — and the commerce stores fail closed there before a
 * job could ever be queued.
 *
 * The pump is deliberately boring: it walks pending delivery rows,
 * hands each committed event to its consumer, and records the ack.
 * Because the outbox row and the ledger change commit together, a
 * restart between commit and delivery is recovered by the next pump
 * pass — the delivery rows are the durable cursor, and consumer-side
 * dedupe by (site, event) makes a redelivery harmless.
 */
export const extensionCommerceDeliverTask = {
  slug: 'extension-commerce-deliver',
  label: 'Deliver committed extension commerce events',
  inputSchema: [],
  outputSchema: [],
  retries: 0,
  concurrency: () => 'extension.commerce.deliver',
  schedule: [
    { cron: '* * * * *', queue: 'operations', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req }: { req: any }) => {
    const service = await createPayloadCommerceService(req.payload)
    await service.pumpDeliveries()
    return { output: {} }
  },
} as unknown as TaskConfig
