import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
} from '../modules/operations/operator-grants'
import type { CollectionConfig, Field } from 'payload'
import { ownerFields } from './canonical-shared'
import { queueJobGuarded } from '@/modules/operations/job-admission'
const base = (slug: string, title: string): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group: 'Quality Center' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [],
})
const select = (name: string, options: string[], defaultValue?: string): Field =>
  ({
    name,
    type: 'select',
    required: true,
    options,
    ...(defaultValue ? { defaultValue } : {}),
  }) as Field
const rel = (name: string, relationTo: string, required = false): Field =>
  ({ name, type: 'relationship', relationTo: relationTo as never, required, index: true }) as Field
export const QualityPolicies: CollectionConfig = {
  ...base('quality-policies', 'name'),
  fields: [
    ...ownerFields(),
    { name: 'name', type: 'text', required: true },
    select('status', ['draft', 'active', 'archived'], 'draft'),
    { name: 'releaseChecksRequired', type: 'checkbox', defaultValue: true },
    { name: 'rules', type: 'json', defaultValue: [] },
  ],
}
export const QualityRules: CollectionConfig = {
  ...base('quality-rules', 'key'),
  fields: [
    ...ownerFields(),
    rel('policy', 'quality-policies'),
    { name: 'key', type: 'text', required: true },
    { name: 'producer', type: 'text', required: true },
    { name: 'description', type: 'textarea', required: true },
    select('severity', ['informational', 'warning', 'publication_blocking'], 'warning'),
    { name: 'enabled', type: 'checkbox', defaultValue: true },
    { name: 'configuration', type: 'json', defaultValue: {} },
  ],
}
export const QualityScans: CollectionConfig = {
  ...base('quality-scans', 'id'),
  hooks: {
    afterChange: [
      async ({ doc, operation, req }) => {
        if (operation !== 'create' || doc.status !== 'queued' || doc.job) return doc
        const job = await queueJobGuarded(req.payload, {
          task: 'quality-scan',
          input: { scanId: String(doc.id) },
          queue: 'operations',
          req,
        } as never)
        return req.payload.update({
          collection: 'quality-scans',
          id: doc.id,
          data: { job: job.id },
          overrideAccess: true,
          req,
        } as never)
      },
    ],
  },
  fields: [
    ...ownerFields(),
    rel('policy', 'quality-policies'),
    select(
      'targetType',
      ['document', 'book', 'book-chapter', 'content-release', 'publication', 'space', 'site'],
      'document',
    ),
    { name: 'targetId', type: 'text', required: true },
    { name: 'revisionId', type: 'text' },
    select('status', ['queued', 'running', 'completed', 'incomplete', 'failed', 'stale'], 'queued'),
    { name: 'startedAt', type: 'date' },
    { name: 'completedAt', type: 'date' },
    { name: 'job', type: 'relationship', relationTo: 'payload-jobs' as never, index: true },
    { name: 'summary', type: 'json' },
  ],
}
export const QualityIssues: CollectionConfig = {
  ...base('quality-issues', 'dedupeKey'),
  fields: [
    ...ownerFields().filter((field) => !('name' in field) || field.name !== 'owner'),
    rel('scan', 'quality-scans'),
    rel('rule', 'quality-rules'),
    { name: 'dedupeKey', type: 'text', required: true, unique: true },
    { name: 'revisionId', type: 'text' },
    { name: 'targetType', type: 'text', required: true },
    { name: 'targetId', type: 'text', required: true },
    { name: 'surface', type: 'text' },
    select('severity', ['informational', 'warning', 'publication_blocking'], 'warning'),
    select('status', ['open', 'resolved', 'ignored', 'waived', 'uncertain'], 'open'),
    select('workflowState', ['new', 'assigned', 'in_remediation', 'ready_for_rescan'], 'new'),
    { name: 'category', type: 'text', required: true, defaultValue: 'content' },
    { name: 'message', type: 'textarea', required: true },
    { name: 'remediation', type: 'json' },
    rel('owner', 'users'),
    { name: 'firstSeenAt', type: 'date', required: true },
    { name: 'resolvedAt', type: 'date' },
    { name: 'lastSeenAt', type: 'date', required: true },
    { name: 'dependencyFingerprint', type: 'text' },
    { name: 'repairUrl', type: 'text' },
    { name: 'ignoredAt', type: 'date' },
    { name: 'ignoredReason', type: 'textarea' },
  ],
}
export const QualityExceptions: CollectionConfig = {
  ...base('quality-exceptions', 'reason'),
  fields: [
    ...ownerFields(),
    rel('rule', 'quality-rules', true),
    { name: 'targetType', type: 'text', required: true },
    { name: 'targetId', type: 'text', required: true },
    { name: 'reason', type: 'textarea', required: true },
    rel('actor', 'users', true),
    { name: 'expiresAt', type: 'date', required: true },
  ],
}
export const QualityWaivers: CollectionConfig = {
  ...base('quality-waivers', 'reason'),
  fields: [
    ...ownerFields(),
    rel('issue', 'quality-issues', true),
    { name: 'reason', type: 'textarea', required: true },
    rel('actor', 'users', true),
    { name: 'expiresAt', type: 'date', required: true },
    { name: 'authorizedBy', type: 'relationship', relationTo: 'users' as never, required: true },
  ],
}
export const QualityReports: CollectionConfig = {
  ...base('quality-reports', 'id'),
  fields: [
    ...ownerFields(),
    rel('scan', 'quality-scans', true),
    { name: 'report', type: 'json', required: true },
    { name: 'generatedAt', type: 'date', required: true },
  ],
}
