import { guardTimelineWrite } from '../modules/events/timeline'
import type { CollectionConfig, Field } from 'payload'
import { APIError } from 'payload'
import { ownerFields, retentionFields } from './canonical-shared'
import { validateFormSchema, validateEmailBlocks } from '../modules/audience/contracts'
import { approvedRenderSnapshot, validateEmailDesign } from '../modules/audience/email-composer'
import { validateAutomation, validateSegmentTree } from '../modules/audience/engine'
import { formAccess, guardFormWrite } from '../modules/audience/form-access'
import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  resolveOperatorGrantContext,
} from '../modules/operations/operator-grants'

const staffOnly = ({ req }: { req: { user?: { role?: string } | null } }) =>
  ['owner', 'administrator', 'staff'].includes(String(req.user?.role))
const deferredAudienceCollections = new Set([
  'form-definitions',
  'form-schemas',
  'form-submissions',
  'submission-attachments',
  'digest-definitions',
  'digest-runs',
])
const base = (slug: string, title: string, group = 'Audience'): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group, hidden: deferredAudienceCollections.has(slug) },
  access: deferredAudienceCollections.has(slug)
    ? { create: () => false, delete: () => false, read: () => false, update: () => false }
    : { create: staffOnly, delete: staffOnly, read: staffOnly, update: staffOnly },
  fields: [],
})
const scopedBase = (slug: string, title: string, group = 'Audience'): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group, hidden: deferredAudienceCollections.has(slug) },
  access: deferredAudienceCollections.has(slug)
    ? { create: () => false, delete: () => false, read: () => false, update: () => false }
    : {
        create: operatorSiteCreateAccess,
        delete: operatorSiteReadAccess,
        read: operatorSiteReadAccess,
        update: operatorSiteUpdateAccess,
      },
  fields: [],
})
const scope = () => [...ownerFields()]
const ref = (name: string, relationTo: string | string[], required = false): Field =>
  ({ name, type: 'relationship', relationTo: relationTo as never, required, index: true }) as Field
const status = (name: string, options: string[], defaultValue?: string): Field =>
  ({
    name,
    type: 'select',
    required: true,
    options,
    ...(defaultValue ? { defaultValue } : {}),
  }) as Field

export const FormDefinitions: CollectionConfig = {
  ...base('form-definitions', 'name'),
  admin: { useAsTitle: 'name', group: 'Audience' },
  access: { create: staffOnly, read: formAccess(), update: formAccess(), delete: formAccess() },
  hooks: { beforeChange: [guardFormWrite('definition')] },
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    { name: 'title', type: 'text' },
    { name: 'copy', type: 'textarea' },
    status(
      'template',
      [
        'contact',
        'newsletter-signup',
        'volunteer',
        'sponsorship-inquiry',
        'advertiser-media-kit',
        'donation-interest',
        'reader-submission',
        'confidential-tip',
        'event-rsvp',
        'survey',
        'poll',
        'application',
        'waitlist',
        'quote-request',
        'product-preorder-interest',
        'custom',
      ],
      'custom',
    ),
    { name: 'publicPath', type: 'text', required: true, unique: true },
    status('visibility', ['public', 'private', 'members'], 'public'),
    { name: 'activeSchema', type: 'relationship', relationTo: 'form-schemas' as never },
    { name: 'settings', type: 'json', required: true, defaultValue: {} },
    {
      name: 'actions',
      type: 'json',
      defaultValue: [],
      admin: {
        description:
          'Supported intake actions: create-contact and create-task. Execution results and failures are saved on the submission.',
      },
    },
    ...retentionFields(),
  ],
}
export const FormSchemas: CollectionConfig = {
  ...base('form-schemas', 'version'),
  admin: { useAsTitle: 'version', group: 'Audience' },
  access: {
    create: staffOnly,
    read: formAccess(true),
    update: formAccess(true),
    delete: () => false,
  },
  hooks: { beforeChange: [guardFormWrite('schema')] },
  fields: [
    ref('form', 'form-definitions', true),
    { name: 'version', type: 'number', required: true },
    status('state', ['draft', 'published', 'retired'], 'draft'),
    { name: 'locale', type: 'text', required: true, defaultValue: 'en' },
    {
      name: 'schema',
      type: 'json',
      required: true,
      validate: (value) => {
        const fields = (value as { fields?: unknown } | undefined)?.fields
        if (!Array.isArray(fields)) return 'A schema requires a fields array.'
        const errors = validateFormSchema({ fields: fields as never })
        return errors.length ? errors.join(' ') : true
      },
      admin: {
        description:
          'Supported fields: text, email, textarea, select, radio, checkbox, number, date, and hidden. File inputs are intentionally unsupported.',
      },
    },
    { name: 'consentText', type: 'textarea' },
    {
      name: 'consentRevision',
      type: 'text',
      admin: { description: 'Immutable reviewed legal/consent revision used by this locale.' },
    },
    status(
      'consentTranslationStatus',
      ['not-required', 'reviewed', 'outdated', 'machine-generated'],
      'not-required',
    ),
    {
      name: 'translationProject',
      type: 'text',
      admin: {
        description:
          'Prompt 2 TranslationProject identifier; legal text is never silently machine substituted.',
      },
    },
    {
      name: 'localeCompleteness',
      type: 'json',
      admin: { description: 'Prompt 2 LocaleCompleteness snapshot for this schema revision.' },
    },
    { name: 'brandSnapshot', type: 'json' },
    { name: 'publishedAt', type: 'date' },
  ],
  indexes: [{ fields: ['form', 'version'], unique: true }],
}
export const FormSubmissions: CollectionConfig = {
  ...base('form-submissions', 'id'),
  admin: { useAsTitle: 'id', group: 'Audience' },
  access: { create: () => false, read: formAccess(), update: formAccess(), delete: () => false },
  hooks: { beforeChange: [guardFormWrite('submission')] },
  fields: [
    ...scope(),
    ref('form', 'form-definitions', true),
    ref('schema', 'form-schemas', true),
    status(
      'status',
      ['received', 'challenged', 'held', 'triaged', 'accepted', 'rejected', 'redacted', 'expired'],
      'received',
    ),
    { name: 'locale', type: 'text', required: true },
    { name: 'values', type: 'json', required: true, access: { read: staffOnly } },
    { name: 'consentSnapshot', type: 'json', access: { read: staffOnly } },
    {
      name: 'privacyClass',
      type: 'select',
      required: true,
      defaultValue: 'standard',
      options: ['standard', 'sensitive', 'confidential'],
    },
    { name: 'abuse', type: 'json', access: { read: staffOnly } },
    ref('contact', 'contacts'),
    ref('organization', 'organizations'),
    ref('workflowItem', 'workflow-items'),
    { name: 'idempotencyKey', type: 'text', index: true },
    { name: 'actionState', type: 'json', defaultValue: [], access: { read: staffOnly } },
    { name: 'reviewNotes', type: 'json', defaultValue: [], access: { read: staffOnly } },
    { name: 'submittedAt', type: 'date', index: true },
    ...retentionFields(),
  ],
}
export const SubmissionAttachments: CollectionConfig = {
  ...base('submission-attachments', 'filename'),
  fields: [
    ref('submission', 'form-submissions', true),
    ref('media', 'media-assets'),
    { name: 'filename', type: 'text', required: true },
    { name: 'contentType', type: 'text' },
    { name: 'size', type: 'number' },
    status('scanStatus', ['pending', 'clean', 'rejected'], 'pending'),
    { name: 'private', type: 'checkbox', defaultValue: true },
  ],
}
export const Contacts: CollectionConfig = {
  ...base('contacts', 'displayName', 'CRM'),
  access: { create: staffOnly, read: formAccess(), update: formAccess(), delete: formAccess() },
  hooks: { beforeChange: [guardTimelineWrite()] },
  fields: [
    ...scope(),
    { name: 'displayName', type: 'text', required: true },
    { name: 'email', type: 'email', index: true },
    { name: 'emailHash', type: 'text', index: true },
    { name: 'phoneE164', type: 'text', index: true },
    ref('member', 'members'),
    status('status', ['lead', 'active', 'inactive', 'blocked', 'archived'], 'lead'),
    { name: 'profile', type: 'json' },
    {
      name: 'mergeState',
      type: 'select',
      defaultValue: 'clear',
      options: ['clear', 'proposed', 'merged'],
    },
    ref('mergedInto', 'contacts'),
    ...retentionFields(),
  ],
}
export const Organizations: CollectionConfig = {
  ...scopedBase('organizations', 'name', 'CRM'),
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    { name: 'domain', type: 'text', index: true },
    status('status', ['lead', 'active', 'inactive', 'archived'], 'lead'),
    { name: 'metadata', type: 'json' },
    ...retentionFields(),
  ],
}
export const RelationshipRecords: CollectionConfig = {
  ...scopedBase('relationship-records', 'id', 'CRM'),
  fields: [
    ...scope(),
    ref('contact', 'contacts', true),
    ref('organization', 'organizations'),
    { name: 'role', type: 'text' },
    { name: 'related', type: 'json' },
    { name: 'context', type: 'json' },
  ],
}
export const ContactTags: CollectionConfig = {
  ...scopedBase('contact-tags', 'name', 'CRM'),
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    { name: 'color', type: 'text' },
  ],
  indexes: [{ fields: ['site', 'name'], unique: true }],
}
export const ContactTaggings: CollectionConfig = {
  ...base('contact-taggings', 'id', 'CRM'),
  fields: [
    ref('contact', 'contacts', true),
    ref('tag', 'contact-tags', true),
    { name: 'source', type: 'text' },
  ],
  indexes: [{ fields: ['contact', 'tag'], unique: true }],
}
export const InteractionRecords: CollectionConfig = {
  ...scopedBase('interaction-records', 'occurredAt', 'CRM'),
  fields: [
    ...scope(),
    ref('contact', 'contacts'),
    ref('organization', 'organizations'),
    status(
      'kind',
      ['form', 'email', 'call', 'meeting', 'note', 'campaign', 'order', 'contribution'],
      'form',
    ),
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'summary', type: 'textarea' },
    { name: 'references', type: 'json' },
  ],
}
export const RelationshipNotes: CollectionConfig = {
  ...scopedBase('relationship-notes', 'id', 'CRM'),
  fields: [
    ...scope(),
    ref('contact', 'contacts'),
    ref('organization', 'organizations'),
    { name: 'body', type: 'textarea', required: true, access: { read: staffOnly } },
    { name: 'private', type: 'checkbox', defaultValue: true },
  ],
}
export const DealsOrOpportunities: CollectionConfig = {
  ...scopedBase('deals-opportunities', 'title', 'CRM'),
  fields: [
    ...scope(),
    ref('contact', 'contacts'),
    ref('organization', 'organizations'),
    ref('campaign', 'campaigns'),
    { name: 'title', type: 'text', required: true },
    status(
      'stage',
      ['new', 'qualified', 'proposal', 'creative-approval', 'placement', 'won', 'lost'],
      'new',
    ),
    { name: 'amount', type: 'number' },
    { name: 'currency', type: 'text', defaultValue: 'USD' },
    ref('ownerAssignment', 'owner-assignments'),
    ref('nextAction', 'next-actions'),
  ],
}
export const OwnerAssignments: CollectionConfig = {
  ...scopedBase('owner-assignments', 'id', 'CRM'),
  fields: [
    ...scope(),
    ref('assignee', 'users'),
    { name: 'subject', type: 'json', required: true },
    { name: 'assignedAt', type: 'date', required: true },
  ],
}
export const NextActions: CollectionConfig = {
  ...scopedBase('next-actions', 'title', 'CRM'),
  fields: [
    ...scope(),
    { name: 'title', type: 'text', required: true },
    { name: 'dueAt', type: 'date' },
    status('status', ['open', 'done', 'cancelled'], 'open'),
    { name: 'subject', type: 'json', required: true },
  ],
}
export const WorkflowItems: CollectionConfig = {
  ...base('workflow-items', 'title', 'Operations'),
  access: { create: staffOnly, read: formAccess(), update: formAccess(), delete: formAccess() },
  hooks: { beforeChange: [guardTimelineWrite()] },
  fields: [
    ...scope(),
    { name: 'title', type: 'text', required: true },
    status(
      'type',
      [
        'campaign-launch',
        'sponsor-approval',
        'social-package',
        'event-production',
        'product-launch',
        'media-processing',
        'moderation',
        'outreach',
        'form-intake',
        'partner-follow-up',
        'system-exception',
        'custom',
      ],
      'custom',
    ),
    status(
      'status',
      ['open', 'in-progress', 'blocked', 'completed', 'cancelled', 'reopened'],
      'open',
    ),
    status('priority', ['low', 'normal', 'high', 'urgent'], 'normal'),
    ref('assignee', 'users'),
    { name: 'watchers', type: 'relationship', relationTo: 'users' as never, hasMany: true },
    { name: 'startsAt', type: 'date' },
    { name: 'dueAt', type: 'date' },
    { name: 'checklist', type: 'json', defaultValue: [] },
    { name: 'comments', type: 'json', defaultValue: [] },
    {
      name: 'attachments',
      type: 'relationship',
      relationTo: 'media-assets' as never,
      hasMany: true,
    },
    { name: 'sourceReferences', type: 'json' },
    {
      name: 'dependencies',
      type: 'relationship',
      relationTo: 'workflow-items' as never,
      hasMany: true,
    },
    { name: 'outcome', type: 'json' },
    { name: 'audit', type: 'json', defaultValue: [] },
    ref('calendarEntry', 'calendar-entries'),
  ],
}
export const AudienceLists: CollectionConfig = {
  ...scopedBase('audience-lists', 'name'),
  hooks: {
    beforeChange: [
      // ACQ-01E: confirmation is not optional. The flag is pinned
      // on so no admin edit can re-arm single-opt-in force
      // activation; the subscribe service ignores `false` rows
      // that predate this rule as well.
      ({ data }) => ({ ...data, doubleOptIn: true }),
    ],
  },
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    { name: 'description', type: 'textarea' },
    status('status', ['active', 'archived'], 'active'),
    {
      name: 'doubleOptIn',
      type: 'checkbox',
      defaultValue: true,
      admin: {
        readOnly: true,
        description:
          'Always on: a subscriber is only ever activated after confirming from their own inbox. There is no single-opt-in mode.',
      },
    },
    {
      name: 'provenance',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Operator/import source and immutable audit reference. A list is never consent.',
      },
    },
  ],
}
export const AudienceSegments: CollectionConfig = {
  ...scopedBase('audience-segments', 'name'),
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    {
      name: 'definition',
      type: 'json',
      required: true,
      validate: (value) => {
        const errors = validateSegmentTree(value as never)
        return errors.length ? errors.join(' ') : true
      },
    },
    {
      name: 'version',
      type: 'text',
      required: true,
      admin: { description: 'Immutable SHA-256 version of the typed definition at approval.' },
    },
    { name: 'lastEvaluation', type: 'json' },
    { name: 'consentBasisRequired', type: 'checkbox', defaultValue: true },
    status('status', ['active', 'archived'], 'active'),
  ],
}
export const AudienceMemberships: CollectionConfig = {
  ...base('audience-memberships', 'id'),
  hooks: {
    beforeChange: [
      // ACQ-01E: the admin-add shortcut is closed. Staff cannot
      // hand-activate a list membership from the admin/API — an
      // active membership is earned only by the address owner's
      // own confirmation (the double-opt-in service, which writes
      // without a staff user). Staff may still create a pending
      // membership, which sends nothing until confirmed.
      ({ data, originalDoc, req }) => {
        const nextStatus = data.status ?? originalDoc?.status
        if (req.user && nextStatus === 'active' && originalDoc?.status !== 'active')
          throw new APIError(
            'A membership cannot be activated by staff. The subscriber must confirm from their own inbox first.',
            400,
          )
        return data
      },
    ],
  },
  fields: [
    ref('subscriber', 'subscribers', true),
    ref('audienceList', 'audience-lists', true),
    status('status', ['pending', 'active', 'unsubscribed', 'suppressed'], 'pending'),
    { name: 'confirmedAt', type: 'date' },
    { name: 'source', type: 'text', required: true, defaultValue: 'form' },
  ],
  indexes: [{ fields: ['subscriber', 'audienceList'], unique: true }],
}
export const SubscriberConfirmationTokens: CollectionConfig = {
  ...base('subscriber-confirmation-tokens', 'tokenHash'),
  fields: [
    ref('subscriber', 'subscribers', true),
    ref('audienceList', 'audience-lists'),
    { name: 'tokenHash', type: 'text', required: true, unique: true, index: true },
    { name: 'expiresAt', type: 'date', required: true },
    { name: 'usedAt', type: 'date' },
    { name: 'locale', type: 'text', required: true },
    { name: 'consentWording', type: 'textarea', required: true },
    { name: 'purpose', type: 'text', defaultValue: 'confirmation' },
    { name: 'revokedAt', type: 'date' },
  ],
}
export const Subscribers: CollectionConfig = {
  ...scopedBase('subscribers', 'emailHash'),
  fields: [
    ...scope(),
    { name: 'email', type: 'email', required: true, access: { read: staffOnly } },
    { name: 'emailHash', type: 'text', required: true, index: true },
    ref('member', 'members'),
    ref('contact', 'contacts'),
    status('status', ['pending', 'active', 'unsubscribed', 'suppressed'], 'pending'),
    { name: 'verifiedAt', type: 'date' },
    { name: 'globalUnsubscribedAt', type: 'date' },
    { name: 'erasedAt', type: 'date' },
  ],
  indexes: [{ fields: ['site', 'emailHash'], unique: true }],
}
export const ConsentEvents: CollectionConfig = {
  ...scopedBase('consent-events', 'occurredAt'),
  fields: [
    ...scope(),
    ref('subscriber', 'subscribers'),
    ref('contact', 'contacts'),
    ref('formSubmission', 'form-submissions'),
    ref('audienceList', 'audience-lists'),
    status(
      'event',
      [
        'requested',
        'double-opt-in-confirmed',
        'unsubscribe',
        'resubscribe',
        'imported',
        'bounce',
        'complaint',
        'preference-granted',
        'preference-withdrawn',
        'operator-correction',
        'erased',
      ],
      'requested',
    ),
    { name: 'basis', type: 'text', required: true },
    { name: 'wording', type: 'textarea' },
    { name: 'locale', type: 'text' },
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'evidence', type: 'json' },
    { name: 'channel', type: 'select', options: ['email', 'sms', 'rcs', 'push', 'postal'] },
    { name: 'purpose', type: 'text' },
    { name: 'policyVersion', type: 'text' },
    { name: 'captureSource', type: 'text' },
    { name: 'proofReference', type: 'text' },
    { name: 'jurisdiction', type: 'text' },
    { name: 'actor', type: 'relationship', relationTo: 'users' as never },
    { name: 'ipDigest', type: 'text' },
    { name: 'userAgentDigest', type: 'text' },
  ],
}
export const Preferences: CollectionConfig = {
  ...base('preferences', 'id'),
  fields: [
    ref('subscriber', 'subscribers', true),
    ref('audienceList', 'audience-lists'),
    { name: 'preferences', type: 'json', required: true },
    { name: 'derivedAt', type: 'date' },
  ],
}
export const Suppressions: CollectionConfig = {
  ...scopedBase('suppressions', 'emailHash'),
  fields: [
    ...scope(),
    { name: 'emailHash', type: 'text', required: true, index: true },
    status(
      'reason',
      ['unsubscribe', 'bounce', 'complaint', 'provider', 'invalid', 'block', 'operator', 'legal'],
      'unsubscribe',
    ),
    { name: 'provider', type: 'text' },
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'global', type: 'checkbox', defaultValue: true },
    { name: 'scope', type: 'text', defaultValue: 'site' },
    { name: 'source', type: 'text' },
    { name: 'details', type: 'json' },
  ],
  indexes: [{ fields: ['site', 'emailHash', 'reason'], unique: true }],
}
export const EmailMessages: CollectionConfig = {
  ...scopedBase('email-messages', 'subject', 'Audience'),
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation, req }) => {
        if (operation === 'create' && req.user && data.status === 'scheduled')
          throw new APIError('Save a draft and submit it for review before scheduling.', 400)
        if (operation !== 'update' || !originalDoc) return data
        const material = [
          'subject',
          'preheader',
          'blocks',
          'messageDesign',
          'emailTemplate',
          'templateVersion',
        ].some(
          (key) => key in data && JSON.stringify(data[key]) !== JSON.stringify(originalDoc[key]),
        )
        if (!material && data.status === 'scheduled') {
          if (originalDoc.status !== 'review')
            throw new APIError('Submit the message for review before scheduling.', 400)
          const errors = validateEmailBlocks(originalDoc.blocks ?? [])
          if (originalDoc.messageDesign)
            errors.push(...validateEmailDesign(originalDoc.messageDesign, originalDoc.kind))
          if (errors.length) throw new APIError(errors.join(' '), 400)
          if (!data.scheduledFor || !Number.isFinite(new Date(data.scheduledFor).getTime()))
            throw new APIError('A valid scheduled time is required.', 400)
          return {
            ...data,
            reviewedAt: new Date().toISOString(),
            approvedRender: originalDoc.messageDesign
              ? approvedRenderSnapshot(originalDoc.messageDesign, {
                  origin: process.env.APP_URL ?? 'http://localhost:3000',
                  subject: originalDoc.subject,
                })
              : null,
          }
        }
        return material
          ? {
              ...data,
              status: 'draft',
              approvedRender: null,
              approvalInvalidatedAt: new Date().toISOString(),
            }
          : data
      },
    ],
  },
  fields: [
    ...scope(),
    { name: 'subject', type: 'text', required: true },
    { name: 'preheader', type: 'text' },
    {
      name: 'senderIdentity',
      type: 'json',
      admin: {
        description:
          'Reviewed from/reply-to identity; provider readiness is checked before test send.',
      },
    },
    { name: 'purpose', type: 'text', defaultValue: 'newsletter' },
    { name: 'channel', type: 'select', options: ['email'], defaultValue: 'email' },
    { name: 'language', type: 'text', defaultValue: 'en' },
    { name: 'blocks', type: 'json', required: true },
    {
      name: 'messageDesign',
      type: 'json',
      admin: {
        description: 'AUD-03 versioned email-only design. Never website CSS/JS or arbitrary HTML.',
      },
    },
    ref('emailTemplate', 'email-templates'),
    { name: 'templateVersion', type: 'text' },
    { name: 'variantKey', type: 'text', defaultValue: 'control' },
    { name: 'parentMessage', type: 'relationship', relationTo: 'email-messages' as never },
    {
      name: 'approvedRender',
      type: 'json',
      admin: { description: 'Immutable deterministic HTML/text/hash pinned at approval.' },
    },
    { name: 'approvalInvalidatedAt', type: 'date' },
    { name: 'kind', type: 'select', required: true, options: ['transactional', 'bulk', 'digest'] },
    status(
      'status',
      ['draft', 'review', 'scheduled', 'queued', 'sending', 'sent', 'cancelled', 'failed'],
      'draft',
    ),
    { name: 'scheduledFor', type: 'date' },
    { name: 'idempotencyKey', type: 'text', unique: true },
    { name: 'tracking', type: 'json' },
    {
      name: 'audience',
      type: 'json',
      admin: { description: 'Lists/segments frozen at review; no hidden personalization.' },
    },
    ref('recipientSnapshot', 'recipient-snapshots'),
    { name: 'priority', type: 'number', defaultValue: 100 },
    { name: 'reviewedAt', type: 'date' },
    { name: 'cancelCutoffAt', type: 'date' },
    { name: 'translationProject', type: 'text' },
    { name: 'localeCompleteness', type: 'json' },
  ],
}
export const EmailTemplates: CollectionConfig = {
  ...scopedBase('email-templates', 'name', 'Audience'),
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    { name: 'version', type: 'text', required: true },
    { name: 'locale', type: 'text', required: true, defaultValue: 'en' },
    { name: 'brandTokens', type: 'json', required: true, defaultValue: {} },
    {
      name: 'registeredBlocks',
      type: 'json',
      required: true,
      defaultValue: [
        'heading',
        'text',
        'button',
        'divider',
        'spacer',
        'image',
        'content-card',
        'social-links',
        'legal',
      ],
    },
    { name: 'layoutRegions', type: 'json', required: true, defaultValue: ['body', 'footer'] },
    {
      name: 'plainTextStrategy',
      type: 'select',
      options: ['generated', 'custom'],
      defaultValue: 'generated',
    },
    status('status', ['draft', 'active', 'retired'], 'draft'),
  ],
  indexes: [{ fields: ['site', 'name', 'version'], unique: true }],
}
export const DeliveryIdentities: CollectionConfig = {
  ...scopedBase('delivery-identities', 'emailHash'),
  fields: [
    ...scope(),
    { name: 'emailHash', type: 'text', required: true, index: true },
    { name: 'provider', type: 'text', required: true },
    { name: 'providerRecipientId', type: 'text' },
    { name: 'metadata', type: 'json' },
  ],
}
export const EmailDeliveries: CollectionConfig = {
  ...base('email-deliveries', 'idempotencyKey'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      if (!req.payload.collections['email-messages']) return false
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const messages = await req.payload.find({
        collection: 'email-messages',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { message: { in: messages.docs.map((m) => String(m.id)) } }
    },
  },
  fields: [
    ref('message', 'email-messages', true),
    ref('subscriber', 'subscribers'),
    { name: 'recipientEmail', type: 'email', required: true, access: { read: staffOnly } },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    status(
      'status',
      [
        'queued',
        'sending',
        'accepted',
        'sent',
        'delivered',
        'deferred',
        'bounced',
        'complained',
        'unknown',
        'cancelled',
        'failed',
        'dead-letter',
      ],
      'queued',
    ),
    { name: 'provider', type: 'text' },
    { name: 'providerMessageId', type: 'text' },
    { name: 'attempts', type: 'number', defaultValue: 0 },
    { name: 'acceptedAt', type: 'date' },
    { name: 'nextAttemptAt', type: 'date', index: true },
    { name: 'leaseUntil', type: 'date', index: true },
    { name: 'renderHash', type: 'text', index: true },
    { name: 'rfcMessageId', type: 'text', index: true },
    { name: 'unsubscribeToken', type: 'text', access: { read: staffOnly } },
    {
      name: 'messageSnapshot',
      type: 'json',
      admin: { description: 'Immutable subject/body revision rendered for this recipient.' },
    },
    { name: 'outcome', type: 'json' },
    { name: 'recipientSnapshotHash', type: 'text', index: true },
  ],
}
/** Sanitized, idempotent operational evidence. Never persist a provider's raw payload. */
export const EmailDeliveryEvents: CollectionConfig = {
  ...base('email-delivery-events', 'idempotencyKey', 'Audience'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      if (
        !req.payload.collections['email-messages'] ||
        !req.payload.collections['email-deliveries']
      ) {
        return false
      }
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const messages = await req.payload.find({
        collection: 'email-messages',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      const deliveries = await req.payload.find({
        collection: 'email-deliveries',
        where: { message: { in: messages.docs.map((m) => String(m.id)) } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { delivery: { in: deliveries.docs.map((d) => String(d.id)) } }
    },
  },
  fields: [
    ref('delivery', 'email-deliveries', true),
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'provider', type: 'text', required: true },
    { name: 'providerEventId', type: 'text', index: true },
    status(
      'event',
      ['accepted', 'delivered', 'deferred', 'bounce', 'complaint', 'unsubscribe', 'suppression'],
      'accepted',
    ),
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'evidence', type: 'json', required: true, defaultValue: {} },
  ],
}
/**
 * RC3-EMAIL-01: durable outbox for account + operational mail. Audience mail
 * keeps the proven email-deliveries outbox; account mail previously had no
 * durable record at all (inline sends discarded their results). The rendered
 * payload is stored encrypted — action tokens never appear in operator views,
 * logs, or telemetry. See docs/rc/email/EMAIL_CONTRACTS.md §2.
 */
export const EmailIntents: CollectionConfig = {
  ...base('email-intents', 'idempotencyKey', 'Audience'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: staffOnly,
  },
  fields: [
    // Site is optional: account mail is often installation-level (the
    // sign-in route resolves a site context, not always a site record).
    ref('site', 'sites'),
    {
      name: 'purpose',
      type: 'select',
      required: true,
      index: true,
      options: [
        'member-sign-in',
        'member-email-link',
        'staff-invitation',
        'migration-invitation',
        'account-recovery',
        'order-receipt',
        'community-notification',
        'form-notification',
        'telecom-fallback',
        'admin-alert',
      ],
    },
    status('trafficClass', ['account', 'operational'], 'account'),
    { name: 'recipientEmail', type: 'email', required: true, access: { read: staffOnly } },
    { name: 'recipientHash', type: 'text', required: true, index: true },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    { name: 'fromIdentity', type: 'text' },
    { name: 'subject', type: 'text', required: true },
    {
      name: 'payloadCiphertext',
      type: 'textarea',
      required: true,
      access: { read: () => false },
      admin: { description: 'AES-256-GCM encrypted rendered message (text/html/replyTo).' },
    },
    status(
      'submission',
      [
        'queued',
        'held',
        'leased',
        'submitting',
        'accepted',
        'rejected',
        'unknown',
        'expired',
        'cancelled',
        'retry-scheduled',
      ],
      'queued',
    ),
    status(
      'receiving',
      ['unobserved', 'deferred', 'remote-accepted', 'bounced', 'provider-failed'],
      'unobserved',
    ),
    status('placement', ['unobserved', 'inbox', 'inbox-tab', 'spam', 'other'], 'unobserved'),
    status(
      'actionState',
      ['not-observed', 'completed', 'expired', 'revoked', 'consumed'],
      'not-observed',
    ),
    { name: 'provider', type: 'text' },
    { name: 'providerMessageId', type: 'text', index: true },
    { name: 'attempts', type: 'number', defaultValue: 0 },
    { name: 'attemptBudget', type: 'number', defaultValue: 4 },
    { name: 'leaseOwner', type: 'text' },
    { name: 'leaseUntil', type: 'date', index: true },
    { name: 'nextAttemptAt', type: 'date', index: true },
    { name: 'expiresAt', type: 'date', required: true, index: true },
    { name: 'acceptedAt', type: 'date' },
    { name: 'events', type: 'json', defaultValue: [] },
    { name: 'lastError', type: 'json' },
  ],
}
/**
 * CSI-05H: the durable per-recipient record for migration invitations.
 * One row per (site, migration project, recipient address). A row is
 * created only by the invitation service (src/modules/portability/
 * migration/invitations.ts) from a contact the migration imported as
 * an invitation candidate; it is never an account, a subscription or
 * an affiliate artifact. Eligibility is consent-with-evidence ONLY:
 * unknown-consent candidates are recorded as `blocked`, never silently
 * dropped, and suppression/consent are re-checked at send time before
 * an email intent is enqueued. Only the SHA-256 hash of the single-use
 * invitation token is stored; the token itself appears once, inside
 * the encrypted intent payload. Rows are service-written only —
 * operators read them, they do not hand-edit sending state.
 */
export const MigrationInvitations: CollectionConfig = {
  ...base('migration-invitations', 'email', 'Audience'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  fields: [
    ...scope(),
    { name: 'migrationProjectId', type: 'text', required: true, index: true },
    ref('contact', 'contacts', true),
    ref('subscriber', 'subscribers'),
    { name: 'email', type: 'email', required: true, access: { read: staffOnly } },
    { name: 'emailHash', type: 'text', required: true, index: true },
    status(
      'status',
      [
        'candidate',
        'blocked',
        'approved',
        'queued',
        'sent',
        'failed',
        'suppressed',
        'revoked',
        'expired',
      ],
      'candidate',
    ),
    {
      name: 'blockReason',
      type: 'text',
      admin: {
        description:
          'Why this recipient is not being invited (consent, suppression or send-time re-check). Blocked recipients are always counted, never silently dropped.',
      },
    },
    { name: 'consentBasis', type: 'text', required: true },
    { name: 'consentEvidence', type: 'text' },
    { name: 'consentCapturedAt', type: 'date' },
    {
      name: 'tokenHash',
      type: 'text',
      unique: true,
      index: true,
      access: { read: () => false },
      admin: {
        description: 'SHA-256 of the single-use invitation token. The token is never stored.',
      },
    },
    { name: 'tokenExpiresAt', type: 'date' },
    { name: 'tokenUsedAt', type: 'date' },
    ref('emailIntent', 'email-intents'),
    ref('approvedBy', 'users'),
    { name: 'approvedAt', type: 'date' },
    { name: 'sentAt', type: 'date' },
    { name: 'events', type: 'json', defaultValue: [] },
  ],
  indexes: [{ fields: ['site', 'migrationProjectId', 'emailHash'], unique: true }],
}
/**
 * RC3-EMAIL-01: pause controls evaluated immediately before every dispatch
 * (docs/rc/email/EMAIL_CONTRACTS.md §4). Any matching active pause blocks.
 */
export const EmailPauses: CollectionConfig = {
  ...scopedBase('email-pauses', 'scope', 'Audience'),
  fields: [
    // Optional: global-class and provider-boundary pauses have no site.
    ref('site', 'sites'),
    status(
      'scope',
      ['global-class', 'provider-boundary', 'site', 'site-class', 'campaign'],
      'site-class',
    ),
    {
      name: 'trafficClass',
      type: 'select',
      options: ['account', 'operational', 'audience_confirmation', 'audience'],
    },
    { name: 'boundary', type: 'select', options: ['account', 'audience'] },
    { name: 'campaignId', type: 'text', index: true },
    { name: 'reason', type: 'text', required: true },
    { name: 'active', type: 'checkbox', defaultValue: true, index: true },
  ],
}
export const ActivityEvents: CollectionConfig = {
  ...scopedBase('activity-events', 'type', 'Notifications'),
  fields: [
    ...scope(),
    { name: 'type', type: 'text', required: true, index: true },
    { name: 'actor', type: 'json' },
    { name: 'object', type: 'json' },
    { name: 'payload', type: 'json', access: { read: staffOnly } },
    { name: 'visibilitySnapshot', type: 'json' },
    { name: 'occurredAt', type: 'date', required: true },
  ],
}
export const Notifications: CollectionConfig = {
  ...base('notifications', 'id', 'Notifications'),
  fields: [
    ref('activityEvent', 'activity-events', true),
    ref('recipientMember', 'members', true),
    status('status', ['unread', 'read', 'archived'], 'unread'),
    { name: 'channels', type: 'json', required: true },
    { name: 'readAt', type: 'date' },
    { name: 'mutedUntil', type: 'date' },
  ],
  indexes: [{ fields: ['activityEvent', 'recipientMember'], unique: true }],
}
export const NotificationPreferences: CollectionConfig = {
  ...base('notification-preferences', 'id', 'Notifications'),
  fields: [
    ref('member', 'members', true),
    { name: 'rules', type: 'json', required: true },
    { name: 'quietHours', type: 'json' },
  ],
}
export const NotificationChannels: CollectionConfig = {
  ...base('notification-channels', 'address', 'Notifications'),
  fields: [
    ref('member', 'members', true),
    status('kind', ['in-app', 'email', 'push'], 'in-app'),
    { name: 'address', type: 'text' },
    { name: 'enabled', type: 'checkbox', defaultValue: true },
    { name: 'verifiedAt', type: 'date' },
  ],
}
export const DigestDefinitions: CollectionConfig = {
  ...scopedBase('digest-definitions', 'name', 'Notifications'),
  fields: [
    ...scope(),
    ref('member', 'members'),
    { name: 'name', type: 'text', required: true },
    { name: 'filters', type: 'json', required: true },
    status('cadence', ['immediate', 'daily', 'weekly', 'custom'], 'weekly'),
    { name: 'channels', type: 'json', required: true },
    { name: 'template', type: 'json' },
    { name: 'reviewRequired', type: 'checkbox', defaultValue: false },
  ],
}
export const DigestRuns: CollectionConfig = {
  ...base('digest-runs', 'id', 'Notifications'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const defs = await req.payload.find({
        collection: 'digest-definitions',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { definition: { in: defs.docs.map((d) => String(d.id)) } }
    },
  },
  fields: [
    ref('definition', 'digest-definitions', true),
    { name: 'sourceEventIds', type: 'json', required: true },
    { name: 'frozenAt', type: 'date', required: true },
    status('status', ['draft', 'queued', 'sent', 'failed', 'cancelled'], 'draft'),
    { name: 'outcome', type: 'json' },
  ],
}
export const DeliveryReceipts: CollectionConfig = {
  ...base('delivery-receipts', 'id', 'Notifications'),
  fields: [
    ref('delivery', 'email-deliveries'),
    ref('notification', 'notifications'),
    status('channel', ['email', 'push', 'in-app'], 'in-app'),
    status('status', ['queued', 'sent', 'delivered', 'failed'], 'queued'),
    { name: 'providerEvent', type: 'json' },
  ],
}
export const AutomationDefinitions: CollectionConfig = {
  ...scopedBase('automation-definitions', 'name', 'Operations'),
  fields: [
    ...scope(),
    { name: 'name', type: 'text', required: true },
    status('status', ['draft', 'review', 'active', 'paused', 'cancelled', 'archived'], 'draft'),
    { name: 'version', type: 'text', required: true },
    {
      name: 'trigger',
      type: 'json',
      required: true,
      validate: (value, { siblingData }) => {
        const sibling = siblingData as Record<string, unknown> | undefined
        const errors = validateAutomation({
          trigger: String((value as { type?: string })?.type ?? ''),
          actions: Array.isArray(sibling?.actions) ? (sibling.actions as any[]) : [],
        })
        return errors.length ? errors.join(' ') : true
      },
    },
    { name: 'conditions', type: 'json', defaultValue: [] },
    { name: 'actions', type: 'json', required: true },
    {
      name: 'reentryPolicy',
      type: 'select',
      options: ['never', 'after-exit', 'after-days'],
      defaultValue: 'never',
    },
    { name: 'quietHours', type: 'json' },
    { name: 'approvedAt', type: 'date' },
    { name: 'pinned', type: 'json' },
    { name: 'requiresApproval', type: 'checkbox', defaultValue: true },
  ],
}
export const AutomationRuns: CollectionConfig = {
  ...base('automation-runs', 'idempotencyKey', 'Operations'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      if (!req.payload.collections['automation-definitions']) return false
      const defs = await req.payload.find({
        collection: 'automation-definitions',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { definition: { in: defs.docs.map((d) => String(d.id)) } }
    },
  },
  fields: [
    ref('definition', 'automation-definitions', true),
    ref('sourceEvent', 'activity-events'),
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    status('status', ['queued', 'running', 'completed', 'failed', 'paused'], 'queued'),
    { name: 'subject', type: 'json', required: true },
    { name: 'definitionVersion', type: 'text', required: true },
    { name: 'step', type: 'number', defaultValue: 0 },
    { name: 'nextRunAt', type: 'date', index: true },
    { name: 'outcome', type: 'json' },
  ],
}
export const AutomationFailures: CollectionConfig = {
  ...base('automation-failures', 'id', 'Operations'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      if (
        !req.payload.collections['automation-definitions'] ||
        !req.payload.collections['automation-runs']
      ) {
        return false
      }
      const defs = await req.payload.find({
        collection: 'automation-definitions',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      const runs = await req.payload.find({
        collection: 'automation-runs',
        where: { definition: { in: defs.docs.map((d) => String(d.id)) } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { run: { in: runs.docs.map((r) => String(r.id)) } }
    },
  },
  fields: [
    ref('run', 'automation-runs', true),
    { name: 'actionIndex', type: 'number', required: true },
    { name: 'error', type: 'json', required: true },
    { name: 'retryable', type: 'checkbox', defaultValue: true },
    { name: 'resolvedAt', type: 'date' },
  ],
}
export const RecipientSnapshots: CollectionConfig = {
  ...scopedBase('recipient-snapshots', 'hash', 'Audience'),
  fields: [
    ...scope(),
    ref('message', 'email-messages', true),
    ref('segment', 'audience-segments'),
    { name: 'segmentVersion', type: 'text', required: true },
    { name: 'evaluatedAt', type: 'date', required: true },
    { name: 'recipients', type: 'json', required: true, access: { read: staffOnly } },
    { name: 'exclusionCounts', type: 'json', required: true },
    { name: 'hash', type: 'text', required: true, unique: true, index: true },
    { name: 'approvalAudit', type: 'json', required: true },
  ],
}
export const AudienceFrequencyPolicies: CollectionConfig = {
  ...scopedBase('audience-frequency-policies', 'purpose', 'Audience'),
  fields: [
    ...scope(),
    { name: 'purpose', type: 'text', required: true },
    { name: 'channel', type: 'select', options: ['email', 'sms', 'rcs'], defaultValue: 'email' },
    { name: 'maxSends', type: 'number', required: true, defaultValue: 4 },
    { name: 'windowHours', type: 'number', required: true, defaultValue: 168 },
    { name: 'globalFatigue', type: 'checkbox', defaultValue: false },
  ],
  indexes: [{ fields: ['site', 'purpose', 'channel'], unique: true }],
}

export const TelecomMessages: CollectionConfig = {
  ...scopedBase('telecom-messages', 'title', 'Audience'),
  fields: [
    ...scope(),
    { name: 'title', type: 'text', required: true },
    { name: 'body', type: 'textarea', required: true },
    status('channel', ['sms', 'rcs'], 'sms'),
    { name: 'purpose', type: 'text', defaultValue: 'marketing' },
    status('status', ['draft', 'scheduled', 'queued', 'sent', 'cancelled'], 'draft'),
    { name: 'from', type: 'text' },
    { name: 'scheduledFor', type: 'date' },
    { name: 'rcsContent', type: 'json' },
    {
      name: 'fallbackPolicy',
      type: 'select',
      options: ['prohibit', 'allow-with-configured-text', 'manual-review'],
      defaultValue: 'prohibit',
    },
    { name: 'fallbackSmsBody', type: 'textarea' },
    { name: 'audience', type: 'json' },
    { name: 'estimatedCost', type: 'json' },
    { name: 'approvedAt', type: 'date' },
    { name: 'approvedRender', type: 'json' },
  ],
}

export const TelecomDeliveries: CollectionConfig = {
  ...scopedBase('telecom-deliveries', 'idempotencyKey', 'Audience'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  fields: [
    ...scope(),
    ref('message', 'telecom-messages', true),
    ref('subscriber', 'subscribers'),
    { name: 'recipientPhone', type: 'text', required: true, access: { read: staffOnly } },
    { name: 'recipientPhoneHash', type: 'text', required: true, index: true },
    status('channel', ['sms', 'mms', 'rcs'], 'sms'),
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    status(
      'status',
      [
        'queued',
        'sending',
        'accepted',
        'sent',
        'delivered',
        'failed',
        'cancelled',
        'unknown',
        'manual-review',
      ],
      'queued',
    ),
    {
      name: 'deliveryPath',
      type: 'select',
      options: ['sms-direct', 'rcs-direct', 'rcs-fallback-to-sms'],
    },
    { name: 'provider', type: 'text' },
    { name: 'providerMessageId', type: 'text', index: true },
    { name: 'attempts', type: 'number', defaultValue: 0 },
    { name: 'segments', type: 'number' },
    { name: 'acceptedAt', type: 'date' },
    { name: 'scheduledFor', type: 'date' },
    { name: 'quietHoursDelayedUntil', type: 'date' },
    { name: 'messageSnapshot', type: 'json' },
    { name: 'actualCost', type: 'json' },
    { name: 'outcome', type: 'json' },
  ],
}

export const TelecomDeliveryEvents: CollectionConfig = {
  ...base('telecom-delivery-events', 'idempotencyKey', 'Audience'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
      if (!grant.authorized) return false
      if (grant.isGlobalOwner) return true
      const deliveries = await req.payload.find({
        collection: 'telecom-deliveries',
        where: { site: { in: grant.authorizedSiteIds } },
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: true,
      })
      return { delivery: { in: deliveries.docs.map((d) => String(d.id)) } }
    },
  },
  fields: [
    ref('delivery', 'telecom-deliveries', true),
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'provider', type: 'text', required: true },
    { name: 'providerEventId', type: 'text', index: true },
    status(
      'event',
      ['accepted', 'sent', 'delivered', 'undelivered', 'failed', 'stop', 'help'],
      'accepted',
    ),
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'evidence', type: 'json', required: true, defaultValue: {} },
  ],
}

export const AudienceExperiments: CollectionConfig = {
  ...scopedBase('audience-experiments', 'title', 'Audience'),
  fields: [
    ...scope(),
    { name: 'title', type: 'text', required: true },
    { name: 'hypothesis', type: 'textarea', required: true },
    status('channel', ['email', 'sms', 'rcs'], 'email'),
    status('metric', ['open_rate', 'click_rate', 'conversion_rate'], 'open_rate'),
    { name: 'windowHours', type: 'number', defaultValue: 24 },
    status('status', ['draft', 'running', 'completed', 'concluded', 'aborted'], 'draft'),
    { name: 'variants', type: 'json', required: true },
    { name: 'guardrails', type: 'json', required: true },
    { name: 'winnerDecision', type: 'json', defaultValue: {} },
    { name: 'allocationsHash', type: 'text' },
    { name: 'totalAllocated', type: 'number', defaultValue: 0 },
    { name: 'startedAt', type: 'date' },
    { name: 'concludedAt', type: 'date' },
  ],
}
