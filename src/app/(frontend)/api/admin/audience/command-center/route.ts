import config from '@payload-config'
import { getPayload } from 'payload'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { publicSiteForHost } from '@/modules/public/site-scope'
import { executeDbQuery } from '@/modules/community/comment-composer'
import { loadConfig } from '@/modules/core/config'
import {
  evaluateAudienceHealth,
  projectUnifiedAudienceCalendar,
  type RawCalendarItemInput,
} from '@/modules/audience/command-center-service'
import { automationSourceStatus } from '@/modules/audience/automation-sources'
import { AUDIENCE_METRIC_DICTIONARY } from '@/modules/audience/command-center-contracts'
import { boundaryFrom, boundaryIsolationState } from '@/modules/email/delivery'
import { telecomProviderTruth } from '@/modules/telecom/tasks'
import { verifySenderDns, type SenderDnsReport } from '@/modules/email/dns-verification'

export const runtime = 'nodejs'

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user?.id || !['owner', 'administrator', 'staff'].includes(String(user.role))) {
    return Response.json({ error: 'Staff access required.' }, { status: 403 })
  }
  try {
    const grant = await resolveOperatorGrantContext(payload, user)
    const siteId =
      new URL(request.url).searchParams.get('siteId') ??
      (await publicSiteForHost(payload, request.headers.get('host') ?? new URL(request.url).host))
    if (
      !siteId ||
      !grant.authorized ||
      (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId))
    ) {
      return Response.json({ error: 'Staff site access required.' }, { status: 403 })
    }

    const where = { site: { equals: siteId } }
    const registered = (slug: keyof typeof payload.collections) =>
      Boolean(payload.collections[slug])

    const [
      subscribers,
      contacts,
      suppressions,
      messages,
      experiments,
      telecomMsgs,
      telecomDelivs,
      automations,
      recentConsent,
      recentSuppressions,
      formSubmissions,
    ] = await Promise.all([
      registered('subscribers')
        ? payload.count({ collection: 'subscribers', where, overrideAccess: true })
        : null,
      registered('contacts')
        ? payload.count({ collection: 'contacts', where, overrideAccess: true })
        : null,
      registered('suppressions')
        ? payload.count({ collection: 'suppressions', where, overrideAccess: true })
        : null,
      registered('email-messages')
        ? payload.find({
            collection: 'email-messages',
            where,
            depth: 0,
            limit: 50,
            sort: '-createdAt',
            overrideAccess: true,
          })
        : null,
      registered('audience-experiments')
        ? payload.find({
            collection: 'audience-experiments',
            where,
            depth: 0,
            limit: 50,
            sort: '-createdAt',
            overrideAccess: true,
          })
        : null,
      registered('telecom-messages')
        ? payload.find({
            collection: 'telecom-messages',
            where,
            depth: 0,
            limit: 50,
            sort: '-createdAt',
            overrideAccess: true,
          })
        : null,
      registered('telecom-deliveries')
        ? payload.find({
            collection: 'telecom-deliveries',
            where,
            depth: 0,
            limit: 50,
            sort: '-createdAt',
            overrideAccess: true,
          })
        : null,
      registered('automation-definitions')
        ? payload.find({
            collection: 'automation-definitions',
            where,
            depth: 0,
            limit: 50,
            sort: '-createdAt',
            overrideAccess: true,
          })
        : null,
      registered('consent-events')
        ? payload.find({
            collection: 'consent-events',
            where,
            depth: 0,
            limit: 20,
            sort: '-occurredAt',
            overrideAccess: true,
          })
        : null,
      registered('suppressions')
        ? payload.find({
            collection: 'suppressions',
            where,
            depth: 0,
            limit: 20,
            sort: '-occurredAt',
            overrideAccess: true,
          })
        : null,
      registered('form-submissions')
        ? payload.find({
            collection: 'form-submissions',
            where,
            depth: 0,
            limit: 50,
            sort: '-submittedAt',
            overrideAccess: true,
          })
        : null,
    ])

    const outcomes = registered('email-deliveries')
      ? await executeDbQuery<{ status: string; count: number }>(
          payload,
          `SELECT d.status, count(*)::int AS count FROM email_deliveries d
       JOIN email_messages m ON m.id=d.message_id WHERE m.site_id=$1 GROUP BY d.status`,
          [siteId],
        )
      : null

    const telecomOutcomes = telecomDelivs
      ? await executeDbQuery<{ status: string; count: number }>(
          payload,
          `SELECT status, count(*)::int AS count FROM telecom_deliveries WHERE site_id=$1 GROUP BY status`,
          [siteId],
        )
      : null
    // Provider configuration checks (real, un-manufactured state)
    const appConfig = loadConfig()
    const isSmtpConfigured = appConfig.email.mode === 'smtp' && Boolean(appConfig.email.host)
    const isDevEmail = appConfig.email.mode === 'development'
    const emailProviderStatus: 'healthy' | 'degraded' | 'disabled' = isSmtpConfigured
      ? 'degraded'
      : isDevEmail
        ? 'degraded'
        : 'disabled'

    const emailProviderName = isSmtpConfigured
      ? `SMTP (${appConfig.email.host})`
      : isDevEmail
        ? 'Local Development Mailer (Capture Sink)'
        : 'No email delivery configured'

    // RC3-19 (#31): telecom truth comes from the adapter that will
    // actually carry the next send (selected by TELECOM_MODE), not from
    // credential presence alone — the old derivation claimed an RCS
    // gateway name in every mode and never reported the emulator mode
    // the product was really running in.
    const telecomTruth = telecomProviderTruth()
    const telecomProviderStatus = telecomTruth.status
    const telecomProviderName = telecomTruth.name

    const totalAccepted = outcomes?.find((o) => o.status === 'accepted')?.count ?? 0
    const totalBounced = outcomes?.find((o) => o.status === 'bounced')?.count ?? 0
    const totalComplaints = outcomes?.find((o) => o.status === 'complained')?.count ?? 0

    // RC3-EMAIL-01: the authentication lights now come from real public DNS
    // lookups for the audience sender domain — never hardcoded values. When
    // no sender is configured, the report is null and the lights stay off
    // with the reason visible in emailDns.
    const audienceFrom = boundaryFrom('audience', appConfig)
    const audienceBoundary = appConfig.email.boundaries.audience
    const emailDns: SenderDnsReport | null = audienceFrom
      ? await verifySenderDns({
          from: audienceFrom,
          dkimSelector: audienceBoundary.dkimSelector,
          returnPathHost: audienceBoundary.returnPathHost,
        }).catch(() => null)
      : null

    // RC3-EMAIL-01 / EMAIL-09: per-boundary readiness and the account outbox
    // state for this site. "provider accepted; placement unknown" remains
    // the honest label — nothing here claims inbox placement.
    const emailBoundaries = {
      account: {
        isolation: boundaryIsolationState('account', appConfig),
        from: boundaryFrom('account', appConfig) || null,
        provider: appConfig.email.boundaries.account.provider,
      },
      audience: {
        isolation: boundaryIsolationState('audience', appConfig),
        from: audienceFrom || null,
        provider: appConfig.email.boundaries.audience.provider,
      },
    }
    let accountQueue: Record<string, unknown> | null = null
    if (registered('email-intents')) {
      const countFor = async (submission: string) =>
        (
          await payload.find({
            collection: 'email-intents',
            where: { and: [{ site: { equals: siteId } }, { submission: { equals: submission } }] },
            limit: 0,
            overrideAccess: true,
          })
        ).totalDocs
      const oldest = await payload.find({
        collection: 'email-intents',
        where: {
          and: [
            { site: { equals: siteId } },
            { submission: { in: ['queued', 'held', 'retry-scheduled'] } },
          ],
        },
        sort: 'createdAt',
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      accountQueue = {
        queued: await countFor('queued'),
        held: await countFor('held'),
        retryScheduled: await countFor('retry-scheduled'),
        unknown: await countFor('unknown'),
        accepted: await countFor('accepted'),
        oldestActionableAt: oldest.docs[0]?.createdAt ?? null,
        note: 'Account/operational intents for this site. Accepted means the provider accepted the message; placement is unobserved until provider events or seed checks say otherwise.',
      }
    }

    // Evaluate deliverability health using canonical records.
    // RC4-08 truthfulness: queue age is computed from the real oldest
    // actionable account intent above; the remaining signals are not
    // measured by this view and are passed as null (reported as
    // "Not measured" / severity unknown) instead of the hard-coded
    // zeros this route previously presented as measured normals.
    const oldestActionableAt = (accountQueue as { oldestActionableAt?: string | null } | null)
      ?.oldestActionableAt
    const deliverabilityHealth = evaluateAudienceHealth({
      siteId,
      emailProviderStatus,
      emailProviderName,
      spfVerified: emailDns?.spf.status === 'verified',
      dkimVerified: emailDns?.dkim.status === 'verified',
      dmarcVerified: emailDns?.dmarc.status === 'verified' && emailDns.dmarc.aligned === true,
      tlsVerified: null,
      telecomProviderStatus,
      telecomProviderName,
      telecomOutboundAllowed: telecomTruth.outboundAllowed,
      telecomRoutesActive: telecomTruth.routesActive,
      totalSentRecently: totalAccepted + totalBounced + totalComplaints,
      hardBouncesRecently: totalBounced,
      complaintsRecently: totalComplaints,
      queueAgeMinutesMax: oldestActionableAt
        ? Math.max(0, Math.floor((Date.now() - Date.parse(oldestActionableAt)) / 60000))
        : accountQueue
          ? 0
          : null,
      webhookLagSecondsMax: null,
      staleSegmentCount: null,
      invalidFormCount: null,
      failingAutomationsCount: null,
    })

    // Project unified calendar from canonical email and telecom messages
    const calendarInputs: RawCalendarItemInput[] = [
      ...(messages?.docs.map((m: any) => ({
        id: String(m.id),
        siteId,
        title: String(m.subject || 'Untitled Campaign'),
        channel: 'email' as const,
        itemType: 'campaign' as const,
        status: (m.status === 'sent'
          ? 'completed'
          : ['draft', 'review', 'scheduled', 'completed', 'cancelled'].includes(m.status)
            ? m.status
            : 'draft') as any,
        scheduledFor: m.scheduledFor ?? null,
        completedAt: m.status === 'sent' ? m.updatedAt : null,
        timeZone: 'UTC',
        targetAudienceLabel: 'Active Subscribers',
        estimatedRecipients: Number(m.estimatedRecipients ?? 0),
        targetSegmentId: typeof m.segment === 'object' ? m.segment?.id : m.segment,
        releaseReferenceId: typeof m.release === 'object' ? m.release?.id : m.release,
      })) ?? []),
      ...(telecomMsgs?.docs.map((m: any) => ({
        id: String(m.id),
        siteId,
        title: String(m.title || 'Untitled Telecom Dispatch'),
        channel: (m.channel === 'rcs' ? 'rcs' : 'sms') as 'sms' | 'rcs',
        itemType: 'campaign' as const,
        status: (m.status === 'sent'
          ? 'completed'
          : ['draft', 'scheduled', 'completed', 'cancelled'].includes(m.status)
            ? m.status
            : 'draft') as any,
        scheduledFor: m.scheduledFor ?? null,
        completedAt: m.status === 'sent' ? m.updatedAt : null,
        timeZone: 'UTC',
        targetAudienceLabel: 'Mobile Subscribers',
        estimatedRecipients: 0,
      })) ?? []),
    ]

    const recentCampaigns = projectUnifiedAudienceCalendar(calendarInputs)

    // Form submissions summary
    const formCounts = formSubmissions
      ? await Promise.all(
          ['received', 'held', 'triaged'].map((status) =>
            payload.count({
              collection: 'form-submissions',
              where: { and: [where, { status: { equals: status } }] },
              overrideAccess: true,
            }),
          ),
        )
      : []
    const formsSummary = {
      total: formSubmissions?.totalDocs ?? 0,
      received: formCounts[0]?.totalDocs ?? 0,
      held: formCounts[1]?.totalDocs ?? 0,
      triaged: formCounts[2]?.totalDocs ?? 0,
    }

    const notificationCounts = registered('notifications')
      ? (
          await executeDbQuery<{
            inApp: number
            activityRecords: number
            queuedExternal: number
            failedExternal: number
          }>(
            payload,
            `SELECT (SELECT count(*)::int FROM notifications n JOIN activity_events a ON a.id=n.activity_event_id WHERE a.site_id=$1 AND n.channels ? 'in_app') AS "inApp",
           (SELECT count(*)::int FROM notifications n JOIN activity_events a ON a.id=n.activity_event_id WHERE a.site_id=$1) AS "activityRecords",
           (SELECT count(*)::int FROM audience_delivery_outbox WHERE site_id=$1 AND envelope->>'kind'='community-notification' AND status='pending') AS "queuedExternal",
           (SELECT count(*)::int FROM audience_delivery_outbox WHERE site_id=$1 AND envelope->>'kind'='community-notification' AND status IN ('failed','unknown')) AS "failedExternal"`,
            [siteId],
          )
        )[0]
      : null

    return Response.json(
      {
        siteId,
        subscribers: subscribers?.totalDocs ?? 0,
        contacts: contacts?.totalDocs ?? 0,
        suppressions: suppressions?.totalDocs ?? 0,
        deliverabilityHealth,
        emailDns,
        emailBoundaries,
        accountQueue,
        reportingLimits:
          'Lifetime canonical status counts. SPF/DKIM/DMARC states come from live public DNS lookups for the configured audience sender domain (see emailDns for the observed records and exact missing items). TLS and carrier readiness are not verified by this view. Queue age, webhook lag, segment freshness and validation health are not measured by this view.',
        recentCampaigns,
        notifications: notificationCounts,
        automationExecution:
          'General automation execution unavailable; supported intake actions use the form worker.',
        metricsDictionary: AUDIENCE_METRIC_DICTIONARY,
        emailOutcomes: outcomes ?? [],
        telecomOutcomes: telecomOutcomes ?? [],
        messages:
          messages?.docs.map((message) => ({
            id: message.id,
            subject: message.subject,
            status: message.status,
            scheduledFor: message.scheduledFor,
            recipientSnapshot: message.recipientSnapshot,
            reviewedAt: message.reviewedAt,
          })) ?? [],
        telecomMessages:
          telecomMsgs?.docs.map((message) => ({
            id: message.id,
            title: message.title,
            channel: message.channel,
            status: message.status,
            scheduledFor: message.scheduledFor,
          })) ?? [],
        automations:
          automations?.docs.map((def) => ({
            id: def.id,
            name: def.name,
            status: def.status,
            version: def.version,
            sourceStatus: automationSourceStatus(def),
          })) ?? [],
        experiments:
          experiments?.docs.map((experiment) => ({
            id: experiment.id,
            title: experiment.title,
            status: experiment.status,
          })) ?? [],
        suppressionLedger:
          recentSuppressions?.docs.map((s: any) => ({
            id: s.id,
            emailHash: s.emailHash,
            reason: s.reason,
            occurredAt: s.occurredAt,
            source: s.source,
          })) ?? [],
        recentConsentEvents:
          recentConsent?.docs.map((c: any) => ({
            id: c.id,
            event: c.event,
            basis: c.basis,
            channel: c.channel,
            purpose: c.purpose,
            occurredAt: c.occurredAt,
            wording: c.wording,
          })) ?? [],
        forms: formsSummary,
        source:
          'Persisted site records; email and telecom outcomes are transport/provider observations, not inbox delivery, opens or conversions.',
      },
      { headers: { 'cache-control': 'private, no-store' } },
    )
  } catch (error) {
    if (payload?.logger?.error) {
      payload.logger.error({ err: error, event: 'audience.command_center.error' })
    } else {
      console.error('Failed to load audience command center data:', error)
    }
    return Response.json(
      { error: 'Saved audience reporting could not be loaded.' },
      { status: 503 },
    )
  }
}
