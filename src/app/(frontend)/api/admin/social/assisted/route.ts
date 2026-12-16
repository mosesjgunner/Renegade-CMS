import config from '@payload-config'
import { getPayload } from 'payload'
import {
  checkOperatorRecordAccess,
  resolveOperatorGrantContext,
} from '@/modules/operations/operator-grants'
import { redactSocialAccountRelations } from '@/modules/social/account-view'
import { logSocialError } from '@/modules/social/security'
import { credentialsForSocialAccount } from '@/modules/social/provider-runtime'
import { estimateXApiCost, pricingFreshness } from '@/modules/social/assisted-transport'
import {
  WEEKLY_SLOT_PRESETS,
  assignWeeklySlots,
  assistedFeesAvoided,
  assistedOutcomeSummary,
  buildBatchExportManifest,
  captureWorkItem,
  createSavedQuery,
  openSavedQuery,
  planAssistedReminders,
  prepareAssistedHandoff,
  previewTransportChange,
  previewWeeklySlotAssignment,
  recordAssistedAction,
  reserveDirectSpend,
  routeForAccount,
  sessionCursor,
  settleDirectSpend,
  updateWorkItem,
  weeklyBuckets,
  type AssistedRecordAction,
  type BucketItem,
  type SlotAssignment,
} from '@/modules/social/assisted-workbench'

/**
 * SOI-13A — assisted workbench API.
 *
 * Every action is an operator action: site access is checked per
 * record through the operator grants, exactly like the social worker
 * route. Nothing here calls a provider API; the assisted journey is
 * preparation, operator-performed handoff and operator-reported
 * recording. Direct-api spend reservation is bookkeeping for the
 * opt-in direct path — it never dispatches.
 */

async function context(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth.user)
  return { payload, auth, grant, authorized: grant.authorized }
}

const idOf = (value: unknown): string => String((value as { id?: unknown })?.id ?? value ?? '')

export async function GET(request: Request) {
  const { payload, grant, authorized } = await context(request)
  if (!authorized) return Response.json({ error: 'Unauthorized.' }, { status: 403 })
  const siteScope = grant.isGlobalOwner ? null : grant.authorizedSiteIds
  const accounts = await payload.find({
    collection: 'social-accounts',
    where: {
      and: [{ network: { equals: 'x' } }, ...(siteScope ? [{ site: { in: siteScope } }] : [])],
    },
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  const accountIds = accounts.docs.map((doc) => String(doc.id))
  const queues = accountIds.length
    ? await payload.find({
        collection: 'social-queue-items',
        where: {
          and: [
            { account: { in: accountIds } },
            { status: { in: ['manual-handoff', 'published'] } },
          ],
        },
        sort: '-updatedAt',
        limit: 100,
        depth: 1,
        overrideAccess: true,
      })
    : { docs: [] as never[] }
  const workItems = await payload.find({
    collection: 'social-work-items',
    where: siteScope ? { site: { in: siteScope } } : {},
    sort: '-updatedAt',
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const savedQueries = await payload.find({
    collection: 'social-saved-queries',
    where: siteScope ? { site: { in: siteScope } } : {},
    sort: '-updatedAt',
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const summary = await assistedOutcomeSummary(payload, { accountIds })
  // SOI-13A-U2/U4/U5: weekly views, session cursor, reminder plan and
  // pricing transparency are derived from durable queue state.
  const assistedOf = (doc: (typeof queues.docs)[number]) =>
    doc.assisted as {
      state?: string
      reportedScheduleFor?: string | null
      package?: { destinationUrl?: string | null } | null
    } | null
  const bucketItems: BucketItem[] = queues.docs.map((doc) => ({
    id: String(doc.id),
    state: (assistedOf(doc)?.state ?? null) as BucketItem['state'],
    requestedTime: doc.scheduledFor ? new Date(doc.scheduledFor as string).toISOString() : null,
    reportedScheduleFor: assistedOf(doc)?.reportedScheduleFor ?? null,
  }))
  const zone = String(queues.docs[0]?.timeZone ?? 'UTC')
  const now = new Date()
  const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now)
  const todayStart = new Date(`${todayDate}T00:00:00Z`)
  const weekly = weeklyBuckets(bucketItems, {
    now,
    todayStart,
    weekEnd: new Date(todayStart.getTime() + 7 * 86_400_000),
  })
  const cursor = sessionCursor(bucketItems)
  const reminders = planAssistedReminders(bucketItems, {
    now,
    timeZone: zone,
    optIn: new URL(request.url).searchParams.get('reminders') === '1',
  })
  const feesAvoided = assistedFeesAvoided({
    posts: queues.docs
      .map((doc) => assistedOf(doc)?.package)
      .filter(Boolean)
      .map((pkg) => ({ hasUrl: Boolean(pkg!.destinationUrl) })),
  })
  return Response.json({
    success: true,
    accounts: redactSocialAccountRelations(
      accounts.docs.map((doc) => ({
        id: String(doc.id),
        displayName: doc.displayName,
        network: doc.network,
        site: idOf(doc.site),
        capabilityState: doc.capabilityState,
        credentialHealth: doc.credentialHealth,
        deliveryTransport: doc.deliveryTransport ?? 'assisted',
        transportBudget: doc.transportBudget ?? null,
        directConsentAt: doc.directConsentAt ?? null,
      })),
    ),
    queueItems: redactSocialAccountRelations(
      queues.docs.map((doc) => ({
        id: String(doc.id),
        status: doc.status,
        scheduledFor: doc.scheduledFor,
        timeZone: doc.timeZone,
        updatedAt: doc.updatedAt,
        account: idOf(doc.account),
        variant: idOf(doc.variant),
        handoff: doc.handoff ?? null,
        assisted: doc.assisted ?? null,
      })),
    ),
    workItems: workItems.docs,
    savedQueries: savedQueries.docs,
    summary,
    weekly,
    cursor,
    reminders,
    feesAvoided,
    pricing: pricingFreshness(),
    slotPresets: WEEKLY_SLOT_PRESETS,
  })
}

type Body = {
  action?: string
  queueItemId?: string
  recordAction?: AssistedRecordAction
  remoteUrl?: string
  reportedScheduleFor?: string
  note?: string
  siteId?: string
  source?: string
  accountId?: string
  kind?: 'captured-post' | 'reply-task'
  dedupeSuffix?: string
  itemId?: string
  status?: string
  assigneeId?: string | null
  priority?: string
  snoozedUntil?: string | null
  replyDraft?: string
  operatorNote?: string
  campaignId?: string | null
  label?: string
  queryKind?: string
  query?: string
  cadence?: string
  operatorNotes?: string
  queryId?: string
  latest?: boolean
  transport?: 'assisted' | 'direct-api' | 'managed-api'
  monthlyCapUsd?: number | null
  emergencyStop?: boolean
  grantConsent?: boolean
  routeAction?: 'publish' | 'read-replies'
  hasUrl?: boolean
  override?: 'assisted' | 'direct-api' | 'managed-api'
  intentKey?: string
  actionCategory?: 'post' | 'link-post' | 'read' | 'search' | 'other'
  actualUsd?: number
  settleStatus?: 'settled' | 'unknown' | 'waived'
  expectedUpdatedAt?: string
  confirm?: boolean
  presetId?: string
  weekStart?: string
  timeZone?: string
  queueItemIds?: string[]
  assignments?: SlotAssignment[]
}

export async function POST(request: Request) {
  const { payload, auth, grant, authorized } = await context(request)
  if (!authorized) return Response.json({ error: 'Unauthorized.' }, { status: 403 })
  const body = (await request.json().catch(() => ({}))) as Body
  const action = body.action ?? ''
  const actorId = String(auth.user?.id ?? '')
  if (!actorId) return Response.json({ error: 'Unauthorized.' }, { status: 403 })

  const siteAllowed = (siteId?: string) =>
    grant.isGlobalOwner || (siteId ? grant.authorizedSiteIds.includes(siteId) : false)
  const recordAllowed = async (
    collection:
      | 'social-queue-items'
      | 'social-accounts'
      | 'social-work-items'
      | 'social-saved-queries',
    recordId: string,
  ) => checkOperatorRecordAccess(payload, auth.user, collection, recordId)

  try {
    switch (action) {
      case 'prepare': {
        if (!body.queueItemId)
          return Response.json({ error: 'queueItemId is required.' }, { status: 400 })
        if (
          !(await recordAllowed('social-queue-items', body.queueItemId)) ||
          !(await checkOperatorRecordAccess(
            payload,
            auth.user,
            'social-queue-items',
            body.queueItemId,
            'variant.draft.site',
          ))
        )
          return Response.json({ error: 'Queue item site access denied.' }, { status: 403 })
        const result = await prepareAssistedHandoff(payload, {
          queueItemId: body.queueItemId,
          actorId,
        })
        return Response.json({ success: true, action, ...result })
      }
      case 'record': {
        if (!body.queueItemId || !body.recordAction)
          return Response.json(
            { error: 'queueItemId and recordAction are required.' },
            { status: 400 },
          )
        if (
          !(await recordAllowed('social-queue-items', body.queueItemId)) ||
          !(await checkOperatorRecordAccess(
            payload,
            auth.user,
            'social-queue-items',
            body.queueItemId,
            'variant.draft.site',
          ))
        )
          return Response.json({ error: 'Queue item site access denied.' }, { status: 403 })
        const result = await recordAssistedAction(payload, {
          queueItemId: body.queueItemId,
          actorId,
          action: body.recordAction,
          remoteUrl: body.remoteUrl,
          reportedScheduleFor: body.reportedScheduleFor,
          note: body.note,
          expectedUpdatedAt: body.expectedUpdatedAt,
        })
        return Response.json({ success: true, action, ...result })
      }
      case 'preview-transport': {
        if (!body.accountId)
          return Response.json({ error: 'accountId is required.' }, { status: 400 })
        if (!(await recordAllowed('social-accounts', body.accountId)))
          return Response.json({ error: 'Account site access denied.' }, { status: 403 })
        const preview = await previewTransportChange(payload, { accountId: body.accountId })
        return Response.json({ success: true, action, preview })
      }
      case 'preview-slots': {
        const preset =
          WEEKLY_SLOT_PRESETS.find((row) => row.id === body.presetId) ?? WEEKLY_SLOT_PRESETS[0]
        if (!body.queueItemIds?.length || !body.weekStart)
          return Response.json(
            { error: 'queueItemIds and weekStart are required.' },
            { status: 400 },
          )
        const assignments = previewWeeklySlotAssignment({
          queueItemIds: body.queueItemIds,
          preset,
          weekStart: body.weekStart,
          timeZone: body.timeZone ?? 'UTC',
        })
        return Response.json({ success: true, action, assignments })
      }
      case 'assign-slots': {
        if (!body.assignments?.length)
          return Response.json({ error: 'assignments are required.' }, { status: 400 })
        for (const assignment of body.assignments) {
          if (!(await recordAllowed('social-queue-items', assignment.queueItemId)))
            return Response.json({ error: 'Queue item site access denied.' }, { status: 403 })
        }
        const first = await payload.findByID({
          collection: 'social-queue-items',
          id: body.assignments[0].queueItemId,
          depth: 1,
          overrideAccess: true,
        })
        const firstAccount = (first as { account?: { site?: unknown } }).account
        const result = await assignWeeklySlots(payload, {
          siteId: idOf(firstAccount?.site),
          assignments: body.assignments,
        })
        return Response.json({ success: true, action, ...result })
      }
      case 'export-manifest': {
        if (!body.queueItemIds?.length)
          return Response.json({ error: 'queueItemIds are required.' }, { status: 400 })
        const entries: Parameters<typeof buildBatchExportManifest>[0][number][] = []
        const skipped: string[] = []
        for (const queueItemId of body.queueItemIds) {
          if (!(await recordAllowed('social-queue-items', queueItemId)))
            return Response.json({ error: 'Queue item site access denied.' }, { status: 403 })
          const queue = await payload.findByID({
            collection: 'social-queue-items',
            id: queueItemId,
            depth: 1,
            overrideAccess: true,
          })
          const pkg = (queue as { assisted?: { package?: unknown } }).assisted?.package as
            | Parameters<typeof buildBatchExportManifest>[0][number]['pkg']
            | undefined
          if (!pkg) {
            skipped.push(queueItemId)
            continue
          }
          const account = (queue as { account?: { externalAccountId?: string } }).account
          entries.push({
            queueItemId,
            intendedHandle: account?.externalAccountId ?? null,
            requestedTime: queue.scheduledFor
              ? new Date(queue.scheduledFor as string).toISOString()
              : null,
            timeZone: String(queue.timeZone ?? 'UTC'),
            pkg,
          })
        }
        return Response.json({
          success: true,
          action,
          manifest: buildBatchExportManifest(entries),
          skipped,
        })
      }
      case 'capture': {
        if (!body.siteId || !siteAllowed(body.siteId))
          return Response.json({ error: 'Site access denied.' }, { status: 403 })
        if (!body.source)
          return Response.json({ error: 'A post URL is required.' }, { status: 400 })
        const result = await captureWorkItem(payload, {
          siteId: body.siteId,
          actorId,
          source: body.source,
          accountId: body.accountId,
          kind: body.kind,
          note: body.note,
          dedupeSuffix: body.dedupeSuffix,
        })
        return Response.json({ success: true, action, created: result.created, item: result.item })
      }
      case 'work-item': {
        if (!body.itemId) return Response.json({ error: 'itemId is required.' }, { status: 400 })
        if (!(await recordAllowed('social-work-items', body.itemId)))
          return Response.json({ error: 'Work item site access denied.' }, { status: 403 })
        const item = await updateWorkItem(payload, {
          itemId: body.itemId,
          actorId,
          status: body.status,
          assigneeId: body.assigneeId,
          priority: body.priority,
          snoozedUntil: body.snoozedUntil,
          replyDraft: body.replyDraft,
          operatorNote: body.operatorNote,
          campaignId: body.campaignId,
        })
        return Response.json({ success: true, action, item })
      }
      case 'save-query': {
        if (!body.siteId || !siteAllowed(body.siteId))
          return Response.json({ error: 'Site access denied.' }, { status: 403 })
        if (!body.label || !body.query)
          return Response.json({ error: 'label and query are required.' }, { status: 400 })
        const saved = await createSavedQuery(payload, {
          siteId: body.siteId,
          actorId,
          label: body.label,
          kind: (
            ['mentions', 'account-replies', 'brand-phrase', 'topic', 'list', 'profile'] as const
          ).includes(body.queryKind as never)
            ? (body.queryKind as
                | 'mentions'
                | 'account-replies'
                | 'brand-phrase'
                | 'topic'
                | 'list'
                | 'profile')
            : 'brand-phrase',
          query: body.query,
          accountId: body.accountId,
          cadence: body.cadence,
          operatorNotes: body.operatorNotes,
        })
        return Response.json({ success: true, action, saved })
      }
      case 'open-query': {
        if (!body.queryId) return Response.json({ error: 'queryId is required.' }, { status: 400 })
        if (!(await recordAllowed('social-saved-queries', body.queryId)))
          return Response.json({ error: 'Saved query site access denied.' }, { status: 403 })
        const result = await openSavedQuery(payload, { queryId: body.queryId, latest: body.latest })
        return Response.json({ success: true, action, ...result })
      }
      case 'set-transport': {
        if (!body.accountId)
          return Response.json({ error: 'accountId is required.' }, { status: 400 })
        if (!(await recordAllowed('social-accounts', body.accountId)))
          return Response.json({ error: 'Account site access denied.' }, { status: 403 })
        // U1/U07: a transport change shows affected unsent items and
        // requires explicit confirmation when in-flight/unknown or
        // externally scheduled items exist; those items are never
        // blindly rerouted — the change governs future dispatch only.
        if (body.transport) {
          const preview = await previewTransportChange(payload, { accountId: body.accountId })
          if (preview.requiresConfirmation && !body.confirm)
            return Response.json(
              {
                error:
                  'This account has in-flight or externally scheduled items. Review the preview and confirm to change the transport for future dispatch only.',
                preview,
              },
              { status: 409 },
            )
        }
        const account = await payload.findByID({
          collection: 'social-accounts',
          id: body.accountId,
          depth: 0,
          overrideAccess: true,
        })
        const budget = {
          ...((account.transportBudget as Record<string, unknown> | null) ?? {}),
          ...(body.monthlyCapUsd !== undefined ? { monthlyCapUsd: body.monthlyCapUsd } : {}),
          ...(body.emergencyStop !== undefined ? { emergencyStop: body.emergencyStop } : {}),
        }
        const updated = await payload.update({
          collection: 'social-accounts',
          id: body.accountId,
          data: {
            ...(body.transport ? { deliveryTransport: body.transport } : {}),
            transportBudget: budget,
            ...(body.grantConsent
              ? { directConsentAt: new Date().toISOString(), directConsentBy: actorId }
              : {}),
          },
          overrideAccess: true,
        })
        return Response.json({
          success: true,
          action,
          account: {
            id: String(updated.id),
            deliveryTransport: updated.deliveryTransport,
            transportBudget: updated.transportBudget,
            directConsentAt: updated.directConsentAt,
          },
        })
      }
      case 'route': {
        if (!body.accountId)
          return Response.json({ error: 'accountId is required.' }, { status: 400 })
        if (!(await recordAllowed('social-accounts', body.accountId)))
          return Response.json({ error: 'Account site access denied.' }, { status: 403 })
        const account = await payload.findByID({
          collection: 'social-accounts',
          id: body.accountId,
          depth: 0,
          overrideAccess: true,
        })
        const credentials = credentialsForSocialAccount(account.connectionReference)
        const route = await routeForAccount(payload, {
          accountId: body.accountId,
          action: body.routeAction === 'read-replies' ? 'read-replies' : 'publish',
          override: body.override,
          hasUrl: body.hasUrl,
          connectionEarnedLive:
            ['healthy', 'expiring'].includes(String(account.credentialHealth ?? '')) &&
            Boolean(credentials && Object.keys(credentials).length),
        })
        return Response.json({ success: true, action, route })
      }
      case 'reserve-spend': {
        if (!body.accountId || !body.intentKey)
          return Response.json({ error: 'accountId and intentKey are required.' }, { status: 400 })
        if (!(await recordAllowed('social-accounts', body.accountId)))
          return Response.json({ error: 'Account site access denied.' }, { status: 403 })
        const account = await payload.findByID({
          collection: 'social-accounts',
          id: body.accountId,
          depth: 0,
          overrideAccess: true,
        })
        const category = body.actionCategory ?? (body.hasUrl ? 'link-post' : 'post')
        const estimate = estimateXApiCost({
          action: category === 'read' || category === 'search' ? 'read' : 'post',
          hasUrl: category === 'link-post',
        })
        const result = await reserveDirectSpend(payload, {
          siteId: idOf(account.site),
          accountId: body.accountId,
          intentKey: body.intentKey,
          actionCategory: category,
          estimate,
        })
        return Response.json({ success: true, action, created: result.created, row: result.row })
      }
      case 'settle-spend': {
        if (!body.intentKey || !body.settleStatus)
          return Response.json(
            { error: 'intentKey and settleStatus are required.' },
            { status: 400 },
          )
        const existing = await payload.find({
          collection: 'social-api-spend',
          where: { intentKey: { equals: body.intentKey } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        if (!existing.docs.length)
          return Response.json(
            { error: 'No spend reservation exists for this intent key.' },
            { status: 404 },
          )
        if (!siteAllowed(idOf(existing.docs[0].site)))
          return Response.json({ error: 'Spend record site access denied.' }, { status: 403 })
        const row = await settleDirectSpend(payload, {
          intentKey: body.intentKey,
          actualUsd: body.actualUsd,
          status: body.settleStatus,
        })
        return Response.json({ success: true, action, row })
      }
      default:
        return Response.json({ error: 'Unsupported assisted action.' }, { status: 400 })
    }
  } catch (error) {
    logSocialError('assisted workbench action failed', error)
    return Response.json(
      { error: error instanceof Error ? error.message : 'Assisted action failed.' },
      { status: 400 },
    )
  }
}
