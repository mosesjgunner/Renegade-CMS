import { createHash } from 'node:crypto'
import { withExecutionLock } from '../operations/execution-lock'
import { triggerAutomations } from './automation-executor'
import { executeIntakeActions } from './form-runtime'
/* eslint-disable @typescript-eslint/no-explicit-any */
/* Durable commands for public forms, subscriber lifecycle, and bulk delivery. */
import {
  audienceDigest,
  assertReviewedLocalizedConsent,
  deliveryIdempotencyKey,
  opaqueDeliveryToken,
  validateEmailBlocks,
  validateFormSchema,
  validateSubmission,
  normalizeFormAnswers,
  normalizeEmailAddress,
  audienceDigest as digest,
  opaqueDeliveryToken as newOpaqueToken,
  signAudienceClaims,
  verifyAudienceClaims,
  type EmailBlock,
  type FormSchemaSnapshot,
} from './contracts'
import { approvedRenderSnapshot, validateEmailDesign } from './email-composer'
import { explainSegment, type AudienceProjection } from './engine'

type Doc = Record<string, any>
type Store = any
const now = () => new Date().toISOString()
const relationId = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && value && 'id' in value) return String((value as Doc).id)
  const str = String(value).trim()
  return str.length > 0 ? str : undefined
}

export async function submitPublicForm(
  payload: Store,
  input: {
    formId: string
    schema: FormSchemaSnapshot & {
      consentRevision?: string
      consentTranslationStatus?: string
      sourceLocale?: string
    }
    values: Record<string, unknown>
    siteId: string
    ipDigest: string
    honeypot?: string
    idempotencyKey: string
  },
): Promise<{ submission?: any; errors?: Record<string, string>; replay?: boolean }> {
  if (input.honeypot) throw new Error('Submission was rejected.')
  assertReviewedLocalizedConsent(input.schema)
  const schemaErrors = validateFormSchema(input.schema)
  if (schemaErrors.length) throw new Error(schemaErrors.join(' '))
  const errors = validateSubmission(input.schema, input.values)
  if (Object.keys(errors).length) return { errors }
  return withExecutionLock(
    payload,
    `form-intake:${input.siteId}:${input.formId}:${input.idempotencyKey}`,
    async () => {
      const seen = await payload.find({
        collection: 'form-submissions',
        where: {
          and: [
            { site: { equals: input.siteId } },
            { form: { equals: input.formId } },
            { idempotencyKey: { equals: input.idempotencyKey } },
          ],
        },
        limit: 1,
        overrideAccess: true,
      })
      if (seen.docs.length) return { submission: seen.docs[0], replay: true }
      const consent = {
        wording: input.schema.consentText,
        revision: input.schema.consentRevision,
        locale: input.schema.locale,
        schemaVersion: input.schema.version,
        reviewed: true,
      }
      const form = (await payload.findByID({
        collection: 'form-definitions',
        id: input.formId,
        depth: 0,
        overrideAccess: true,
      })) as Doc
      if (relationId(form.site) !== input.siteId) throw new Error('Form site mismatch.')
      const schemaId = (input.schema as Doc).id ?? relationId(form.activeSchema)
      const submission = await payload.create({
        collection: 'form-submissions',
        data: {
          site: input.siteId,
          form: input.formId,
          schema: schemaId,
          locale: input.schema.locale,
          values: normalizeFormAnswers(input.schema, input.values),
          consentSnapshot: consent,
          status: 'received',
          privacyClass: 'standard',
          abuse: { ipDigest: input.ipDigest, challenge: 'passed' },
          idempotencyKey: input.idempotencyKey,
          actionState: (Array.isArray(form.actions) ? form.actions : []).map(
            (action: Doc, index: number) => ({
              index,
              action,
              type: String(action.type),
              status: 'pending',
              attempts: 0,
            }),
          ),
          submittedAt: now(),
          retentionMode: 'permanent',
          retentionHold: 'none',
          removeFromDiscovery: true,
        },
        overrideAccess: true,
      })
      return { submission }
    },
  )
}

/** Execute the supported action subset with a durable journal and crash reconciliation. */
export async function runFormActions(
  payload: Store,
  input: { submission: Doc; form: Doc; schema: Doc },
) {
  return executeIntakeActions(payload, input)
}

export async function requestDoubleOptIn(
  payload: Store,
  input: {
    siteId: string
    listId: string
    email: string
    locale: string
    consentWording: string
    source: string
    formSubmissionId?: string
  },
) {
  const email = normalizeEmailAddress(input.email)
  const emailHash = audienceDigest(email)
  const existing = await payload.find({
    collection: 'subscribers',
    where: { site: { equals: input.siteId }, emailHash: { equals: emailHash } },
    limit: 1,
    overrideAccess: true,
  })
  // Concurrent duplicate submissions race the find-then-create pairs
  // below. The unique indexes ((site, emailHash) on subscribers,
  // (subscriber, audienceList) on memberships) let exactly one create
  // win; the loser must converge onto the winner's rows, not surface
  // the index violation as a failed signup.
  let subscriber = existing.docs[0] as Doc | undefined
  if (!subscriber) {
    try {
      subscriber = (await payload.create({
        collection: 'subscribers',
        data: { site: input.siteId, email, emailHash, status: 'pending' },
        overrideAccess: true,
      })) as Doc
    } catch (error) {
      const raced = await payload.find({
        collection: 'subscribers',
        where: { site: { equals: input.siteId }, emailHash: { equals: emailHash } },
        limit: 1,
        overrideAccess: true,
      })
      if (!raced.docs[0]) throw error
      subscriber = raced.docs[0] as Doc
    }
  }
  const memberships = await payload.find({
    collection: 'audience-memberships',
    where: { subscriber: { equals: subscriber.id }, audienceList: { equals: input.listId } },
    limit: 1,
    overrideAccess: true,
  })
  let membership = memberships.docs[0] as Doc | undefined
  if (!membership) {
    try {
      membership = (await payload.create({
        collection: 'audience-memberships',
        data: {
          subscriber: subscriber.id,
          audienceList: input.listId,
          status: 'pending',
          source: input.source,
        },
        overrideAccess: true,
      })) as Doc
    } catch (error) {
      const raced = await payload.find({
        collection: 'audience-memberships',
        where: { subscriber: { equals: subscriber.id }, audienceList: { equals: input.listId } },
        limit: 1,
        overrideAccess: true,
      })
      if (!raced.docs[0]) throw error
      membership = raced.docs[0] as Doc
    }
  }
  // A replay must not mint a second live confirmation or emit another message.
  // The existing opaque token cannot be recovered, so callers get a safe
  // pending response and staff can explicitly reissue after expiry.
  const outstanding = await payload.find({
    collection: 'subscriber-confirmation-tokens',
    where: {
      subscriber: { equals: subscriber.id },
      audienceList: { equals: input.listId },
      usedAt: { exists: false },
      expiresAt: { greater_than: now() },
    },
    limit: 1,
    overrideAccess: true,
  })
  if (outstanding.docs[0]) return { subscriber, token: undefined, replay: true }
  const token = opaqueDeliveryToken()
  const createdToken = (await payload.create({
    collection: 'subscriber-confirmation-tokens',
    data: {
      site: input.siteId,
      subscriber: subscriber.id,
      audienceList: input.listId,
      tokenHash: audienceDigest(token),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      locale: input.locale,
      consentWording: input.consentWording,
    },
    overrideAccess: true,
  })) as Doc
  // Two racers can both pass the outstanding check before either
  // token lands. The later token withdraws itself so exactly one
  // live confirmation (and one confirmation email) survives.
  const liveTokens = await payload.find({
    collection: 'subscriber-confirmation-tokens',
    where: {
      subscriber: { equals: subscriber.id },
      audienceList: { equals: input.listId },
      usedAt: { exists: false },
      expiresAt: { greater_than: now() },
    },
    sort: 'createdAt',
    limit: 2,
    overrideAccess: true,
  })
  if (liveTokens.docs.length > 1 && String(liveTokens.docs[0].id) !== String(createdToken.id)) {
    await payload.delete({
      collection: 'subscriber-confirmation-tokens',
      id: createdToken.id,
      overrideAccess: true,
    })
    return { subscriber, token: undefined, replay: true }
  }
  await payload.create({
    collection: 'consent-events',
    data: {
      site: input.siteId,
      subscriber: subscriber.id,
      formSubmission: input.formSubmissionId,
      audienceList: input.listId,
      event: 'requested',
      basis: 'consent',
      wording: input.consentWording,
      locale: input.locale,
      occurredAt: now(),
      evidence: {
        source: input.source,
        membership: membership.id,
        wordingVersion: 'newsletter-v1',
      },
    },
    overrideAccess: true,
  })
  await queueSubscriptionConfirmation(payload, {
    siteId: input.siteId,
    subscriberId: subscriber.id,
    email,
    token,
  })
  return { subscriber, token, replay: false }
}

export async function confirmDoubleOptIn(payload: Store, token: string) {
  const found = await payload.find({
    collection: 'subscriber-confirmation-tokens',
    where: { tokenHash: { equals: audienceDigest(token) } },
    limit: 1,
    overrideAccess: true,
  })
  const confirmation = found.docs[0] as Doc | undefined
  if (!confirmation || confirmation.usedAt || new Date(confirmation.expiresAt) <= new Date())
    throw new Error('This confirmation link is invalid or has already been used.')
  const subject = await payload.findByID({
    collection: 'subscribers',
    id: relationId(confirmation.subscriber),
    depth: 0,
    overrideAccess: true,
  })
  const prohibited = await payload.find({
    collection: 'suppressions',
    where: {
      and: [
        { site: { equals: relationId(confirmation.site) ?? relationId(subject.site) } },
        { emailHash: { equals: subject.emailHash } },
        { reason: { not_equals: 'unsubscribe' } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  if (prohibited.docs.length) throw new Error('This address cannot be subscribed.')
  const timestamp = now()
  await payload.update({
    collection: 'subscriber-confirmation-tokens',
    id: confirmation.id,
    data: { usedAt: timestamp },
    overrideAccess: true,
  })
  const subDoc = (await payload.update({
    collection: 'subscribers',
    id: relationId(confirmation.subscriber),
    data: { status: 'active', verifiedAt: timestamp, globalUnsubscribedAt: null },
    overrideAccess: true,
  })) as Doc
  if (confirmation.audienceList) {
    const memberships = await payload.find({
      collection: 'audience-memberships',
      where: {
        subscriber: { equals: relationId(confirmation.subscriber) },
        audienceList: { equals: relationId(confirmation.audienceList) },
      },
      limit: 1,
      overrideAccess: true,
    })
    if (memberships.docs[0])
      await payload.update({
        collection: 'audience-memberships',
        id: memberships.docs[0].id,
        data: { status: 'active', confirmedAt: timestamp },
        overrideAccess: true,
      })
  }
  const siteId = relationId(confirmation.site) ?? relationId(subDoc?.site)
  const emailHash = subDoc?.emailHash
  let wasResubscribe = false
  if (emailHash && siteId) {
    const unsubSuppressions = await payload.find({
      collection: 'suppressions',
      where: {
        and: [
          { site: { equals: siteId } },
          { emailHash: { equals: emailHash } },
          { reason: { equals: 'unsubscribe' } },
        ],
      },
      overrideAccess: true,
    })
    if (unsubSuppressions.docs.length > 0) {
      wasResubscribe = true
      for (const sup of unsubSuppressions.docs) {
        await payload.delete({
          collection: 'suppressions',
          id: sup.id,
          overrideAccess: true,
        })
      }
    }
  }
  await payload.create({
    collection: 'consent-events',
    data: {
      site: siteId,
      subscriber: relationId(confirmation.subscriber),
      audienceList: relationId(confirmation.audienceList),
      event: wasResubscribe ? 'resubscribe' : 'double-opt-in-confirmed',
      basis: 'consent',
      wording: confirmation.consentWording,
      locale: confirmation.locale,
      occurredAt: timestamp,
      evidence: { tokenId: confirmation.id },
    },
    overrideAccess: true,
  })
  // RC3-19 (#30): confirmation is the domain event general automations
  // subscribe to. Automation outcomes never change the confirmation
  // result — runs and failures are journaled on their own rows.
  if (siteId) {
    try {
      await triggerAutomations(payload, {
        siteId,
        triggerType: 'confirmed-subscription',
        subscriberId: relationId(confirmation.subscriber) ?? '',
        sourceEventId: `subscriber:${relationId(confirmation.subscriber) ?? ''}`,
      })
    } catch (error) {
      payload.logger?.error?.({
        err: error,
        event: 'audience.automation.trigger_failed',
        siteId,
      })
    }
  }
  return subDoc
}

export async function suppressSubscriber(
  payload: Store,
  input: {
    siteId: string
    email: string
    reason:
      | 'unsubscribe'
      | 'bounce'
      | 'complaint'
      | 'provider'
      | 'invalid'
      | 'block'
      | 'operator'
      | 'legal'
    provider?: string
  },
) {
  const emailHash = audienceDigest(normalizeEmailAddress(input.email))
  const subscribers = await payload.find({
    collection: 'subscribers',
    where: { site: { equals: input.siteId }, emailHash: { equals: emailHash } },
    limit: 1,
    overrideAccess: true,
  })
  const subscriber = subscribers.docs[0]
  if (subscriber)
    await payload.update({
      collection: 'subscribers',
      id: subscriber.id,
      data: {
        status: input.reason === 'unsubscribe' ? 'unsubscribed' : 'suppressed',
        globalUnsubscribedAt: input.reason === 'unsubscribe' ? now() : undefined,
      },
      overrideAccess: true,
    })
  const prior = await payload.find({
    collection: 'suppressions',
    where: {
      site: { equals: input.siteId },
      emailHash: { equals: emailHash },
      reason: { equals: input.reason },
    },
    limit: 1,
    overrideAccess: true,
  })
  const created = !prior.docs.length
  if (created)
    await payload.create({
      collection: 'suppressions',
      data: {
        site: input.siteId,
        emailHash,
        reason: input.reason,
        provider: input.provider,
        occurredAt: now(),
        global: true,
      },
      overrideAccess: true,
    })
  // A provider retry must not create duplicate consent-history evidence.
  if (subscriber && created) {
    const consentEvent =
      input.reason === 'bounce' || input.reason === 'complaint' || input.reason === 'unsubscribe'
        ? input.reason
        : input.reason === 'legal'
          ? 'erased'
          : 'operator-correction'
    await payload.create({
      collection: 'consent-events',
      data: {
        site: input.siteId,
        subscriber: subscriber.id,
        event: consentEvent,
        basis: 'suppression',
        occurredAt: now(),
        evidence: { provider: input.provider, suppressionReason: input.reason },
      },
      overrideAccess: true,
    })
  }
  return { created, subscriber }
}

export async function isSubscriberSuppressed(payload: Store, siteId: string, emailHash: string) {
  const suppression = await payload.find({
    collection: 'suppressions',
    where: { site: { equals: siteId }, emailHash: { equals: emailHash } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return suppression.docs.length > 0
}

export async function subscriberSuppressionReason(
  payload: Store,
  siteId: string,
  emailHash: string,
) {
  const suppression = await payload.find({
    collection: 'suppressions',
    where: { site: { equals: siteId }, emailHash: { equals: emailHash } },
    sort: '-occurredAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const record = suppression.docs[0] as Doc | undefined
  return record
    ? { reason: record.reason, source: record.source ?? record.provider ?? 'recorded' }
    : null
}

export async function canDeliverToSubscriber(
  payload: Store,
  input: { siteId: string; subscriberId?: string; recipientEmail: string },
) {
  // Transactional deliveries can omit a Subscriber. Bulk newsletter snapshots cannot.
  if (!input.subscriberId)
    return !(await isSubscriberSuppressed(
      payload,
      input.siteId,
      audienceDigest(normalizeEmailAddress(input.recipientEmail)),
    ))
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: input.subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (
    subscriber.status !== 'active' ||
    relationId(subscriber.site) !== input.siteId ||
    String(subscriber.email).trim().toLowerCase() !== input.recipientEmail.trim().toLowerCase()
  )
    return false
  return !(await isSubscriberSuppressed(payload, input.siteId, subscriber.emailHash))
}
export async function reviewAndScheduleNewsletter(
  payload: Store,
  input: { messageId: string; scheduledFor: string; cancelCutoffAt: string; blocks: EmailBlock[] },
) {
  const errors = validateEmailBlocks(input.blocks)
  if (errors.length) throw new Error(errors.join(' '))
  const message = (await payload.findByID({
    collection: 'email-messages',
    id: input.messageId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (message.status !== 'review') throw new Error('Only reviewed newsletters can be scheduled.')
  const designErrors = message.messageDesign
    ? validateEmailDesign(message.messageDesign, String(message.kind))
    : []
  if (designErrors.length) throw new Error(designErrors.join(' '))
  const approvedRender = message.messageDesign
    ? approvedRenderSnapshot(message.messageDesign, {
        origin: process.env.APP_URL ?? 'http://localhost:3000',
        subject: String(message.subject),
      })
    : undefined
  return payload.update({
    collection: 'email-messages',
    id: input.messageId,
    data: {
      status: 'scheduled',
      scheduledFor: input.scheduledFor,
      cancelCutoffAt: input.cancelCutoffAt,
      reviewedAt: now(),
      approvedRender,
    },
    overrideAccess: true,
  })
}

export async function evaluateSegmentRecipients(
  payload: Store,
  input: { siteId: string; segmentId: string },
) {
  const segment = (await payload.findByID({
    collection: 'audience-segments',
    id: input.segmentId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!segment) throw new Error('Audience segment not found.')
  if (relationId(segment.site) !== input.siteId) {
    throw new Error('Segment site mismatch: access denied to segment outside owning site.')
  }

  const subscribersRes = await payload.find({
    collection: 'subscribers',
    where: { site: { equals: input.siteId } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })

  // RC2-DEBT-13: suppression was checked with one query per subscriber
  // inside the evaluation loop below — at 25k subscribers that N+1 cost
  // ~20 s of a measured 22.5 s evaluation. The site's suppression hashes
  // load once here, like every other fact in this function.
  const suppressionsRes = await payload.find({
    collection: 'suppressions',
    where: { site: { equals: input.siteId } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const suppressedHashes = new Set(
    (suppressionsRes.docs as Doc[]).map((row) => String(row.emailHash)),
  )

  const totalSubscribers = subscribersRes.docs.length
  let matchedSubscribers = 0
  let unconsentedOrPending = 0
  let suppressed = 0
  let duplicates = 0
  const eligibleRecipients: Array<{ subscriberId: string; email: string }> = []
  const seenEmails = new Set<string>()

  // Fetch active memberships
  const membershipsRes = await payload.find({
    collection: 'audience-memberships',
    where: {
      and: [
        { status: { equals: 'active' } },
        { subscriber: { in: subscribersRes.docs.map((sub: Doc) => String(sub.id)) } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const membershipsBySubscriber = new Map<string, string[]>()
  for (const m of membershipsRes.docs as Doc[]) {
    const subId = relationId(m.subscriber)
    const listId = relationId(m.audienceList)
    if (subId && listId) {
      const existing = membershipsBySubscriber.get(subId) ?? []
      existing.push(listId)
      membershipsBySubscriber.set(subId, existing)
    }
  }

  // Resolve persisted relationships in one query, including both tenant boundaries.
  // A populated relationship or a contact/tag ID supplied on another site cannot
  // authorize that site's labels as facts about this audience.
  const contactIds = [
    ...new Set(
      (subscribersRes.docs as Doc[])
        .map((sub) => relationId(sub.contact))
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const tagsByContact = new Map<string, Set<string>>()
  if (contactIds.length) {
    const taggings = await payload.find({
      collection: 'contact-taggings',
      where: {
        and: [
          { contact: { in: contactIds } },
          { 'contact.site': { equals: input.siteId } },
          { 'tag.site': { equals: input.siteId } },
        ],
      },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const tagging of taggings.docs as Doc[]) {
      const contactId = relationId(tagging.contact),
        tagId = relationId(tagging.tag)
      if (!contactId || !tagId) continue
      const tags = tagsByContact.get(contactId) ?? new Set<string>()
      tags.add(tagId)
      tagsByContact.set(contactId, tags)
    }
  }

  // Reconcile the remaining selector projections from canonical persisted
  // facts (09D closure). Until now these dimensions were hardcoded empty, so
  // a segment using them could never match anyone; missing wiring must not
  // masquerade as zero facts. Each loader bulk-loads with the same tenant
  // discipline as tags: a fact recorded against another site never
  // contributes to this site's audience. Cross-module loaders are skipped
  // when the owning module is not installed on this profile.
  const subscriberIds = (subscribersRes.docs as Doc[]).map((sub) => String(sub.id))
  const memberIds = [
    ...new Set(
      (subscribersRes.docs as Doc[])
        .map((sub) => relationId(sub.member))
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const addFact = (map: Map<string, Set<string>>, key: string, fact: string) => {
    const facts = map.get(key) ?? new Set<string>()
    facts.add(fact)
    map.set(key, facts)
  }

  // form + locale: the subscriber's own site-scoped consent ledger. A form
  // fact comes from the consent event's linked form submission, and only
  // when that submission itself belongs to this site. Locale is the most
  // recent consent-event locale recorded for the subscriber.
  const formIdsBySubscriber = new Map<string, Set<string>>()
  const localeBySubscriber = new Map<string, string>()
  if (subscriberIds.length) {
    const consentEvents = await payload.find({
      collection: 'consent-events',
      where: {
        and: [{ subscriber: { in: subscriberIds } }, { site: { equals: input.siteId } }],
      },
      sort: '-occurredAt',
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const submissionIds = new Set<string>()
    const formLinks: Array<{ subscriberId: string; submissionId: string }> = []
    for (const event of consentEvents.docs as Doc[]) {
      const subId = relationId(event.subscriber)
      if (!subId) continue
      if (event.locale && !localeBySubscriber.has(subId))
        localeBySubscriber.set(subId, String(event.locale))
      const submissionId = relationId(event.formSubmission)
      if (submissionId) {
        submissionIds.add(submissionId)
        formLinks.push({ subscriberId: subId, submissionId })
      }
    }
    if (submissionIds.size) {
      const submissions = await payload.find({
        collection: 'form-submissions',
        where: {
          and: [{ id: { in: [...submissionIds] } }, { site: { equals: input.siteId } }],
        },
        limit: 0,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      const formBySubmission = new Map<string, string>()
      for (const submission of submissions.docs as Doc[]) {
        const formId = relationId(submission.form)
        if (formId) formBySubmission.set(String(submission.id), formId)
      }
      for (const link of formLinks) {
        const formId = formBySubmission.get(link.submissionId)
        if (formId) addFact(formIdsBySubscriber, link.subscriberId, formId)
      }
    }
  }

  // sourceCampaign: the acquisition source recorded on the subscriber's
  // memberships (public subscribe, form intake, CSV import campaign, ...).
  // Memberships belong to the subscriber, who belongs to exactly one site,
  // so the subscriber set itself is the tenant boundary.
  const sourcesBySubscriber = new Map<string, Set<string>>()
  if (subscriberIds.length) {
    const sourceRows = await payload.find({
      collection: 'audience-memberships',
      where: { subscriber: { in: subscriberIds } },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const m of sourceRows.docs as Doc[]) {
      const subId = relationId(m.subscriber)
      if (subId && m.source) addFact(sourcesBySubscriber, subId, String(m.source))
    }
  }

  // engagement: the latest observed CRM interaction for the subscriber's
  // contact on this site. Observed events only — opens/clicks are never
  // inferred (RC1 scope: source-linked engagement from observed events).
  const engagementByContact = new Map<string, string>()
  if (contactIds.length && payload.collections?.['interaction-records']) {
    const interactions = await payload.find({
      collection: 'interaction-records',
      where: {
        and: [{ contact: { in: contactIds } }, { site: { equals: input.siteId } }],
      },
      sort: '-occurredAt',
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const record of interactions.docs as Doc[]) {
      const contactId = relationId(record.contact)
      if (contactId && record.occurredAt && !engagementByContact.has(contactId))
        engagementByContact.set(contactId, String(record.occurredAt))
    }
  }

  // role: the member's site-scoped community roles on this site only; a
  // role granted on another site is not a fact about this audience.
  const rolesByMember = new Map<string, Set<string>>()
  if (memberIds.length && payload.collections?.['member-site-roles']) {
    const roleRows = await payload.find({
      collection: 'member-site-roles',
      where: {
        and: [{ member: { in: memberIds } }, { site: { equals: input.siteId } }],
      },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const row of roleRows.docs as Doc[]) {
      const memberId = relationId(row.member)
      if (memberId && row.role) addFact(rolesByMember, memberId, String(row.role))
    }
  }

  // commerceFact: supporters are the site's commerce identity hub, linked
  // to an audience member or matched by email hash. Facts: 'supporter'
  // (a supporter record on this site), 'donor' (a succeeded donation),
  // 'paid-subscription' (a subscription in an active-like state).
  const commerceBySubscriber = new Map<string, Set<string>>()
  if (payload.collections?.['supporters']) {
    const subscriberByMember = new Map<string, string[]>()
    const subscriberByEmailHash = new Map<string, string[]>()
    for (const sub of subscribersRes.docs as Doc[]) {
      const memberId = relationId(sub.member)
      if (memberId) {
        const list = subscriberByMember.get(memberId) ?? []
        list.push(String(sub.id))
        subscriberByMember.set(memberId, list)
      }
      if (sub.emailHash) {
        const list = subscriberByEmailHash.get(String(sub.emailHash)) ?? []
        list.push(String(sub.id))
        subscriberByEmailHash.set(String(sub.emailHash), list)
      }
    }
    const supporterClauses: Doc[] = []
    if (memberIds.length) supporterClauses.push({ member: { in: memberIds } })
    const emailHashes = [...subscriberByEmailHash.keys()]
    if (emailHashes.length) supporterClauses.push({ emailHash: { in: emailHashes } })
    if (supporterClauses.length) {
      const supporters = await payload.find({
        collection: 'supporters',
        where: { and: [{ site: { equals: input.siteId } }, { or: supporterClauses }] },
        limit: 0,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      const subscribersBySupporter = new Map<string, string[]>()
      for (const supporter of supporters.docs as Doc[]) {
        const matched = new Set<string>()
        const memberId = relationId(supporter.member)
        if (memberId) for (const subId of subscriberByMember.get(memberId) ?? []) matched.add(subId)
        if (supporter.emailHash)
          for (const subId of subscriberByEmailHash.get(String(supporter.emailHash)) ?? [])
            matched.add(subId)
        if (!matched.size) continue
        subscribersBySupporter.set(String(supporter.id), [...matched])
        for (const subId of matched) addFact(commerceBySubscriber, subId, 'supporter')
      }
      const supporterIds = [...subscribersBySupporter.keys()]
      if (supporterIds.length && payload.collections?.['donations']) {
        const donations = await payload.find({
          collection: 'donations',
          where: {
            and: [
              { supporter: { in: supporterIds } },
              { site: { equals: input.siteId } },
              { lifecycle: { equals: 'succeeded' } },
            ],
          },
          limit: 0,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        })
        for (const donation of donations.docs as Doc[]) {
          const supporterId = relationId(donation.supporter)
          if (!supporterId) continue
          for (const subId of subscribersBySupporter.get(supporterId) ?? [])
            addFact(commerceBySubscriber, subId, 'donor')
        }
      }
      if (supporterIds.length && payload.collections?.['subscriptions']) {
        const subscriptions = await payload.find({
          collection: 'subscriptions',
          where: {
            and: [
              { supporter: { in: supporterIds } },
              { site: { equals: input.siteId } },
              { state: { in: ['active', 'trialing', 'grace'] } },
            ],
          },
          limit: 0,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        })
        for (const subscription of subscriptions.docs as Doc[]) {
          const supporterId = relationId(subscription.supporter)
          if (!supporterId) continue
          for (const subId of subscribersBySupporter.get(supporterId) ?? [])
            addFact(commerceBySubscriber, subId, 'paid-subscription')
        }
      }
    }
  }

  // communityFact: 'profile' (the member has a community profile) and
  // 'space' (the member holds a space on this site).
  const communityBySubscriber = new Map<string, Set<string>>()
  if (memberIds.length && payload.collections?.['profiles']) {
    const profiles = await payload.find({
      collection: 'profiles',
      where: { member: { in: memberIds } },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const subscriberByMember = new Map<string, string[]>()
    for (const sub of subscribersRes.docs as Doc[]) {
      const memberId = relationId(sub.member)
      if (!memberId) continue
      const list = subscriberByMember.get(memberId) ?? []
      list.push(String(sub.id))
      subscriberByMember.set(memberId, list)
    }
    for (const profile of profiles.docs as Doc[]) {
      const memberId = relationId(profile.member)
      if (!memberId) continue
      for (const subId of subscriberByMember.get(memberId) ?? [])
        addFact(communityBySubscriber, subId, 'profile')
    }
    if (payload.collections?.['spaces']) {
      // RC2-DEBT-01: spaces no longer carry a member field — a space is
      // a profile's per-site presence, so the fact resolves through
      // the space's profile to the profile's member.
      const spaces = await payload.find({
        collection: 'spaces',
        where: { site: { equals: input.siteId } },
        limit: 0,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      const spaceProfileIds = [
        ...new Set(
          (spaces.docs as Doc[])
            .map((space) => relationId(space.profile))
            .filter((id): id is string => Boolean(id)),
        ),
      ]
      if (spaceProfileIds.length) {
        const spaceProfiles = await payload.find({
          collection: 'profiles',
          where: { id: { in: spaceProfileIds } },
          limit: 0,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        })
        for (const profile of spaceProfiles.docs as Doc[]) {
          const memberId = relationId(profile.member)
          if (!memberId || !memberIds.includes(memberId)) continue
          for (const subId of subscriberByMember.get(memberId) ?? [])
            addFact(communityBySubscriber, subId, 'space')
        }
      }
    }
  }

  for (const sub of subscribersRes.docs as Doc[]) {
    let email = ''
    try {
      email = normalizeEmailAddress(String(sub.email ?? ''))
    } catch {
      continue
    }

    const subId = String(sub.id)
    const isSuppressed = suppressedHashes.has(String(sub.emailHash))
    const isActive = sub.status === 'active' && !sub.globalUnsubscribedAt && !sub.erasedAt
    const lists = membershipsBySubscriber.get(subId) ?? []

    const contactId = relationId(sub.contact) ?? ''
    const memberId = relationId(sub.member) ?? ''
    const projection: AudienceProjection = {
      subscriberId: subId,
      siteId: input.siteId,
      email,
      channelEligible: isActive && !isSuppressed,
      consentPurposes: isActive ? ['newsletter'] : [],
      lists,
      tags: [...(tagsByContact.get(contactId) ?? [])],
      formIds: [...(formIdsBySubscriber.get(subId) ?? [])],
      sourceCampaigns: [...(sourcesBySubscriber.get(subId) ?? [])],
      locale: localeBySubscriber.get(subId),
      roles: [...(rolesByMember.get(memberId) ?? [])],
      commerceFacts: [...(commerceBySubscriber.get(subId) ?? [])],
      communityFacts: [...(communityBySubscriber.get(subId) ?? [])],
      engagementAt: engagementByContact.get(contactId),
    }

    const explanation = explainSegment(segment.definition, projection)
    if (explanation.selected) {
      matchedSubscribers++
      // RC3-02 (DEBT-15): the matched buckets are mutually exclusive and
      // exhaustive — every matched subscriber lands in exactly one — with
      // a fixed precedence: suppression, then consent state, then
      // duplication, then eligible. Suppression is a hard exclusion
      // recorded against the address itself, so a suppressed subscriber
      // counts as suppressed even when the subscription is also inactive
      // (pending, unsubscribed, erased); the old order filed those under
      // unconsentedOrPending and hid the suppression from the operator.
      // The send policy is unchanged: a recipient is deliverable exactly
      // when active, not suppressed, and first-seen for their email —
      // the reorder only decides which exclusion bucket reports them.
      if (isSuppressed) {
        suppressed++
      } else if (!isActive) {
        unconsentedOrPending++
      } else if (seenEmails.has(email)) {
        duplicates++
      } else {
        seenEmails.add(email)
        eligibleRecipients.push({ subscriberId: subId, email })
      }
    }
  }

  const eligibleConsented = eligibleRecipients.length
  return {
    segment,
    counts: {
      totalSubscribers,
      matchedSubscribers,
      eligibleConsented,
      unconsentedOrPending,
      suppressed,
      duplicates,
      isEmpty: eligibleConsented === 0,
    },
    eligibleRecipients,
  }
}

export async function createRecipientSnapshot(
  payload: Store,
  input: { siteId: string; messageId: string; segmentId: string; actorUserId: string },
  reviewedEvaluation?: Awaited<ReturnType<typeof evaluateSegmentRecipients>>,
) {
  const evaluation =
    reviewedEvaluation ??
    (await evaluateSegmentRecipients(payload, {
      siteId: input.siteId,
      segmentId: input.segmentId,
    }))

  const hashInput = {
    siteId: input.siteId,
    messageId: input.messageId,
    segmentId: input.segmentId,
    segmentVersion: String(evaluation.segment.version),
    recipients: evaluation.eligibleRecipients.map((r) => r.subscriberId).sort(),
  }
  const hash = createHash('sha256').update(JSON.stringify(hashInput)).digest('hex')

  return payload.create({
    collection: 'recipient-snapshots',
    data: {
      site: input.siteId,
      message: input.messageId,
      segment: input.segmentId,
      segmentVersion: String(evaluation.segment.version),
      evaluatedAt: new Date().toISOString(),
      recipients: evaluation.eligibleRecipients,
      exclusionCounts: {
        unconsentedOrPending: evaluation.counts.unconsentedOrPending,
        suppressed: evaluation.counts.suppressed,
        duplicates: evaluation.counts.duplicates,
        notEligible: evaluation.counts.unconsentedOrPending + evaluation.counts.suppressed,
      },
      hash,
      approvalAudit: {
        scheduledBy: input.actorUserId,
        evaluatedAt: new Date().toISOString(),
        totalEligible: evaluation.eligibleRecipients.length,
      },
    },
    overrideAccess: true,
  })
}

export async function queueNewsletterDeliveries(payload: Store, messageId: string) {
  const message = (await payload.findByID({
    collection: 'email-messages',
    id: messageId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (
    !['scheduled', 'queued'].includes(message.status) ||
    new Date(message.scheduledFor) > new Date()
  )
    return 0

  let queued = 0
  const siteId = relationId(message.site) ?? ''

  // If message has an immutable recipient snapshot, queue deliveries for all snapshot recipients
  if (message.recipientSnapshot) {
    const snapshotId = relationId(message.recipientSnapshot) ?? String(message.recipientSnapshot)
    const snapshot = (await payload.findByID({
      collection: 'recipient-snapshots',
      id: snapshotId,
      depth: 0,
      overrideAccess: true,
    })) as Doc
    const snapshotRecipients = Array.isArray(snapshot?.recipients) ? snapshot.recipients : []
    const seenEmails = new Set<string>()

    for (const item of snapshotRecipients) {
      const subscriberId = item.subscriberId
      const subscriber = subscriberId
        ? ((await payload.findByID({
            collection: 'subscribers',
            id: subscriberId,
            depth: 0,
            overrideAccess: true,
          })) as Doc)
        : null
      if (!subscriber?.email || subscriber.status !== 'active') continue
      if (relationId(subscriber.site) !== siteId) continue
      let normalizedEmail = ''
      try {
        normalizedEmail = normalizeEmailAddress(subscriber.email)
      } catch {
        continue
      }
      if (seenEmails.has(normalizedEmail)) continue
      seenEmails.add(normalizedEmail)
      if (await isSubscriberSuppressed(payload, siteId, subscriber.emailHash)) continue

      const key = deliveryIdempotencyKey(messageId, subscriber.id)
      const exists = await payload.find({
        collection: 'email-deliveries',
        where: { idempotencyKey: { equals: key } },
        limit: 1,
        overrideAccess: true,
      })
      const delivery =
        exists.docs[0] ||
        (await payload.create({
          collection: 'email-deliveries',
          data: {
            message: messageId,
            subscriber: subscriber.id,
            recipientEmail: subscriber.email,
            idempotencyKey: key,
            status: 'queued',
            messageSnapshot: {
              subject: message.subject,
              blocks: message.blocks,
              kind: message.kind,
              reviewedAt: message.reviewedAt,
              messageDesign: message.messageDesign,
              purpose: message.purpose,
              senderIdentity: message.senderIdentity,
            },
          },
          overrideAccess: true,
        }))
      if (!exists.docs.length) {
        await payload.jobs.queue({
          task: 'audience-email-delivery',
          input: { deliveryId: delivery.id },
          queue: 'operations',
        })
        queued++
      }
    }
  }

  // Also support audience lists if configured
  const lists = Array.isArray(message.audience?.lists) ? message.audience.lists : []
  for (const listId of lists) {
    // This pages in bounded batches. The unique delivery key is the database-backed
    // snapshot and deduplicates a subscriber that belongs to several selected lists.
    for (let page = 1; ; page++) {
      const memberships = await payload.find({
        collection: 'audience-memberships',
        where: { audienceList: { equals: listId }, status: { equals: 'active' } },
        limit: 100,
        page,
        depth: 1,
        overrideAccess: true,
      })
      for (const membership of memberships.docs as Doc[]) {
        const subscriber = membership.subscriber as Doc
        if (!subscriber?.email || subscriber.status !== 'active') continue
        if (relationId(subscriber.site) !== siteId) continue
        if (await isSubscriberSuppressed(payload, siteId, subscriber.emailHash)) continue
        const key = deliveryIdempotencyKey(messageId, subscriber.id)
        const exists = await payload.find({
          collection: 'email-deliveries',
          where: { idempotencyKey: { equals: key } },
          limit: 1,
          overrideAccess: true,
        })
        const delivery =
          exists.docs[0] ||
          (await payload.create({
            collection: 'email-deliveries',
            data: {
              message: messageId,
              subscriber: subscriber.id,
              recipientEmail: subscriber.email,
              idempotencyKey: key,
              status: 'queued',
              messageSnapshot: {
                subject: message.subject,
                blocks: message.blocks,
                kind: message.kind,
                reviewedAt: message.reviewedAt,
                messageDesign: message.messageDesign,
                purpose: message.purpose,
                senderIdentity: message.senderIdentity,
              },
            },
            overrideAccess: true,
          }))
        if (!exists.docs.length) {
          await payload.jobs.queue({
            task: 'audience-email-delivery',
            input: { deliveryId: delivery.id },
            queue: 'operations',
          })
          queued++
        }
      }
      if (!memberships.hasNextPage) break
    }
  }
  await payload.update({
    collection: 'email-messages',
    id: messageId,
    data: { status: 'queued' },
    overrideAccess: true,
  })
  return queued
}

export async function processProviderSuppressionEvent(
  payload: Store,
  input: {
    siteId: string
    email: string
    event: 'delivered' | 'deferred' | 'bounce' | 'complaint' | 'unsubscribe' | 'suppression'
    provider?: string
    providerMessageId: string
    providerEventId?: string
    occurredAt?: string
    evidence?: Record<string, unknown>
  },
) {
  // A signed event is additionally bound to a known delivery/message/site. It cannot
  // use the caller-supplied site or address to affect an unrelated subscriber.
  const found = await payload.find({
    collection: 'email-deliveries',
    where: { providerMessageId: { equals: input.providerMessageId } },
    limit: 1,
    depth: 1,
    overrideAccess: true,
  })
  const delivery = found.docs[0] as Doc | undefined
  const message = delivery?.message as Doc | undefined
  if (
    !delivery ||
    !message ||
    relationId(message.site) !== input.siteId ||
    (input.provider && delivery.provider !== input.provider) ||
    String(delivery.recipientEmail).trim().toLowerCase() !== input.email.trim().toLowerCase()
  )
    throw new Error('Provider event does not match a delivery in this site.')
  const status =
    input.event === 'delivered'
      ? 'delivered'
      : input.event === 'deferred'
        ? 'deferred'
        : input.event === 'unsubscribe'
          ? 'cancelled'
          : input.event === 'bounce'
            ? 'bounced'
            : 'complained'
  const eventKey = `provider:${input.provider ?? 'unknown'}:${input.providerEventId ?? `${input.event}:${input.providerMessageId}`}`
  const seen = await payload.find({
    collection: 'email-delivery-events',
    where: { idempotencyKey: { equals: eventKey } },
    limit: 1,
    overrideAccess: true,
  })
  if (seen.docs[0]) return delivery
  // Ordering guard: provider callbacks can arrive out of order. Effects are
  // applied in provider occurredAt order — an event strictly older than the
  // newest already-applied event is recorded for history but must not regress
  // the delivery status or re-apply a business effect (suppression). A
  // 'deferred' callback likewise never regresses a terminal delivery status.
  // Events without a provider timestamp keep arrival-order behavior.
  const occurredAtMs = input.occurredAt ? Date.parse(input.occurredAt) : NaN
  let stale = false
  if (Number.isFinite(occurredAtMs)) {
    const prior = await payload.find({
      collection: 'email-delivery-events',
      where: { delivery: { equals: delivery.id } },
      sort: '-occurredAt',
      limit: 1,
      overrideAccess: true,
    })
    const latest = prior.docs[0] as Doc | undefined
    if (latest?.occurredAt && occurredAtMs < Date.parse(String(latest.occurredAt))) stale = true
  }
  const terminalStatuses = ['delivered', 'bounced', 'complained', 'cancelled']
  const regressesTerminal =
    terminalStatuses.includes(String(delivery.status)) && status === 'deferred'
  await payload.create({
    collection: 'email-delivery-events',
    data: {
      delivery: delivery.id,
      idempotencyKey: eventKey,
      provider: input.provider ?? 'unknown',
      providerEventId: input.providerEventId,
      event: input.event,
      occurredAt: input.occurredAt ?? now(),
      evidence: input.evidence ?? {},
    },
    overrideAccess: true,
  })
  if (!stale && !regressesTerminal && delivery.status !== status)
    await payload.update({
      collection: 'email-deliveries',
      id: delivery.id,
      data: { status, outcome: { ...(delivery.outcome ?? {}), providerEvent: input.event } },
      overrideAccess: true,
    })
  if (!stale && ['bounce', 'complaint', 'unsubscribe', 'suppression'].includes(input.event))
    return suppressSubscriber(payload, {
      ...input,
      reason:
        input.event === 'suppression'
          ? 'provider'
          : (input.event as 'bounce' | 'complaint' | 'unsubscribe'),
    })
  return delivery
}

/** Public signup only creates marketing consent from the explicit subscription action. */
export async function requestNewsletterSubscription(
  payload: Store,
  input: {
    siteId: string
    listId: string
    email: string
    locale: string
    consentWording: string
    source: string
    formSubmissionId?: string
  },
) {
  const email = normalizeEmailAddress(input.email)
  const list = (await payload.findByID({
    collection: 'audience-lists',
    id: input.listId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  const listSiteId =
    typeof list?.site === 'object' && list.site && 'id' in list.site
      ? String(list.site.id)
      : String(list?.site ?? '')
  if (!list || list.status !== 'active' || (input.siteId && listSiteId !== input.siteId))
    throw new Error('Newsletter unavailable.')
  const suppressionRecord = await subscriberSuppressionReason(
    payload,
    input.siteId,
    audienceDigest(email),
  )
  if (suppressionRecord && suppressionRecord.reason !== 'unsubscribe')
    throw new Error('This address cannot be subscribed.')
  if (list.doubleOptIn !== false)
    return { ...(await requestDoubleOptIn(payload, input)), status: 'pending' as const }
  const result = await requestDoubleOptIn(payload, input)
  const timestamp = now()
  await payload.update({
    collection: 'subscribers',
    id: result.subscriber.id,
    data: { status: 'active', verifiedAt: timestamp, globalUnsubscribedAt: null },
    overrideAccess: true,
  })
  const memberships = await payload.find({
    collection: 'audience-memberships',
    where: { subscriber: { equals: result.subscriber.id }, audienceList: { equals: input.listId } },
    limit: 1,
    overrideAccess: true,
  })
  if (memberships.docs[0])
    await payload.update({
      collection: 'audience-memberships',
      id: memberships.docs[0].id,
      data: { status: 'active', confirmedAt: timestamp },
      overrideAccess: true,
    })
  if (suppressionRecord?.reason === 'unsubscribe') {
    const unsubSuppressions = await payload.find({
      collection: 'suppressions',
      where: {
        and: [
          { site: { equals: input.siteId } },
          { emailHash: { equals: audienceDigest(email) } },
          { reason: { equals: 'unsubscribe' } },
        ],
      },
      overrideAccess: true,
    })
    for (const sup of unsubSuppressions.docs) {
      await payload.delete({
        collection: 'suppressions',
        id: sup.id,
        overrideAccess: true,
      })
    }
  }
  await payload.create({
    collection: 'consent-events',
    data: {
      site: input.siteId,
      subscriber: result.subscriber.id,
      audienceList: input.listId,
      event:
        suppressionRecord?.reason === 'unsubscribe' ? 'resubscribe' : 'double-opt-in-confirmed',
      basis: 'consent',
      wording: input.consentWording,
      locale: input.locale,
      occurredAt: timestamp,
      evidence: { source: input.source, doubleOptIn: false },
    },
    overrideAccess: true,
  })
  return { subscriber: result.subscriber, status: 'active' as const }
}

export async function updateAudiencePreferences(
  payload: Store,
  input: {
    siteId: string
    email: string
    audienceList?: string
    preferences: Record<string, boolean | string | number>
  },
) {
  const emailHash = audienceDigest(normalizeEmailAddress(input.email))
  const subscribers = await payload.find({
    collection: 'subscribers',
    where: { site: { equals: input.siteId }, emailHash: { equals: emailHash } },
    limit: 1,
    overrideAccess: true,
  })
  const subscriber = subscribers.docs[0] as Doc | undefined
  if (!subscriber) throw new Error('Subscriber was not found.')
  const prior = await payload.find({
    collection: 'preferences',
    where: {
      subscriber: { equals: subscriber.id },
      ...(input.audienceList ? { audienceList: { equals: input.audienceList } } : {}),
    },
    limit: 1,
    overrideAccess: true,
  })
  if (prior.docs[0])
    return payload.update({
      collection: 'preferences',
      id: prior.docs[0].id,
      data: { preferences: input.preferences },
      overrideAccess: true,
    })
  return payload.create({
    collection: 'preferences',
    data: {
      subscriber: subscriber.id,
      audienceList: input.audienceList,
      preferences: input.preferences,
    },
    overrideAccess: true,
  })
}

/** Generates a reviewable digest from canonical published content; it does not track readers. */
export async function composeDigestFromContent(
  payload: Store,
  definitionId: string,
  since: string,
) {
  const definition = (await payload.findByID({
    collection: 'digest-definitions',
    id: definitionId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  const content = await payload.find({
    collection: 'content',
    where: {
      and: [
        { site: { equals: definition.site } },
        { status: { in: ['published', 'updated'] } },
        { publishedAt: { greater_than_equal: since } },
      ],
    },
    sort: '-publishedAt',
    limit: 25,
    depth: 0,
    overrideAccess: true,
  })
  const cards = (content.docs as Doc[]).map((item) => ({
    title: String(item.title),
    text: String(item.summary ?? item.excerpt ?? ''),
    href: new URL(String(item.canonicalPath), process.env.APP_URL).toString(),
  }))
  const message = await payload.create({
    collection: 'email-messages',
    data: {
      site: definition.site,
      subject: `${definition.name}: latest publishing`,
      kind: 'digest',
      status: definition.reviewRequired ? 'review' : 'scheduled',
      scheduledFor: definition.reviewRequired ? undefined : now(),
      blocks: [
        { type: 'heading', text: String(definition.name) },
        { type: 'content-cards', cards },
      ],
      audience: definition.filters?.audience ?? { lists: [] },
      idempotencyKey: `digest:${definition.id}:${since}`,
    },
    overrideAccess: true,
  })
  return payload.create({
    collection: 'digest-runs',
    data: {
      definition: definition.id,
      sourceEventIds: (content.docs as Doc[]).map((item) => item.id),
      frozenAt: now(),
      status: definition.reviewRequired ? 'draft' : 'queued',
      outcome: { messageId: message.id },
    },
    overrideAccess: true,
  })
}

export async function queueTestSend(
  payload: Store,
  input: { messageId: string; recipientEmail: string },
) {
  const message = (await payload.findByID({
    collection: 'email-messages',
    id: input.messageId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!message || !['draft', 'review', 'scheduled'].includes(message.status))
    throw new Error('Message cannot be test sent.')
  const email = input.recipientEmail.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.')
  if (message.messageDesign) {
    const errors = validateEmailDesign(message.messageDesign, String(message.kind))
    if (errors.length) throw new Error(errors.join(' '))
  }
  const key = `email:test:${message.id}:${audienceDigest(email)}`
  const prior = await payload.find({
    collection: 'email-deliveries',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  const delivery =
    prior.docs[0] ||
    (await payload.create({
      collection: 'email-deliveries',
      data: {
        message: message.id,
        recipientEmail: email,
        idempotencyKey: key,
        status: 'queued',
        messageSnapshot: {
          subject: message.subject,
          blocks: message.blocks,
          messageDesign: message.messageDesign,
          kind: message.kind,
        },
        outcome: { test: true },
      },
      overrideAccess: true,
    }))
  if (!prior.docs[0])
    await payload.jobs.queue({
      task: 'audience-email-delivery',
      input: { deliveryId: delivery.id },
      queue: 'operations',
    })
  return delivery
}
export async function queueSubscriptionConfirmation(
  payload: Store,
  input: { siteId: string; subscriberId: string; email: string; token: string },
) {
  // Development's local sink still needs a usable confirmation link.
  const url = new URL('/subscribe/confirm', process.env.APP_URL ?? 'http://localhost:3000')
  url.searchParams.set('token', input.token)
  const key = `subscription-confirmation:${audienceDigest(input.token)}`
  const existing = await payload.find({
    collection: 'email-messages',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  const message =
    existing.docs[0] ||
    (await payload.create({
      collection: 'email-messages',
      data: {
        site: input.siteId,
        subject: 'Confirm your subscription',
        kind: 'transactional',
        status: 'queued',
        blocks: [
          { type: 'heading', text: 'Confirm your subscription' },
          { type: 'button', label: 'Confirm subscription', href: url.toString() },
        ],
        idempotencyKey: key,
      },
      overrideAccess: true,
    }))
  const existingDelivery = await payload.find({
    collection: 'email-deliveries',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  const delivery =
    existingDelivery.docs[0] ||
    (await payload.create({
      collection: 'email-deliveries',
      data: {
        message: message.id,
        subscriber: input.subscriberId,
        recipientEmail: input.email,
        idempotencyKey: key,
        status: 'queued',
        messageSnapshot: { subject: message.subject, blocks: message.blocks, kind: message.kind },
      },
      overrideAccess: true,
    }))
  if (!existingDelivery.docs[0])
    await payload.jobs.queue({
      task: 'audience-email-delivery',
      input: { deliveryId: delivery.id },
      queue: 'operations',
    })
  return delivery
}

export type ConsentChoice = { channel: 'email' | 'sms'; purpose: string; granted: boolean }

/** Consent history is immutable; this routine writes evidence then refreshes the disposable projection. */
export async function recordAudienceChoices(
  payload: Store,
  input: {
    siteId: string
    subscriberId: string
    choices: ConsentChoice[]
    source: string
    policyVersion?: string
    locale?: string
    proofReference?: string
    actor?: string
    ipDigest?: string
    userAgentDigest?: string
  },
) {
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: input.subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!subscriber || relationId(subscriber.site) !== input.siteId)
    throw new Error('Audience subject is unavailable.')
  for (const choice of input.choices) {
    if (!choice.purpose.trim()) throw new Error('A consent purpose is required.')
    await payload.create({
      collection: 'consent-events',
      data: {
        site: input.siteId,
        subscriber: subscriber.id,
        event: choice.granted ? 'preference-granted' : 'preference-withdrawn',
        basis: choice.granted ? 'consent' : 'withdrawal',
        channel: choice.channel,
        purpose: choice.purpose,
        captureSource: input.source,
        policyVersion: input.policyVersion,
        locale: input.locale,
        proofReference: input.proofReference,
        actor: input.actor,
        ipDigest: input.ipDigest,
        userAgentDigest: input.userAgentDigest,
        occurredAt: now(),
        evidence: { explicit: true },
      },
      overrideAccess: true,
    })
    if (!choice.granted)
      await suppressSubscriber(payload, {
        siteId: input.siteId,
        email: subscriber.email,
        reason: 'unsubscribe',
      })
  }
  return deriveAudienceEligibility(payload, input.siteId, subscriber.id)
}

export async function issueAudienceAccessToken(
  payload: Store,
  input: {
    siteId: string
    subscriberId: string
    purpose: 'preferences' | 'unsubscribe'
    ttlSeconds?: number
  },
) {
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: input.subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!subscriber || relationId(subscriber.site) !== input.siteId)
    throw new Error('Cross-site token issuance denied.')
  const nonce = newOpaqueToken()
  const exp = Math.floor(Date.now() / 1000) + (input.ttlSeconds ?? 7 * 24 * 60 * 60)
  await payload.create({
    collection: 'subscriber-confirmation-tokens',
    data: {
      site: input.siteId,
      subscriber: input.subscriberId,
      tokenHash: digest(nonce),
      expiresAt: new Date(exp * 1000).toISOString(),
      locale: 'und',
      consentWording: 'Audience access token',
      purpose: input.purpose,
    },
    overrideAccess: true,
  })
  return signAudienceClaims(
    {
      v: 1,
      siteId: input.siteId,
      subscriberId: input.subscriberId,
      purpose: input.purpose,
      exp,
      nonce,
    },
    process.env.PAYLOAD_SECRET ?? '',
  )
}

export async function authorizeAudienceAccess(
  payload: Store,
  token: string,
  purpose: 'preferences' | 'unsubscribe',
) {
  const claims = verifyAudienceClaims(token, process.env.PAYLOAD_SECRET ?? '', purpose)
  if (!claims) return null
  const found = await payload.find({
    collection: 'subscriber-confirmation-tokens',
    where: { tokenHash: { equals: digest(claims.nonce) } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const record = found.docs[0] as Doc | undefined
  if (
    !record ||
    record.revokedAt ||
    record.usedAt ||
    record.purpose !== purpose ||
    (record.site && relationId(record.site) !== claims.siteId) ||
    relationId(record.subscriber) !== claims.subscriberId ||
    new Date(record.expiresAt) <= new Date()
  )
    return null
  return claims
}

export async function deriveAudienceEligibility(
  payload: Store,
  siteId: string,
  subscriberId: string,
) {
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!subscriber || relationId(subscriber.site) !== siteId)
    throw new Error('Audience subject is unavailable.')
  const events = await payload.find({
    collection: 'consent-events',
    where: { subscriber: { equals: subscriberId } },
    sort: '-occurredAt',
    limit: 500,
    depth: 0,
    overrideAccess: true,
  })
  const choices: Record<string, boolean> = {}
  for (const event of events.docs as Doc[]) {
    const key = `${event.channel ?? 'email'}:${event.purpose ?? 'marketing'}`
    if (!(key in choices))
      choices[key] =
        event.event === 'preference-granted' ||
        event.event === 'double-opt-in-confirmed' ||
        event.event === 'resubscribe'
  }
  const suppressed = await isSubscriberSuppressed(payload, siteId, subscriber.emailHash)
  return {
    subscriberId,
    eligible: subscriber.status === 'active' && !suppressed,
    suppressed,
    choices,
    evidence: events.docs,
  }
}

/** Input rows stay review-only until an explicit, evidenced basis is supplied. */
export function previewAudienceCsv(
  csv: string,
  siteId: string,
  consent: { basis?: string; source?: string } = {},
) {
  const [headerLine = '', ...lines] = csv
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(Boolean)
  const headers = headerLine.split(',').map((cell) => cell.trim().toLowerCase())
  const emailIndex = headers.indexOf('email')
  if (emailIndex < 0) throw new Error('CSV requires an email column.')
  const seen = new Set<string>()
  const rows: Doc[] = []
  for (let index = 0; index < lines.length; index++) {
    const cells = lines[index].split(',').map((cell) => cell.trim())
    try {
      const email = normalizeEmailAddress(cells[emailIndex] ?? '')
      const duplicate = seen.has(email)
      seen.add(email)
      rows.push({
        row: index + 2,
        email,
        emailHash: audienceDigest(email),
        action: duplicate
          ? 'quarantine'
          : consent.basis && consent.source
            ? 'review'
            : 'quarantine',
        reason: duplicate
          ? 'duplicate in file'
          : consent.basis && consent.source
            ? 'requires operator approval; consent is not inferred'
            : 'missing explicit consent basis/source',
      })
    } catch {
      rows.push({ row: index + 2, action: 'quarantine', reason: 'invalid email' })
    }
  }
  return {
    siteId,
    headers,
    rows,
    accepted: rows.filter((r) => r.action === 'review').length,
    quarantined: rows.filter((r) => r.action === 'quarantine').length,
    idempotencyKey: audienceDigest(`${siteId}:${csv}`),
  }
}

/** Resolves a cross-projection link only when each identity belongs to this site and no conflicting link exists. */
export async function linkSubscriberIdentity(
  payload: Store,
  input: { siteId: string; subscriberId: string; contactId?: string; memberId?: string },
) {
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: input.subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!subscriber || String(subscriber.site) !== input.siteId)
    throw new Error('Cross-site identity link denied.')
  if (input.contactId) {
    const contact = (await payload.findByID({
      collection: 'contacts',
      id: input.contactId,
      depth: 0,
      overrideAccess: true,
    })) as Doc
    if (
      !contact ||
      String(contact.site) !== input.siteId ||
      (subscriber.contact && String(subscriber.contact) !== input.contactId)
    )
      throw new Error('Conflicting contact link requires merge review.')
  }
  if (input.memberId && subscriber.member && String(subscriber.member) !== input.memberId)
    throw new Error('Conflicting member link requires merge review.')
  return payload.update({
    collection: 'subscribers',
    id: input.subscriberId,
    data: {
      ...(input.contactId ? { contact: input.contactId } : {}),
      ...(input.memberId ? { member: input.memberId } : {}),
    },
    overrideAccess: true,
  })
}

/** Merge only aliases a duplicate; source consent, suppressions, and audit remain attached to it. */
export async function mergeAudienceSubscribers(
  payload: Store,
  input: { siteId: string; sourceId: string; targetId: string; actor?: string },
) {
  if (input.sourceId === input.targetId) throw new Error('Choose two distinct audience records.')
  const [source, target] = await Promise.all(
    [input.sourceId, input.targetId].map(
      (id) =>
        payload.findByID({
          collection: 'subscribers',
          id,
          depth: 0,
          overrideAccess: true,
        }) as Promise<Doc>,
    ),
  )
  if (
    !source ||
    !target ||
    String(source.site) !== input.siteId ||
    String(target.site) !== input.siteId
  )
    throw new Error('Cross-site merge denied.')
  if (source.emailHash !== target.emailHash)
    throw new Error(
      'Different delivery addresses require a reviewed contact merge, not an audience merge.',
    )
  await payload.update({
    collection: 'subscribers',
    id: source.id,
    data: { status: 'suppressed' },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'consent-events',
    data: {
      site: input.siteId,
      subscriber: source.id,
      event: 'operator-correction',
      basis: 'merge',
      actor: input.actor,
      occurredAt: now(),
      evidence: { mergedInto: target.id, reversible: true },
    },
    overrideAccess: true,
  })
  return { sourceId: source.id, targetId: target.id, state: 'merged-reviewable' }
}

export async function exportAudienceSubject(
  payload: Store,
  input: { siteId: string; subscriberId: string },
) {
  const eligibility = await deriveAudienceEligibility(payload, input.siteId, input.subscriberId)
  const [subscriber, consent, suppressions] = await Promise.all([
    payload.findByID({
      collection: 'subscribers',
      id: input.subscriberId,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'consent-events',
      where: {
        and: [{ site: { equals: input.siteId } }, { subscriber: { equals: input.subscriberId } }],
      },
      depth: 0,
      limit: 0,
      pagination: false,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'suppressions',
      where: { site: { equals: input.siteId } },
      depth: 0,
      limit: 0,
      pagination: false,
      overrideAccess: true,
    }),
  ])
  return {
    subscriber,
    eligibility,
    policy:
      'Audience subscriber and consent export only; CRM, forms, deliveries and member data are separate retained records. Account deletion is not supported.',
    consentEvents: consent.docs,
    suppressions: (suppressions.docs as Doc[]).filter(
      (s) => s.emailHash === (subscriber as Doc).emailHash,
    ),
  }
}

export async function eraseAudienceSubject(
  payload: Store,
  input: { siteId: string; subscriberId: string; policyVersion: string; actor?: string },
) {
  const subscriber = (await payload.findByID({
    collection: 'subscribers',
    id: input.subscriberId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (!subscriber || String(subscriber.site) !== input.siteId)
    throw new Error('Cross-site erasure denied.')
  if (subscriber.erasedAt) return
  const digest = subscriber.emailHash
  await suppressSubscriber(payload, {
    siteId: input.siteId,
    email: subscriber.email,
    reason: 'legal',
  })
  await payload.update({
    collection: 'subscribers',
    id: subscriber.id,
    data: {
      email: `erased+${digest.slice(0, 18)}@invalid.local`,
      status: 'suppressed',
      erasedAt: now(),
      contact: null,
      member: null,
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'consent-events',
    data: {
      site: input.siteId,
      subscriber: subscriber.id,
      event: 'erased',
      basis: 'erasure',
      policyVersion: input.policyVersion,
      actor: input.actor,
      occurredAt: now(),
      evidence: { addressDigestRetainedForSuppression: true },
    },
    overrideAccess: true,
  })
}
