import type { CollectionConfig } from 'payload'

const operator = ({ req }: { req: { user?: { role?: string } | null } }) =>
  ['owner', 'administrator', 'staff'].includes(String(req.user?.role))

/**
 * HARD-12 / HC-111: durable queue-depth history. The
 * `operations-queue-depth-sample` task appends one row per queue
 * every five minutes (system writes via overrideAccess only — the
 * API surface is read-only for operators and closed to everyone
 * else), and prunes rows past the retention window in the same pass.
 * `status:operational` and the in-app diagnostics read these rows to
 * report trend and sustained near-cap pressure; HC-103's live probe
 * remains the point-in-time source.
 */
export const OperationsQueueSamples: CollectionConfig = {
  slug: 'operations-queue-samples',
  admin: { useAsTitle: 'queue', group: 'System', hidden: true },
  access: { create: () => false, delete: () => false, read: operator, update: () => false },
  fields: [
    { name: 'sampledAt', type: 'date', required: true, index: true },
    { name: 'queue', type: 'text', required: true, index: true },
    { name: 'pending', type: 'number', required: true },
    { name: 'cap', type: 'number', required: true },
  ],
  indexes: [{ fields: ['queue', 'sampledAt'] }],
}
