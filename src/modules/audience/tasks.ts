import { jobsQueueScheduleGuard } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TaskConfig } from 'payload'
import { communityEmailTask } from '../community/external-notifications'
import { resumeDueAutomationRuns } from './automation-executor'
import { dispatchPaidShopOrder } from './shop-purchase-source'
import { dispatchFirstPaidMembership } from './membership-purchase-source'
import { formIntakeTask } from './form-tasks'
import { createHash } from 'node:crypto'

import { loadConfig } from '../core/config'
import { boundaryFrom, selectEmailAdapterForBoundary } from '../email/delivery'
import { matchingEmailPause } from '../email/outbox'
import { withExecutionLock } from '../operations/execution-lock'
import { isDeliveryTerminal, isMarketingMessage, type EmailBlock } from './contracts'
import { audienceTransportKey, reviewAudienceTransport } from './campaign-review'
import { renderEmailDesign } from './email-composer'
import { deliverySafety, marketingSubscriberDailyCap, MARKETING_SEND_WINDOW_HOURS } from './engine'
import {
  canDeliverToSubscriber,
  issueAudienceAccessToken,
  queueNewsletterDeliveries,
  subscriberSuppressionReason,
} from './service'

type DeliveryInput = { deliveryId: string }
type Doc = Record<string, any>

function emailText(blocks: readonly EmailBlock[] = []): string {
  return blocks
    .flatMap((block) => {
      if (block.type === 'heading' || block.type === 'text') return [block.text]
      if (block.type === 'button') return [`${block.label}: ${block.href}`]
      if (block.type === 'content-cards')
        return block.cards.map(
          (card) => `${card.title}${card.text ? ` - ${card.text}` : ''}: ${card.href}`,
        )
      if (block.type === 'columns')
        return block.columns.flatMap((column) => emailText(column.blocks).split('\n'))
      return []
    })
    .join('\n')
}

export const emailDeliveryTask = {
  slug: 'audience-email-delivery',
  label: 'Audience email delivery',
  inputSchema: [{ name: 'deliveryId', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 500, type: 'exponential' } },
  concurrency: ({ input }: { input: DeliveryInput }) => `audience.email:${input.deliveryId}`,
  handler: async ({ input, req }: { input: DeliveryInput; req: any }) =>
    withExecutionLock(req.payload, `audience.email:${input.deliveryId}`, async () => {
      const delivery = (await req.payload.findByID({
        collection: 'email-deliveries',
        id: input.deliveryId,
        depth: 1,
        overrideAccess: true,
      })) as Doc
      if (
        isDeliveryTerminal(delivery.status) ||
        ['accepted', 'failed', 'dead-letter'].includes(delivery.status)
      )
        return { output: {} }
      if (
        (delivery.status === 'sending' &&
          delivery.leaseUntil &&
          Date.parse(delivery.leaseUntil) > Date.now()) ||
        (delivery.status === 'queued' &&
          delivery.nextAttemptAt &&
          Date.parse(delivery.nextAttemptAt) > Date.now())
      )
        return { output: {} }
      const message = delivery.message as Doc
      // A queued recipient renders the reviewed revision captured at queue time;
      // later edits to the message cannot alter an approved send.
      const snapshot = (delivery.messageSnapshot as Doc | undefined) ?? message
      const category = isMarketingMessage(String(snapshot.kind)) ? 'marketing' : 'transactional'
      const siteId =
        (typeof message?.site === 'object' && message?.site !== null
          ? String((message.site as Doc).id ?? message.site)
          : message?.site
            ? String(message.site)
            : undefined) ??
        (typeof delivery.site === 'object' && delivery.site !== null
          ? String((delivery.site as Doc).id ?? delivery.site)
          : delivery.site
            ? String(delivery.site)
            : 'site-1')
      const eligible =
        category === 'marketing'
          ? await canDeliverToSubscriber(req.payload, {
              siteId,
              subscriberId: delivery.subscriber
                ? String((delivery.subscriber as Doc).id ?? delivery.subscriber)
                : undefined,
              recipientEmail: delivery.recipientEmail,
            })
          : true
      // This is intentionally adjacent to adapter use: a late unsubscribe wins over a snapshot.
      if (!eligible) {
        const subscriber = delivery.subscriber as Doc | undefined
        const reason = subscriber?.emailHash
          ? await subscriberSuppressionReason(req.payload, siteId, String(subscriber.emailHash))
          : null
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'cancelled',
            outcome: {
              code: 'suppressed-before-send',
              governingSuppression: reason ?? {
                reason: 'ineligible-recipient',
                source: 'audience-state',
              },
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      // An unknown outcome is never retried against a different transport. Reconcile
      // first when the current provider can prove the stable idempotency key.
      // RC3-EMAIL-01: the audience boundary's own adapter/credentials — never
      // the account boundary's.
      const adapter = selectEmailAdapterForBoundary('audience', loadConfig())
      if (delivery.status === 'sending') {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'unknown',
            leaseUntil: null,
            outcome: {
              code: 'interrupted_send',
              message: 'Interrupted send; provider acceptance requires reconciliation.',
              retryable: false,
            },
          },
          overrideAccess: true,
        })
      }
      if (['sending', 'unknown'].includes(delivery.status)) {
        if (!delivery.provider || delivery.provider !== adapter.id) return { output: {} }
        const reconciled = await adapter.reconcile?.({
          idempotencyKey: delivery.idempotencyKey,
          providerMessageId: delivery.providerMessageId,
        })
        if (!reconciled?.ok) return { output: {} }
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'accepted',
            provider: reconciled.provider,
            providerMessageId: reconciled.providerMessageId,
            outcome: { ...(delivery.outcome ?? {}), reconciledAt: new Date().toISOString() },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      // RC3-EMAIL-01: pauses are re-read immediately before dispatch — a
      // pause committed after queueing (even mid-recovery) blocks new
      // submissions for its scope while other sites/classes continue.
      // A campaign reviewed for the local sink must never start sending live
      // after a provider change. Preserve reconciliation for an earlier attempt.
      const expectedTransport = message?.audience?.reviewedTransport
      const transportChanged =
        expectedTransport &&
        expectedTransport !== audienceTransportKey(reviewAudienceTransport(loadConfig()))
      const pause = transportChanged
        ? null
        : await matchingEmailPause(req.payload, {
            siteId,
            trafficClass: category === 'marketing' ? 'audience' : 'audience_confirmation',
            boundary: 'audience',
            campaignId: message?.id ? String(message.id) : undefined,
          })
      if (pause || transportChanged) {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'queued',
            leaseUntil: null,
            nextAttemptAt: new Date(Date.now() + 60_000).toISOString(),
            outcome: {
              ...(delivery.outcome ?? {}),
              ...(transportChanged
                ? { code: 'reviewed-transport-changed' }
                : {
                    code: 'dispatch-paused',
                    pauseId: String(pause?.id),
                    pauseScope: String(pause?.scope),
                  }),
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      // HARD-03 / RC4-07 req 8: deliverySafety() is now consulted on
      // the send path with real inputs. Until this lane it was a
      // unit-tested pure function with no production caller, so its
      // frequency-cap and address-health verdicts were never enforced.
      // Consent/suppression for marketing were already proven by the
      // eligibility gate above (a fresh suppression read here also
      // closes the race between that gate and dispatch); suppression
      // remains a marketing-scope control, so transactional traffic
      // passes suppressed=false by design, while address health — a
      // deliverability fact, not a preference — applies to both.
      const safetySubscriber = delivery.subscriber as Doc | undefined
      const safetySuppression =
        safetySubscriber?.emailHash && delivery.subscriber
          ? await subscriberSuppressionReason(
              req.payload,
              siteId,
              String(safetySubscriber.emailHash),
            )
          : null
      const addressHealthy = !(
        safetySuppression &&
        (safetySuppression.reason === 'bounce' || safetySuppression.reason === 'invalid')
      )
      const windowStart = new Date(
        Date.now() - MARKETING_SEND_WINDOW_HOURS * 3_600_000,
      ).toISOString()
      const cap = marketingSubscriberDailyCap()
      let sentInWindow = 0
      let oldestInWindow: string | undefined
      if (category === 'marketing') {
        const subscriberId = delivery.subscriber
          ? String((delivery.subscriber as Doc).id ?? delivery.subscriber)
          : undefined
        // email-deliveries carries no site field; the count is scoped
        // by the subscriber (a site-bound record by construction) or,
        // for subscriber-less deliveries, by this site's message ids
        // plus the recipient address.
        let identityFilter: Doc
        if (subscriberId) {
          identityFilter = { subscriber: { equals: subscriberId } }
        } else {
          const siteMessages = await req.payload.find({
            collection: 'email-messages',
            where: { site: { equals: siteId } },
            limit: 500,
            depth: 0,
            overrideAccess: true,
          })
          identityFilter = {
            and: [
              { recipientEmail: { equals: delivery.recipientEmail } },
              {
                message: {
                  in: siteMessages.docs.map((doc: Doc) => String(doc.id)),
                },
              },
            ],
          }
        }
        const recent = await req.payload.find({
          collection: 'email-deliveries',
          where: {
            ...identityFilter,
            status: { in: ['accepted', 'sent', 'delivered'] },
            acceptedAt: { greater_than: windowStart },
          },
          sort: 'acceptedAt',
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        sentInWindow = recent.totalDocs
        oldestInWindow = recent.docs[0]?.acceptedAt ? String(recent.docs[0].acceptedAt) : undefined
      }
      const safetyVerdict = deliverySafety({
        consent: category === 'marketing' ? eligible : true,
        suppressed: category === 'marketing' ? safetySuppression != null : false,
        addressHealthy,
        sentInWindow,
        cap: category === 'marketing' ? cap : Number.POSITIVE_INFINITY,
        providerSupports: adapter.capabilities.includes(category),
      })
      if (safetyVerdict === 'consent-withdrawn' || safetyVerdict === 'suppressed') {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'cancelled',
            outcome: {
              code: 'suppressed-before-send',
              governingSuppression: safetySuppression ?? {
                reason: safetyVerdict,
                source: 'delivery-safety',
              },
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      if (safetyVerdict === 'address-unhealthy') {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'cancelled',
            outcome: {
              code: 'address-unhealthy',
              governingSuppression: safetySuppression,
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      if (safetyVerdict === 'frequency-capped') {
        const retryAt = oldestInWindow
          ? new Date(
              Date.parse(oldestInWindow) + MARKETING_SEND_WINDOW_HOURS * 3_600_000,
            ).toISOString()
          : new Date(Date.now() + 3_600_000).toISOString()
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'queued',
            leaseUntil: null,
            nextAttemptAt: retryAt,
            outcome: {
              ...(delivery.outcome ?? {}),
              code: 'frequency-capped',
              sentInWindow,
              cap,
              windowHours: MARKETING_SEND_WINDOW_HOURS,
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      if (safetyVerdict === 'provider-capability') {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'failed',
            leaseUntil: null,
            outcome: { code: 'email_capability_disabled', category },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      const retryAttemptBase = Number(delivery.outcome?.retryAttemptBase || 0)
      const cycleAttempts = Number(delivery.attempts || 0) - retryAttemptBase
      if (cycleAttempts >= 4) {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'dead-letter',
            leaseUntil: null,
            nextAttemptAt: null,
            outcome: { ...(delivery.outcome ?? {}), code: 'retry_exhausted', retryable: true },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      await req.payload.update({
        collection: 'email-deliveries',
        id: delivery.id,
        data: {
          status: 'sending',
          provider: adapter.id,
          attempts: Number(delivery.attempts || 0) + 1,
          leaseUntil: new Date(
            Date.now() + Math.max(60_000, loadConfig().email.sendTimeoutMs + 10_000),
          ).toISOString(),
          nextAttemptAt: null,
        },
        overrideAccess: true,
      })
      if (!adapter.capabilities.includes(category)) {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: { status: 'failed', outcome: { code: 'email_capability_disabled', category } },
          overrideAccess: true,
        })
        return { output: {} }
      }
      let rendered = snapshot.messageDesign
        ? renderEmailDesign(snapshot.messageDesign, {
            origin: process.env.APP_URL ?? 'http://localhost:3000',
            recipient: snapshot.recipientPreview,
          })
        : {
            text: emailText(
              Array.isArray(snapshot.blocks) ? (snapshot.blocks as EmailBlock[]) : [],
            ),
            html: undefined,
          }
      let unsubscribeToken = delivery.unsubscribeToken as string | undefined
      if (category === 'marketing' && !unsubscribeToken && delivery.subscriber) {
        unsubscribeToken = await issueAudienceAccessToken(req.payload, {
          siteId,
          subscriberId: String((delivery.subscriber as Doc).id ?? delivery.subscriber),
          purpose: 'unsubscribe',
        })
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: { unsubscribeToken },
          overrideAccess: true,
        })
      }
      const unsubscribeUrl = unsubscribeToken
        ? `${new URL('/unsubscribe', process.env.APP_URL ?? 'http://localhost:3000').toString()}?token=${encodeURIComponent(unsubscribeToken)}`
        : undefined
      const preferenceToken =
        category === 'marketing' && delivery.subscriber
          ? await issueAudienceAccessToken(req.payload, {
              siteId,
              subscriberId: String((delivery.subscriber as Doc).id ?? delivery.subscriber),
              purpose: 'preferences',
            })
          : undefined
      const preferenceUrl = preferenceToken
        ? `${new URL('/subscribe/preferences', process.env.APP_URL ?? 'http://localhost:3000')}?token=${encodeURIComponent(preferenceToken)}`
        : undefined
      if (snapshot.messageDesign && unsubscribeUrl && preferenceUrl) {
        rendered = renderEmailDesign(
          {
            ...snapshot.messageDesign,
            blocks: snapshot.messageDesign.blocks.map((block: Doc) =>
              block.type === 'legal' ? { ...block, preferenceUrl, unsubscribeUrl } : block,
            ),
          },
          {
            origin: process.env.APP_URL ?? 'http://localhost:3000',
            recipient: snapshot.recipientPreview,
          },
        )
      }
      const footerText =
        unsubscribeUrl && !snapshot.messageDesign
          ? `\n\nUnsubscribe: ${unsubscribeUrl}\nManage preferences: ${preferenceUrl}`
          : ''
      const footerHtml =
        unsubscribeUrl && !snapshot.messageDesign
          ? `<footer><a href="${unsubscribeUrl}">Unsubscribe</a> · <a href="${preferenceUrl}">Manage preferences</a></footer>`
          : ''
      const result = await adapter.send({
        from: boundaryFrom('audience', loadConfig()),
        to: delivery.recipientEmail,
        subject: String(snapshot.subject ?? 'Renegade notification'),
        text: rendered.text + footerText,
        html: rendered.html ? rendered.html + footerHtml : undefined,
        idempotencyKey: delivery.idempotencyKey,
        category,
        replyTo: snapshot.senderIdentity?.replyTo,
        messageId: `<${createHash('sha256').update(String(delivery.idempotencyKey)).digest('hex').slice(0, 32)}@renegade.local>`,
        headers:
          category === 'marketing' && unsubscribeUrl
            ? {
                'List-Unsubscribe': `<${new URL('/api/subscribers/unsubscribe', process.env.APP_URL ?? 'http://localhost:3000')}?token=${encodeURIComponent(unsubscribeToken!)}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                'X-Renegade-Purpose': String(snapshot.purpose ?? 'newsletter'),
              }
            : { 'X-Renegade-Purpose': String(snapshot.purpose ?? 'transactional') },
      })
      if (result.ok) {
        await req.payload.update({
          collection: 'email-deliveries',
          id: delivery.id,
          data: {
            status: 'accepted',
            leaseUntil: null,
            nextAttemptAt: null,
            provider: result.provider,
            providerMessageId: result.providerMessageId,
            acceptedAt: new Date().toISOString(),
            rfcMessageId: `<${createHash('sha256').update(String(delivery.idempotencyKey)).digest('hex').slice(0, 32)}@renegade.local>`,
            renderHash: createHash('sha256')
              .update(
                `${rendered.text + footerText}\n${rendered.html ? rendered.html + footerHtml : ''}`,
              )
              .digest('base64url'),
            outcome: {
              retryAttemptBase,
              acceptedAt: new Date().toISOString(),
              delivery: 'not-observed',
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      await req.payload.update({
        collection: 'email-deliveries',
        id: delivery.id,
        data: {
          status:
            result.failure.kind === 'unknown'
              ? 'unknown'
              : result.failure.kind === 'permanent'
                ? 'failed'
                : cycleAttempts >= 3
                  ? 'dead-letter'
                  : 'queued',
          leaseUntil: null,
          nextAttemptAt:
            result.failure.kind === 'retryable'
              ? new Date(
                  Date.now() + Math.min(3_600_000, 1_000 * 2 ** Number(delivery.attempts || 0)),
                ).toISOString()
              : null,
          provider: result.provider,
          outcome: {
            code: result.failure.code,
            retryAttemptBase,
            message: result.failure.message,
            retryable: result.failure.kind === 'retryable',
            ...(result.failure.kind === 'retryable'
              ? {
                  nextAttemptAt: new Date(
                    Date.now() + Math.min(3_600_000, 1_000 * 2 ** Number(delivery.attempts || 0)),
                  ).toISOString(),
                }
              : {}),
          },
        },
        overrideAccess: true,
      })
      if (result.failure.kind === 'retryable')
        throw new Error(`Email delivery retryable: ${result.failure.code}`)
      return { output: {} }
    }),
} as unknown as TaskConfig
export const newsletterDispatchTask = {
  slug: 'audience-newsletter-dispatch',
  label: 'Audience newsletter dispatch',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'audience.newsletter-dispatch',
  schedule: [
    {
      cron: '*/30 * * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: any }) => {
    const due = await req.payload.find({
      collection: 'email-messages',
      where: {
        status: { equals: 'scheduled' },
        scheduledFor: { less_than_equal: new Date().toISOString() },
      },
      limit: 100,
      overrideAccess: true,
    })
    for (const message of due.docs) await queueNewsletterDeliveries(req.payload, message.id)
    return { output: {} }
  },
} as unknown as TaskConfig
/** RC3-19 (#30): resumes automation runs parked on a delay step. */
export const automationResumeTask = {
  slug: 'audience-automation-resume',
  label: 'Audience automation resume',
  inputSchema: [
    { name: 'membershipPurchaseOrderId', type: 'text' },
    { name: 'shopPurchaseOrderId', type: 'text' },
  ],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'audience.automation-resume',
  schedule: [
    {
      cron: '*/30 * * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({
    req,
    input,
  }: {
    req: any
    input?: { membershipPurchaseOrderId?: string; shopPurchaseOrderId?: string }
  }) => {
    const orderId = input?.membershipPurchaseOrderId
    if (orderId)
      await withExecutionLock(req.payload, `audience.membership-purchase:${orderId}`, () =>
        dispatchFirstPaidMembership(req.payload, orderId),
      )
    else if (input?.shopPurchaseOrderId)
      await dispatchPaidShopOrder(req.payload, input.shopPurchaseOrderId)
    else await resumeDueAutomationRuns(req.payload)
    return { output: {} }
  },
} as unknown as TaskConfig
export const audienceTasks = [
  emailDeliveryTask,
  newsletterDispatchTask,
  formIntakeTask,
  communityEmailTask,
  automationResumeTask,
]

/** Delivery state is the durable outbox, including jobs interrupted while processing.
 * The task rechecks due time and serializes on the same PostgreSQL execution lock.
 */
export async function recoverEmailOutbox(payload: any) {
  const now = new Date().toISOString()
  const due = await payload.find({
    collection: 'email-deliveries',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    where: {
      or: [
        {
          and: [
            { status: { equals: 'queued' } },
            {
              or: [
                { nextAttemptAt: { exists: false } },
                { nextAttemptAt: { less_than_equal: now } },
              ],
            },
          ],
        },
        {
          and: [
            { status: { equals: 'sending' } },
            { or: [{ leaseUntil: { exists: false } }, { leaseUntil: { less_than_equal: now } }] },
          ],
        },
      ],
    },
  })
  // RC3-EMAIL-01: within the audience boundary, confirmations and other
  // transactional deliveries dispatch ahead of marketing in every sweep, so
  // a campaign backlog cannot delay a signup confirmation behind it.
  const ordered = [...due.docs].sort((a: Doc, b: Doc) => {
    const aMarketing = isMarketingMessage(String((a.messageSnapshot as Doc)?.kind ?? '')) ? 1 : 0
    const bMarketing = isMarketingMessage(String((b.messageSnapshot as Doc)?.kind ?? '')) ? 1 : 0
    return aMarketing - bMarketing
  })
  for (const delivery of ordered) {
    try {
      await (emailDeliveryTask.handler as any)({
        input: { deliveryId: String(delivery.id) },
        req: { payload },
      })
    } catch (error) {
      payload.logger.error({
        err: error,
        event: 'audience.email.recovery_deferred',
        deliveryId: delivery.id,
      })
    }
  }
}
