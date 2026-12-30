import { youtubeApprovedSettings, youtubeUploadSettings } from '@/modules/social/adapters/youtube'
import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { redactSocialAccountRelations } from '@/modules/social/account-view'
import { socialHash } from '@/modules/social/contracts'
import { approvalBindingCurrent, detectScheduleCollisions } from '@/modules/social/publishing'
import { getSocialAdapter } from '@/modules/social/worker'
import { JobsQueueAdmissionError, queueJobGuarded } from '@/modules/operations/job-admission'

const idOf = (val: unknown): string => {
  if (typeof val === 'object' && val !== null && 'id' in val) {
    return String((val as { id: unknown }).id)
  }
  return String(val ?? '')
}

type ReleaseScopedApproval = { releaseId: string; pinnedRevisionId: string }

/**
 * RC2-DEBT-17 (release-scoped approval exception): a source-linked draft
 * may be approved while its source content is unpublished when the draft
 * is pinned into a not-yet-executed release on the same site that also
 * pins the source article's approved revision — that release publishes
 * the article as part of its own execution, so requiring publication
 * before approval deadlocked the draft out of its own article's release.
 * The exception is scoped to that release's pinned revision; the
 * distribution executor still re-checks publication at execution time.
 */
async function findReleaseScopedApproval(
  payload: Awaited<ReturnType<typeof getPayload>>,
  siteId: string,
  draftId: string,
  sourceContentId: string,
): Promise<ReleaseScopedApproval | null> {
  const releases = await payload.find({
    collection: 'content-releases' as never,
    where: {
      and: [
        { site: { equals: siteId } },
        { status: { in: ['draft', 'in-review', 'approved', 'scheduled'] } },
      ],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  for (const release of releases.docs as any[]) {
    const artifacts = (release.artifacts ?? release.executionItems ?? []) as any[]
    const distributesDraft = artifacts.some(
      (item) =>
        String(item?.distributionDraftId ?? '') === draftId ||
        (item?.targetType === 'distribution' && String(item?.targetId ?? '') === draftId),
    )
    if (!distributesDraft) continue
    for (const item of artifacts) {
      if (item?.targetType !== 'article' || !item?.pinnedRevisionId) continue
      // Release article artifacts pin the article-family companion; the
      // draft's sourceContent is the underlying content document. Match
      // either the direct id or the companion's content link.
      let articleContentId = String(item.targetId ?? '')
      if (articleContentId !== sourceContentId) {
        const companion = (await payload
          .findByID({
            collection: 'article-family-content' as never,
            id: articleContentId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)) as any
        if (companion?.content) articleContentId = idOf(companion.content)
      }
      if (articleContentId === sourceContentId) {
        return {
          releaseId: String(release.id),
          pinnedRevisionId: String(item.pinnedRevisionId),
        }
      }
    }
  }
  return null
}

/**
 * GET /api/admin/social/drafts
 * Lists social drafts scoped by site and tenant permissions, or returns details of a single draft.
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
    const siteId = searchParams.get('siteId')
    const draftId = searchParams.get('draftId')
    const cookieHeader = request.headers.get('cookie') || ''
    const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
    const effectiveSiteId = siteId || (match ? match[1].trim() : undefined)

    if (
      effectiveSiteId &&
      !grant.isGlobalOwner &&
      !grant.authorizedSiteIds.includes(effectiveSiteId)
    ) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }

    if (draftId) {
      const draft = (await payload.findByID({
        collection: 'social-drafts' as never,
        id: draftId,
        depth: 1,
        overrideAccess: true,
      })) as any

      if (!draft) {
        return NextResponse.json({ error: 'Draft not found.' }, { status: 404 })
      }

      const draftSite = idOf(draft.site)
      if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(draftSite)) {
        return NextResponse.json(
          { error: 'Forbidden. Draft belongs to another site.' },
          { status: 403 },
        )
      }

      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draftId } },
        depth: 1,
        overrideAccess: true,
      })

      // Query queued items, external posts, and publish attempts for these variants
      const variantIds = (variants.docs as any[]).map((v) => v.id)
      const queueItems = variantIds.length
        ? await payload.find({
            collection: 'social-queue-items' as never,
            where: { variant: { in: variantIds } },
            depth: 1,
            overrideAccess: true,
          })
        : { docs: [] }

      const externalPosts = variantIds.length
        ? await payload.find({
            collection: 'external-posts' as never,
            where: { variant: { in: variantIds } },
            depth: 1,
            overrideAccess: true,
          })
        : { docs: [] }

      const publishAttempts = variantIds.length
        ? await payload.find({
            collection: 'social-publish-attempts' as never,
            where: { variant: { in: variantIds } },
            sort: '-createdAt',
            limit: 50,
            depth: 1,
            overrideAccess: true,
          })
        : { docs: [] }

      return NextResponse.json(
        // SOC-SEC-1 (Red F-1): variants and queue items are read at
        // depth 1, so their populated `account` relation is a full
        // social-account document — including the credential envelope.
        // Redact any embedded account before the payload leaves.
        redactSocialAccountRelations({
          draft,
          variants: variants.docs,
          queueItems: queueItems.docs,
          externalPosts: externalPosts.docs,
          publishAttempts: publishAttempts.docs,
        }),
      )
    }

    const where = effectiveSiteId
      ? { site: { equals: effectiveSiteId } }
      : grant.isGlobalOwner
        ? undefined
        : { site: { in: grant.authorizedSiteIds } }

    const drafts = await payload.find({
      collection: 'social-drafts' as never,
      where,
      limit: 50,
      sort: '-createdAt',
      depth: 1,
      overrideAccess: true,
    })

    return NextResponse.json({
      drafts: drafts.docs,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to query social drafts.' },
      { status: 500 },
    )
  }
}

/**
 * POST /api/admin/social/drafts
 * Supports:
 * - 'create-draft': creates a social-draft and its child variants with strict platform validation
 * - 'update-draft': updates copy/media of existing draft & variants, validates platform requirements
 * - 'submit-review': transitions draft to review
 * - 'approve': computes approvalHash per variant, sets status='approved' with operator attribution
 * - 'decline': moves draft to 'cancelled', denying unsent execution
 * - 'schedule': schedules approved variants in social-queue-items with release/calendar integration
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
      action: 'create-draft' | 'update-draft' | 'submit-review' | 'approve' | 'decline' | 'schedule'
      siteId?: string
      draftId?: string
      reviewedVersion?: string
      title?: string
      sourceContentId?: string
      sourceRevisionId?: string
      canonicalUrl?: string
      scheduledFor?: string
      recurrenceIntervalDays?: number
      recurrenceStopAt?: string
      recurrenceMaxOccurrences?: number
      timeZone?: string
      variants?: Array<{
        id?: string
        accountId: string
        network: string
        text: string
        label?: string
        linkUrl?: string
        attachments?: string[]
        youtubeUpload?: unknown
      }>
      reason?: string
    }

    const action = body.action || 'create-draft'
    if (
      Array.isArray(body.variants) &&
      body.variants.some(
        (variant) =>
          variant.youtubeUpload != null &&
          (variant.network !== 'youtube' || !youtubeUploadSettings(variant.youtubeUpload)),
      )
    ) {
      return NextResponse.json(
        {
          error:
            'YouTube upload settings require a destination channel, title, privacy, audience and compliance confirmation.',
        },
        { status: 400 },
      )
    }

    // ==========================================
    // ACTION: CREATE-DRAFT
    // ==========================================
    if (action === 'create-draft') {
      const cookieHeader = request.headers.get('cookie') || ''
      const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
      const siteId =
        body.siteId || (match ? match[1].trim() : undefined) || grant.authorizedSiteIds[0]
      if (!siteId) {
        return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
      }
      if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator rights on this site.' },
          { status: 403 },
        )
      }

      if (!body.title?.trim()) {
        return NextResponse.json({ error: 'Draft title is required.' }, { status: 400 })
      }

      if (!body.variants || !body.variants.length) {
        return NextResponse.json(
          { error: 'Draft must include at least one destination variant.' },
          { status: 400 },
        )
      }

      // If sourceContentId provided, verify it belongs to the same site and is published if publication opt-in
      let canonicalUrl = body.canonicalUrl || ''
      if (body.sourceContentId) {
        const sourceDoc = (await payload.findByID({
          collection: 'content',
          id: body.sourceContentId,
          depth: 0,
          overrideAccess: true,
        })) as any
        if (!sourceDoc) {
          return NextResponse.json({ error: 'Source content not found.' }, { status: 404 })
        }
        if (idOf(sourceDoc.site) !== siteId) {
          return NextResponse.json(
            { error: 'Source content belongs to a different site.' },
            { status: 400 },
          )
        }
        if (!canonicalUrl && sourceDoc.canonicalUrl) {
          canonicalUrl = sourceDoc.canonicalUrl
        }
        // SOI-06 (charter §8 / adopted pre-clear §3): members-only
        // or otherwise non-public source material can never be
        // scheduled publicly. The source-adapter enqueue path has
        // always enforced this; the manual composer path now does
        // too, at creation, before any draft row exists.
        if (sourceDoc.visibility && sourceDoc.visibility !== 'public') {
          return NextResponse.json(
            {
              error:
                'Source content is not public. Members-only material can never be scheduled to a public destination.',
            },
            { status: 400 },
          )
        }
      }

      // Pre-validate all variants with their destination adapter
      const validationErrors: string[] = []
      for (const v of body.variants) {
        const adapter = getSocialAdapter(v.network as any)
        const simVariant: any = {
          id: 'val-' + v.accountId,
          accountId: v.accountId,
          network: v.network,
          text: v.text || '',
          attachments: (v.attachments || []).map((attId) => ({
            mediaAssetId: attId,
            role: v.network === 'youtube' ? 'video' : 'image',
          })),
          ...youtubeApprovedSettings(v.network, v.youtubeUpload),
          status: 'draft',
          idempotencyKey: 'temp',
        }

        if (adapter.validatePost && (v.network !== 'youtube' || v.youtubeUpload)) {
          const report = adapter.validatePost(simVariant)
          if (!report.isValid) {
            for (const err of report.errors) {
              validationErrors.push(`${v.network.toUpperCase()}: ${err.message}`)
            }
          }
        }
      }

      if (validationErrors.length > 0) {
        return NextResponse.json(
          {
            error: `Variant validation failed: ${validationErrors.join('; ')}`,
            validationErrors,
          },
          { status: 400 },
        )
      }

      // TA-P1-1: every destination account must belong to the draft's site.
      // Caller-supplied accountIds were previously accepted unverified, so a
      // draft on one site could be bound to another site's social account.
      for (const v of body.variants) {
        const account = (await payload
          .findByID({
            collection: 'social-accounts' as never,
            id: v.accountId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)) as any
        if (!account || idOf(account.site) !== siteId) {
          return NextResponse.json(
            { error: 'Variant account belongs to a different site.' },
            { status: 400 },
          )
        }
      }

      // Create SocialDraft
      const createdDraft = (await payload.create({
        collection: 'social-drafts' as never,
        data: {
          site: siteId,
          title: body.title.trim(),
          sourceContent: body.sourceContentId || undefined,
          sourceRevision: body.sourceRevisionId || undefined,
          canonicalUrl: canonicalUrl || undefined,
          status: 'draft',
          requiresReview: true,
          createdBy: auth?.user?.id || undefined,
        } as never,
        overrideAccess: true,
      })) as any

      // Create SocialNetworkVariants
      const createdVariants: any[] = []
      for (const v of body.variants) {
        const key = `draft:${createdDraft.id}:${v.accountId}:${Date.now()}`
        const vDoc = await payload.create({
          collection: 'social-network-variants' as never,
          data: {
            draft: createdDraft.id,
            account: v.accountId,
            label: v.label || `${v.network} variant`,
            network: v.network,
            text: v.text,
            linkUrl: v.linkUrl || canonicalUrl || undefined,
            attachments: v.attachments || [],
            ...(v.youtubeUpload !== undefined && v.network === 'youtube'
              ? { youtubeUpload: youtubeUploadSettings(v.youtubeUpload) }
              : {}),
            status: 'draft',
            idempotencyKey: key,
          } as never,
          overrideAccess: true,
        })
        createdVariants.push(vDoc)
      }

      return NextResponse.json(
        {
          success: true,
          draft: createdDraft,
          variants: createdVariants,
        },
        { status: 201 },
      )
    }

    // ==========================================
    // For all other actions, draftId is required
    // ==========================================
    if (!body.draftId) {
      return NextResponse.json({ error: 'draftId is required.' }, { status: 400 })
    }

    const draft = (await payload.findByID({
      collection: 'social-drafts' as never,
      id: body.draftId,
      depth: 1,
      overrideAccess: true,
    })) as any

    if (!draft) {
      return NextResponse.json({ error: 'Draft not found.' }, { status: 404 })
    }

    const draftSite = idOf(draft.site)
    if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(draftSite)) {
      return NextResponse.json(
        { error: 'Forbidden. Draft belongs to another site.' },
        { status: 403 },
      )
    }

    // ==========================================
    // ACTION: UPDATE-DRAFT
    // ==========================================
    if (action === 'update-draft') {
      if (['published', 'partially-published', 'publishing'].includes(draft.status)) {
        return NextResponse.json(
          { error: 'Cannot update draft that is already executing or published.' },
          { status: 409 },
        )
      }

      const updateData: any = {}
      if (body.title?.trim()) updateData.title = body.title.trim()
      if (body.canonicalUrl !== undefined) updateData.canonicalUrl = body.canonicalUrl

      // If updating variants
      if (body.variants && body.variants.length > 0) {
        const validationErrors: string[] = []
        for (const v of body.variants) {
          const adapter = getSocialAdapter(v.network as any)
          const simVariant: any = {
            id: v.id || 'val-' + v.accountId,
            accountId: v.accountId,
            network: v.network,
            text: v.text || '',
            attachments: (v.attachments || []).map((attId) => ({
              mediaAssetId: attId,
              role: v.network === 'youtube' ? 'video' : 'image',
            })),
            ...youtubeApprovedSettings(v.network, v.youtubeUpload),
            status: 'draft',
            idempotencyKey: 'temp',
          }

          if (adapter.validatePost && (v.network !== 'youtube' || v.youtubeUpload)) {
            const report = adapter.validatePost(simVariant)
            if (!report.isValid) {
              for (const err of report.errors) {
                validationErrors.push(`${v.network.toUpperCase()}: ${err.message}`)
              }
            }
          }
        }

        if (validationErrors.length > 0) {
          return NextResponse.json(
            {
              error: `Variant validation failed: ${validationErrors.join('; ')}`,
              validationErrors,
            },
            { status: 400 },
          )
        }

        // TA-P1-1: bind every variant mutation to this draft and this site
        // before applying any of them. Caller-supplied variant ids are
        // loaded and must belong to this (already site-checked) draft;
        // brand-new variants must name an account of the draft's own site.
        // Previously a variant id from another tenant's draft could be
        // overwritten — including its approval state — through this action.
        for (const v of body.variants) {
          if (v.id) {
            const existingVariant = (await payload
              .findByID({
                collection: 'social-network-variants' as never,
                id: v.id,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)) as any
            if (!existingVariant || idOf(existingVariant.draft) !== String(draft.id)) {
              return NextResponse.json(
                { error: 'Forbidden. Variant belongs to another draft.' },
                { status: 403 },
              )
            }
          } else {
            const account = (await payload
              .findByID({
                collection: 'social-accounts' as never,
                id: v.accountId,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)) as any
            if (!account || idOf(account.site) !== draftSite) {
              return NextResponse.json(
                { error: 'Variant account belongs to a different site.' },
                { status: 400 },
              )
            }
          }
        }

        // Apply variant updates
        for (const v of body.variants) {
          if (v.id) {
            await payload.update({
              collection: 'social-network-variants' as never,
              id: v.id,
              data: {
                text: v.text,
                linkUrl: v.linkUrl || updateData.canonicalUrl || draft.canonicalUrl,
                attachments: v.attachments || [],
                ...(v.youtubeUpload !== undefined && v.network === 'youtube'
                  ? { youtubeUpload: youtubeUploadSettings(v.youtubeUpload) }
                  : {}),
                // Modification resets approval on variant
                status: 'draft',
                approvalHash: null,
                approvedAt: null,
                approvedBy: null,
                approvedAccountId: null,
                approvedPlacement: null,
              } as never,
              overrideAccess: true,
            })
          } else {
            const key = `draft:${draft.id}:${v.accountId}:${Date.now()}`
            await payload.create({
              collection: 'social-network-variants' as never,
              data: {
                draft: draft.id,
                account: v.accountId,
                label: v.label || `${v.network} variant`,
                network: v.network,
                text: v.text,
                linkUrl: v.linkUrl || updateData.canonicalUrl || draft.canonicalUrl,
                attachments: v.attachments || [],
                ...(v.youtubeUpload !== undefined && v.network === 'youtube'
                  ? { youtubeUpload: youtubeUploadSettings(v.youtubeUpload) }
                  : {}),
                status: 'draft',
                idempotencyKey: key,
              } as never,
              overrideAccess: true,
            })
          }
        }

        // Updating contents resets draft back to draft status for re-review
        updateData.status = 'draft'
      }

      const updatedDraft = await payload.update({
        collection: 'social-drafts' as never,
        id: draft.id,
        data: updateData as never,
        overrideAccess: true,
      })

      const freshVariants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        depth: 1,
        overrideAccess: true,
      })

      return NextResponse.json({
        success: true,
        draft: updatedDraft,
        variants: freshVariants.docs,
      })
    }

    // ==========================================
    // ACTION: SUBMIT-REVIEW
    // ==========================================
    if (action === 'submit-review') {
      if (draft.status !== 'draft') {
        return NextResponse.json(
          {
            error: `Only drafts in draft status can be submitted for review. Current: ${draft.status}`,
          },
          { status: 400 },
        )
      }

      await payload.update({
        collection: 'social-drafts' as never,
        id: draft.id,
        data: { status: 'review' } as never,
        overrideAccess: true,
      })

      // Also set variants to review
      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        overrideAccess: true,
      })
      for (const v of variants.docs as any[]) {
        await payload.update({
          collection: 'social-network-variants' as never,
          id: v.id,
          data: { status: 'review' } as never,
          overrideAccess: true,
        })
      }

      return NextResponse.json({ success: true, status: 'review' })
    }

    // ==========================================
    // ACTION: APPROVE
    // ==========================================
    if (
      ['approve', 'decline', 'schedule'].includes(action) &&
      body.reviewedVersion &&
      body.reviewedVersion !== draft.updatedAt
    ) {
      return NextResponse.json(
        { error: 'The saved draft changed. Open a new review before confirming.' },
        { status: 409 },
      )
    }

    if (action === 'approve') {
      // Permission check: only owner or administrator role can approve
      const role = String(auth?.user?.role || '')
      if (!['owner', 'administrator'].includes(role) && !grant.isGlobalOwner) {
        return NextResponse.json(
          { error: 'Forbidden. Only owners or administrators can approve social drafts.' },
          { status: 403 },
        )
      }

      // If draft links source content, verify content is published before external action
      let releaseScopedApproval: ReleaseScopedApproval | null = null
      if (draft.sourceContent) {
        const sourceDoc = (await payload.findByID({
          collection: 'content',
          id: idOf(draft.sourceContent),
          depth: 0,
          overrideAccess: true,
        })) as any
        if (sourceDoc && sourceDoc.status !== 'published') {
          // RC2-DEBT-17: the release-scoped exception — approval is
          // allowed when this draft is pinned into a release that pins
          // the source article's approved revision (see helper above).
          releaseScopedApproval = await findReleaseScopedApproval(
            payload,
            draftSite,
            String(draft.id),
            idOf(draft.sourceContent),
          )
          if (!releaseScopedApproval) {
            return NextResponse.json(
              {
                error:
                  'Canonical source content must be published before social approval, unless the draft is pinned into a release that publishes it.',
              },
              { status: 400 },
            )
          }
        }
      }

      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        depth: 0,
        overrideAccess: true,
      })

      if (!variants.docs.length) {
        return NextResponse.json({ error: 'Draft has no variants to approve.' }, { status: 400 })
      }

      const now = new Date().toISOString()
      const approverId = auth?.user?.id

      for (const v of variants.docs as any[]) {
        const hash = socialHash({
          network: v.network,
          text: v.text,
          linkUrl: v.linkUrl,
          attachments: (v.attachments || []).map((att: any) => ({
            mediaAssetId: idOf(att),
            role: 'image',
          })),
          ...youtubeApprovedSettings(v.network, v.youtubeUpload),
        })

        await payload.update({
          collection: 'social-network-variants' as never,
          id: v.id,
          data: {
            status: 'approved',
            approvalHash: hash,
            approvedAt: now,
            approvedBy: approverId || undefined,
            // SOI-06: bind the approval to its target + visibility
            // snapshot alongside the content hash.
            approvedAccountId: idOf(v.account),
            approvedPlacement: v.placement ?? null,
          } as never,
          overrideAccess: true,
        })
      }

      const updatedDraft = await payload.update({
        collection: 'social-drafts' as never,
        id: draft.id,
        data: { status: 'approved' } as never,
        overrideAccess: true,
      })

      return NextResponse.json({
        success: true,
        draft: updatedDraft,
        status: 'approved',
        ...(releaseScopedApproval ? { releaseScopedApproval } : {}),
      })
    }

    // ==========================================
    // ACTION: DECLINE
    // ==========================================
    if (action === 'decline') {
      const role = String(auth?.user?.role || '')
      if (!['owner', 'administrator'].includes(role) && !grant.isGlobalOwner) {
        return NextResponse.json(
          { error: 'Forbidden. Only owners or administrators can decline social drafts.' },
          { status: 403 },
        )
      }

      const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
      if (body.reviewedVersion && (!reason || reason.length > 500)) {
        return NextResponse.json(
          { error: 'Enter a decline reason of 1 to 500 characters.' },
          { status: 400 },
        )
      }

      // Declined drafts move to cancelled, denying unsent execution
      await payload.update({
        collection: 'social-drafts' as never,
        id: draft.id,
        data: {
          status: 'cancelled',
          provenance: {
            ...(draft.provenance || {}),
            declineReason: reason.slice(0, 500) || 'No reason recorded.',
            declinedAt: new Date().toISOString(),
          },
        } as never,
        overrideAccess: true,
      })

      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        overrideAccess: true,
      })
      for (const v of variants.docs as any[]) {
        await payload.update({
          collection: 'social-network-variants' as never,
          id: v.id,
          data: { status: 'cancelled' } as never,
          overrideAccess: true,
        })
      }

      return NextResponse.json({
        success: true,
        status: 'cancelled',
        message: 'Draft declined and cancelled. It will not be sent.',
      })
    }

    // ==========================================
    // ACTION: SCHEDULE
    // ==========================================
    if (action === 'schedule') {
      const role = String(auth?.user?.role || '')
      if (!['owner', 'administrator'].includes(role) && !grant.isGlobalOwner) {
        return NextResponse.json(
          { error: 'Forbidden. Only owners or administrators can schedule social distribution.' },
          { status: 403 },
        )
      }

      if (draft.status !== 'approved') {
        return NextResponse.json(
          { error: 'Draft must be approved before it can be scheduled for release.' },
          { status: 400 },
        )
      }

      const scheduledFor = body.scheduledFor || new Date(Date.now() + 3600000).toISOString()
      const timeZone = body.timeZone || 'UTC'

      // SOI-06 (adopted pre-clear §4): an evergreen series must
      // carry an end — a stop date or a max occurrence count.
      // Nothing repeats forever by default.
      const wantsRecurrence =
        typeof body.recurrenceIntervalDays === 'number' && body.recurrenceIntervalDays > 0
      if (
        wantsRecurrence &&
        !body.recurrenceStopAt &&
        !(typeof body.recurrenceMaxOccurrences === 'number' && body.recurrenceMaxOccurrences > 0)
      ) {
        return NextResponse.json(
          {
            error:
              'A recurring series needs an end: set a stop date or a maximum number of occurrences.',
          },
          { status: 400 },
        )
      }

      const variants = await payload.find({
        collection: 'social-network-variants' as never,
        where: { draft: { equals: draft.id } },
        depth: 0,
        overrideAccess: true,
      })

      const queueDocs: any[] = []
      for (const v of variants.docs as any[]) {
        if (v.status !== 'approved') continue
        // SOI-06: scheduling re-checks the approval binding — a
        // variant retargeted or re-placed after approval goes
        // back for re-approval instead of scheduling.
        if (!approvalBindingCurrent(v)) {
          return NextResponse.json(
            {
              error:
                'A variant’s target account or placement changed after approval. Re-approve before scheduling.',
            },
            { status: 409 },
          )
        }

        const key = `scheduled:draft:${draft.id}:${v.id}:${v.approvalHash || 'approved'}`
        const existing = await payload.find({
          collection: 'social-queue-items' as never,
          where: { idempotencyKey: { equals: key } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })

        let qDoc: any
        if (existing.docs.length > 0) {
          qDoc = existing.docs[0]
          await payload.update({
            collection: 'social-queue-items' as never,
            id: qDoc.id,
            data: {
              scheduledFor,
              timeZone,
              status: 'scheduled',
            } as never,
            overrideAccess: true,
          })
        } else {
          // RC3-16: an evergreen series starts when the operator
          // schedules with a recurrence interval. Occurrence 1 is this
          // item; later occurrences are spawned by the publish path.
          const recurrenceIntervalDays =
            typeof body.recurrenceIntervalDays === 'number' && body.recurrenceIntervalDays > 0
              ? Math.floor(body.recurrenceIntervalDays)
              : null
          qDoc = await payload.create({
            collection: 'social-queue-items' as never,
            data: {
              variant: v.id,
              account: idOf(v.account),
              scheduledFor,
              timeZone,
              status: 'scheduled',
              idempotencyKey: key,
              ...(recurrenceIntervalDays
                ? {
                    recurrenceIntervalDays,
                    recurrenceSeriesKey: `draft:${draft.id}:variant:${v.id}`,
                    recurrenceOccurrence: 1,
                    recurrenceStopAt: body.recurrenceStopAt || undefined,
                    recurrenceMaxOccurrences:
                      typeof body.recurrenceMaxOccurrences === 'number' &&
                      body.recurrenceMaxOccurrences > 0
                        ? Math.floor(body.recurrenceMaxOccurrences)
                        : undefined,
                  }
                : {}),
            } as never,
            overrideAccess: true,
          })
        }

        await payload.update({
          collection: 'social-network-variants' as never,
          id: v.id,
          data: { status: 'scheduled' } as never,
          overrideAccess: true,
        })

        try {
          await queueJobGuarded(payload, {
            task: 'social-publish',
            queue: 'operations',
            input: { queueItemId: String(qDoc.id), workerId: 'social-scheduled', mode: 'dispatch' },
            waitUntil: new Date(scheduledFor),
          })
        } catch (error) {
          // CARP-02: admission refusal is explicit backpressure
          // (503), not a server fault.
          if (error instanceof JobsQueueAdmissionError)
            return NextResponse.json({ error: error.message }, { status: 503 })
          throw error
        }
        queueDocs.push(qDoc)
      }

      await payload.update({
        collection: 'social-drafts' as never,
        id: draft.id,
        data: { status: 'scheduled' } as never,
        overrideAccess: true,
      })

      // SOI-06 (A21): collision warnings — same account, same
      // minute as another pending item — ride the response so the
      // operator sees them at queue time. Warnings, not blocks.
      const collisionWarnings: Array<{ queueItemId: string; warnings: string[] }> = []
      if (queueDocs.length) {
        const accountIds = [...new Set(queueDocs.map((doc) => idOf(doc.account)))]
        const pending = await payload.find({
          collection: 'social-queue-items' as never,
          where: {
            and: [
              { account: { in: accountIds } },
              { status: { in: ['scheduled', 'queued', 'paused'] } },
            ],
          },
          limit: 500,
          depth: 0,
          overrideAccess: true,
        })
        const collisions = detectScheduleCollisions(
          (pending.docs as any[]).map((doc) => ({
            id: String(doc.id),
            accountId: idOf(doc.account),
            scheduledFor: String(doc.scheduledFor),
          })),
        )
        for (const doc of queueDocs) {
          const warnings = collisions.get(String(doc.id))
          if (warnings?.length) {
            collisionWarnings.push({ queueItemId: String(doc.id), warnings })
          }
        }
      }

      return NextResponse.json({
        success: true,
        status: 'scheduled',
        scheduledFor,
        timeZone,
        queueCount: queueDocs.length,
        queueItems: queueDocs,
        collisionWarnings,
      })
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Social drafts request failed.' },
      { status: 500 },
    )
  }
}
