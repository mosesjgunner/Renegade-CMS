import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  approvalBindingCurrent,
  localDateKey,
  localTimeLabel,
  moveSocialQueueItem,
  nextQueueSlot,
  parseQueueSlotConfig,
  pauseSocialQueueScope,
  resumeSocialQueueScope,
  scheduleApprovedVariant,
  type QueueScope,
} from '@/modules/social/publishing'

const idOf = (val: unknown): string => {
  if (typeof val === 'object' && val !== null && 'id' in val) {
    return String((val as { id: unknown }).id)
  }
  return String(val ?? '')
}

type Payload = Awaited<ReturnType<typeof getPayload>>

async function teamFeaturesEnabled(payload: Payload, siteId: string): Promise<boolean> {
  const found = await payload.find({
    collection: 'social-inbox-settings' as never,
    where: { site: { equals: siteId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return Boolean((found.docs as any[])[0]?.teamFeaturesEnabled)
}

async function siteAccounts(payload: Payload, siteId: string): Promise<any[]> {
  const found = await payload.find({
    collection: 'social-accounts' as never,
    where: { site: { equals: siteId } },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs as any[]
}

/**
 * GET /api/admin/social/publishing
 * SOI-06 read surfaces:
 * - view=settings: the site's team-mode flag (furniture gating).
 * - view=calendar: pending + recent queue items for the site,
 *   grouped by local day in each item's own timezone.
 * - view=portfolio: agency read view across every site the
 *   operator holds a verified grant for — authorized sites only,
 *   counts and next items, no cross-site content search.
 * - view=comments: revision comments on one draft.
 * - view=groups: the site's composer account groups.
 */
export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const view = searchParams.get('view') || 'calendar'
    const cookieHeader = request.headers.get('cookie') || ''
    const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
    const siteId = searchParams.get('siteId') || (match ? match[1].trim() : undefined) || undefined

    const requireSite = (): string | null => {
      if (!siteId) return null
      if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) return null
      return siteId
    }

    if (view === 'portfolio') {
      const sites = grant.isGlobalOwner
        ? ((
            await payload.find({
              collection: 'sites' as never,
              limit: 50,
              depth: 0,
              overrideAccess: true,
            })
          ).docs as any[])
        : (
            await Promise.all(
              grant.authorizedSiteIds.map((id) =>
                payload
                  .findByID({ collection: 'sites' as never, id, depth: 0, overrideAccess: true })
                  .catch(() => null),
              ),
            )
          ).filter(Boolean)
      const now = Date.now()
      const weekAhead = new Date(now + 7 * 86_400_000).toISOString()
      const portfolio: any[] = []
      for (const site of sites as any[]) {
        const accounts = await siteAccounts(payload, String(site.id))
        const accountIds = accounts.map((a) => String(a.id))
        let upcoming: any[] = []
        let pausedCount = 0
        if (accountIds.length) {
          const pending = await payload.find({
            collection: 'social-queue-items' as never,
            where: {
              and: [
                { account: { in: accountIds } },
                { status: { in: ['scheduled', 'queued', 'paused'] } },
              ],
            },
            sort: 'scheduledFor',
            limit: 500,
            depth: 0,
            overrideAccess: true,
          })
          const docs = pending.docs as any[]
          pausedCount = docs.filter((d) => d.status === 'paused').length
          upcoming = docs
            .filter(
              (d) =>
                d.status !== 'paused' &&
                Date.parse(d.scheduledFor) >= now &&
                Date.parse(d.scheduledFor) <= Date.parse(weekAhead),
            )
            .slice(0, 5)
        }
        const review = await payload.find({
          collection: 'social-drafts' as never,
          where: {
            and: [{ site: { equals: String(site.id) } }, { status: { equals: 'review' } }],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        portfolio.push({
          siteId: String(site.id),
          siteTitle: String(site.title || site.name || site.id),
          accountCount: accounts.length,
          upcomingCount: upcoming.length,
          pausedCount,
          draftsInReview: (review as any).totalDocs ?? review.docs.length,
          teamFeaturesEnabled: await teamFeaturesEnabled(payload, String(site.id)),
          next: upcoming.map((item) => ({
            queueItemId: String(item.id),
            scheduledFor: item.scheduledFor,
            timeZone: item.timeZone,
            localTime: localTimeLabel(String(item.scheduledFor), String(item.timeZone || 'UTC')),
            status: item.status,
            accountId: idOf(item.account),
          })),
        })
      }
      return NextResponse.json({ portfolio })
    }

    if (view === 'comments') {
      const draftId = searchParams.get('draftId')
      if (!draftId) {
        return NextResponse.json({ error: 'draftId is required.' }, { status: 400 })
      }
      const draft = (await payload
        .findByID({
          collection: 'social-drafts' as never,
          id: draftId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)) as any
      if (!draft) return NextResponse.json({ error: 'Draft not found.' }, { status: 404 })
      const draftSite = idOf(draft.site)
      if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(draftSite)) {
        return NextResponse.json(
          { error: 'Forbidden. Draft belongs to another site.' },
          { status: 403 },
        )
      }
      const comments = await payload.find({
        collection: 'social-review-comments' as never,
        where: { draft: { equals: draftId } },
        sort: 'createdAt',
        limit: 200,
        depth: 1,
        overrideAccess: true,
      })
      return NextResponse.json({ comments: comments.docs })
    }

    const effectiveSiteId = requireSite()
    if (!effectiveSiteId) {
      return NextResponse.json(
        { error: 'A site you operate is required for this view.' },
        { status: 403 },
      )
    }

    if (view === 'settings') {
      return NextResponse.json({
        siteId: effectiveSiteId,
        teamFeaturesEnabled: await teamFeaturesEnabled(payload, effectiveSiteId),
      })
    }

    if (view === 'groups') {
      const groups = await payload.find({
        collection: 'social-account-groups' as never,
        where: { site: { equals: effectiveSiteId } },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      })
      return NextResponse.json({
        groups: (groups.docs as any[]).map((group) => ({
          id: String(group.id),
          label: group.label,
          accountIds: ((group.accounts as any[]) || []).map((a) => idOf(a)),
        })),
      })
    }

    // view=calendar (default)
    const from = searchParams.get('from') || new Date(Date.now() - 86_400_000).toISOString()
    const to = searchParams.get('to') || new Date(Date.now() + 30 * 86_400_000).toISOString()
    const accounts = await siteAccounts(payload, effectiveSiteId)
    const accountById = new Map(accounts.map((a) => [String(a.id), a]))
    const accountIds = accounts.map((a) => String(a.id))
    if (!accountIds.length) {
      return NextResponse.json({ siteId: effectiveSiteId, days: [], items: [] })
    }
    const found = await payload.find({
      collection: 'social-queue-items' as never,
      where: {
        and: [
          { account: { in: accountIds } },
          { scheduledFor: { greater_than_equal: from } },
          { scheduledFor: { less_than_equal: to } },
        ],
      },
      sort: 'scheduledFor',
      limit: 500,
      depth: 1,
      overrideAccess: true,
    })
    const items = (found.docs as any[]).map((item) => {
      const account = accountById.get(idOf(item.account))
      const variant = typeof item.variant === 'object' ? item.variant : null
      const timeZone = String(item.timeZone || 'UTC')
      return {
        id: String(item.id),
        scheduledFor: item.scheduledFor,
        timeZone,
        localDate: localDateKey(String(item.scheduledFor), timeZone),
        localTime: localTimeLabel(String(item.scheduledFor), timeZone),
        status: item.status,
        accountId: idOf(item.account),
        accountLabel: account?.displayName || account?.externalAccountId || idOf(item.account),
        network: account?.network || variant?.network || '',
        variantId: variant ? String(variant.id) : idOf(item.variant),
        draftId: variant ? idOf(variant.draft) : '',
        recurrenceSeriesKey: item.recurrenceSeriesKey || null,
        recurrenceOccurrence: item.recurrenceOccurrence ?? null,
      }
    })
    const days = new Map<string, any[]>()
    for (const item of items) {
      const list = days.get(item.localDate) ?? []
      list.push(item)
      days.set(item.localDate, list)
    }
    // Items are plain projections (labels and ids only) — no account
    // document, and therefore no credential material, ever leaves
    // in this view (SOC-SEC-1).
    return NextResponse.json({
      siteId: effectiveSiteId,
      items,
      days: [...days.entries()].map(([date, dayItems]) => ({ date, items: dayItems })),
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Publishing view failed.' },
      { status: 500 },
    )
  }
}

/**
 * POST /api/admin/social/publishing
 * SOI-06 actions: move-item, pause-scope, resume-scope,
 * add-comment, save-group, delete-group, schedule-next-slot.
 * Every action re-checks the operator grant against the site the
 * target belongs to; nothing here reroutes work between accounts.
 */
export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const body = (await request.json()) as {
      action: string
      siteId?: string
      queueItemId?: string
      scheduledFor?: string
      kind?: QueueScope['kind']
      accountId?: string
      campaignId?: string
      seriesKey?: string
      draftId?: string
      variantId?: string
      commentBody?: string
      groupId?: string
      label?: string
      accountIds?: string[]
    }
    const cookieHeader = request.headers.get('cookie') || ''
    const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
    const bodySiteId =
      body.siteId || (match ? match[1].trim() : undefined) || grant.authorizedSiteIds[0]

    const forbiddenForSite = (siteId: string) =>
      !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)

    if (body.action === 'move-item') {
      if (!body.queueItemId || !body.scheduledFor) {
        return NextResponse.json(
          { error: 'queueItemId and scheduledFor are required.' },
          { status: 400 },
        )
      }
      const item: any = await payload
        .findByID({
          collection: 'social-queue-items' as never,
          id: body.queueItemId,
          depth: 1,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!item) return NextResponse.json({ error: 'Queue item not found.' }, { status: 404 })
      const account = typeof item.account === 'object' ? item.account : null
      const itemSite = account ? idOf(account.site) : ''
      if (!itemSite || forbiddenForSite(itemSite)) {
        return NextResponse.json(
          { error: 'Forbidden. Queue item belongs to another site.' },
          { status: 403 },
        )
      }
      if (Date.parse(body.scheduledFor) <= Date.now()) {
        return NextResponse.json({ error: 'Choose a future date and time.' }, { status: 400 })
      }
      const result = await moveSocialQueueItem(payload, {
        queueItemId: body.queueItemId,
        scheduledFor: new Date(body.scheduledFor).toISOString(),
      })
      return NextResponse.json({ success: true, item: result.item, warnings: result.warnings })
    }

    if (body.action === 'pause-scope' || body.action === 'resume-scope') {
      if (!bodySiteId || forbiddenForSite(bodySiteId)) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator rights on this site.' },
          { status: 403 },
        )
      }
      const kind = body.kind || 'site'
      if (!['site', 'account', 'campaign', 'series'].includes(kind)) {
        return NextResponse.json({ error: `Unknown scope kind: ${kind}` }, { status: 400 })
      }
      if (kind === 'account' && body.accountId) {
        const account: any = await payload
          .findByID({
            collection: 'social-accounts' as never,
            id: body.accountId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!account || idOf(account.site) !== bodySiteId) {
          return NextResponse.json(
            { error: 'Account belongs to a different site.' },
            { status: 400 },
          )
        }
      }
      const scope: QueueScope = {
        siteId: bodySiteId,
        kind,
        accountId: body.accountId,
        campaignId: body.campaignId,
        seriesKey: body.seriesKey,
      }
      const result =
        body.action === 'pause-scope'
          ? await pauseSocialQueueScope(payload, scope)
          : await resumeSocialQueueScope(payload, scope)
      return NextResponse.json({ success: true, ...result })
    }

    if (body.action === 'add-comment') {
      if (!body.draftId || !body.commentBody?.trim()) {
        return NextResponse.json(
          { error: 'draftId and a comment body are required.' },
          { status: 400 },
        )
      }
      if (body.commentBody.length > 2000) {
        return NextResponse.json({ error: 'Keep comments under 2000 characters.' }, { status: 400 })
      }
      const draft: any = await payload
        .findByID({
          collection: 'social-drafts' as never,
          id: body.draftId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!draft) return NextResponse.json({ error: 'Draft not found.' }, { status: 404 })
      const draftSite = idOf(draft.site)
      if (forbiddenForSite(draftSite)) {
        return NextResponse.json(
          { error: 'Forbidden. Draft belongs to another site.' },
          { status: 403 },
        )
      }
      const comment = await payload.create({
        collection: 'social-review-comments' as never,
        data: {
          site: draftSite,
          draft: body.draftId,
          ...(body.variantId ? { variant: body.variantId } : {}),
          author: auth?.user?.id,
          body: body.commentBody.trim(),
        } as never,
        overrideAccess: true,
      })
      return NextResponse.json({ success: true, comment }, { status: 201 })
    }

    if (body.action === 'save-group') {
      if (!bodySiteId || forbiddenForSite(bodySiteId)) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator rights on this site.' },
          { status: 403 },
        )
      }
      if (!body.label?.trim()) {
        return NextResponse.json({ error: 'Group label is required.' }, { status: 400 })
      }
      const accountIds = [...new Set(body.accountIds || [])]
      for (const accountId of accountIds) {
        const account: any = await payload
          .findByID({
            collection: 'social-accounts' as never,
            id: accountId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!account || idOf(account.site) !== bodySiteId) {
          return NextResponse.json(
            { error: 'Every group account must belong to the group’s site.' },
            { status: 400 },
          )
        }
      }
      if (body.groupId) {
        const existing: any = await payload
          .findByID({
            collection: 'social-account-groups' as never,
            id: body.groupId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!existing || idOf(existing.site) !== bodySiteId) {
          return NextResponse.json({ error: 'Group not found on this site.' }, { status: 404 })
        }
        const updated = await payload.update({
          collection: 'social-account-groups' as never,
          id: body.groupId,
          data: { label: body.label.trim(), accounts: accountIds } as never,
          overrideAccess: true,
        })
        return NextResponse.json({ success: true, group: updated })
      }
      const created = await payload.create({
        collection: 'social-account-groups' as never,
        data: {
          site: bodySiteId,
          label: body.label.trim(),
          accounts: accountIds,
        } as never,
        overrideAccess: true,
      })
      return NextResponse.json({ success: true, group: created }, { status: 201 })
    }

    if (body.action === 'delete-group') {
      if (!body.groupId) {
        return NextResponse.json({ error: 'groupId is required.' }, { status: 400 })
      }
      const existing: any = await payload
        .findByID({
          collection: 'social-account-groups' as never,
          id: body.groupId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!existing) return NextResponse.json({ error: 'Group not found.' }, { status: 404 })
      if (forbiddenForSite(idOf(existing.site))) {
        return NextResponse.json(
          { error: 'Forbidden. Group belongs to another site.' },
          { status: 403 },
        )
      }
      await payload.delete({
        collection: 'social-account-groups' as never,
        id: body.groupId,
        overrideAccess: true,
      })
      return NextResponse.json({ success: true })
    }

    if (body.action === 'schedule-next-slot') {
      const role = String(auth?.user?.role || '')
      if (!['owner', 'administrator'].includes(role) && !grant.isGlobalOwner) {
        return NextResponse.json(
          { error: 'Forbidden. Only owners or administrators can schedule social distribution.' },
          { status: 403 },
        )
      }
      if (!body.draftId) {
        return NextResponse.json({ error: 'draftId is required.' }, { status: 400 })
      }
      const draft: any = await payload
        .findByID({
          collection: 'social-drafts' as never,
          id: body.draftId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!draft) return NextResponse.json({ error: 'Draft not found.' }, { status: 404 })
      if (forbiddenForSite(idOf(draft.site))) {
        return NextResponse.json(
          { error: 'Forbidden. Draft belongs to another site.' },
          { status: 403 },
        )
      }
      if (draft.status !== 'approved') {
        return NextResponse.json(
          { error: 'Draft must be approved before it can be scheduled.' },
          { status: 400 },
        )
      }
      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        depth: 0,
        overrideAccess: true,
      })
      const results: any[] = []
      for (const variant of variants.docs as any[]) {
        if (variant.status !== 'approved') continue
        if (!approvalBindingCurrent(variant)) {
          results.push({
            variantId: String(variant.id),
            error: 'Target or placement changed after approval. Re-approve first.',
          })
          continue
        }
        const account: any = await payload.findByID({
          collection: 'social-accounts' as never,
          id: idOf(variant.account),
          depth: 0,
          overrideAccess: true,
        })
        const config = parseQueueSlotConfig(account?.queueSlots)
        if (!config) {
          results.push({
            variantId: String(variant.id),
            error: 'This account has no queue slots configured.',
          })
          continue
        }
        const pending = await payload.find({
          collection: 'social-queue-items' as never,
          where: {
            and: [
              { account: { equals: String(account.id) } },
              { status: { in: ['scheduled', 'queued', 'paused'] } },
            ],
          },
          limit: 500,
          depth: 0,
          overrideAccess: true,
        })
        const slot = nextQueueSlot(
          config,
          new Date().toISOString(),
          (pending.docs as any[]).map((doc) => String(doc.scheduledFor)),
        )
        if (!slot) {
          results.push({ variantId: String(variant.id), error: 'No free queue slot found.' })
          continue
        }
        const queueDoc = await scheduleApprovedVariant(payload, {
          draft,
          variant,
          scheduledFor: slot,
          timeZone: config.timeZone,
        })
        results.push({
          variantId: String(variant.id),
          queueItemId: String(queueDoc.id),
          scheduledFor: slot,
          timeZone: config.timeZone,
        })
      }
      if (results.some((r) => r.queueItemId)) {
        await payload.update({
          collection: 'social-drafts' as never,
          id: draft.id,
          data: { status: 'scheduled' } as never,
          overrideAccess: true,
        })
      }
      return NextResponse.json({ success: true, results })
    }

    return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Publishing action failed.' },
      { status: 500 },
    )
  }
}
