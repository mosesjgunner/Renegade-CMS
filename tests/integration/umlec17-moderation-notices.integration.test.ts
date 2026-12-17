import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import { expect, it } from 'vitest'
import config from '../../src/payload.config'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'
import { issueMagicLink, consumeMagicLink } from '@/modules/identity/member-identity'
import { addComment, getMemberNotifications } from '@/modules/community/service'
import type { CommunityPolicyContext } from '@/modules/community/contracts'
import { ingestModerationReport } from '@/modules/community/moderation-reports'
import { applyModerationAction } from '@/modules/community/moderation-actions'
import { setMemberNotificationPreference } from '@/modules/community/notification-delivery'
import { toLexicalDocument } from '@/modules/starters/service'

it('commits private in-app notices for warnings and posting sanctions despite voluntary preferences', async () => {
  const payload = await getPayload({ config })
  try {
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    const fixture = randomUUID()
    async function member(name: string): Promise<{ id: string; context: CommunityPolicyContext }> {
      const link = await issueMagicLink(payload as never, `${name}-${fixture}@example.test`)
      const session = await consumeMagicLink(payload as never, link.token!)
      const id = session!.memberId
      return {
        id,
        context: {
          siteId,
          actor: {
            kind: 'member',
            memberId: id,
            status: 'active',
            isStaff: false,
            isModerator: false,
          },
        },
      }
    }
    const author = await member('author')
    const reporter = await member('reporter')
    const operator = await member('operator')
    // Use a dedicated open article: other integration suites share the demo site.
    const slug = `moderation-notice-${fixture}`
    const canonicalPath = `/articles/${slug}`
    const article = await payload.create({
      collection: 'content',
      data: {
        site: siteId,
        publication: demo.publicationId,
        contentType: 'article',
        title: 'Moderation notice fixture',
        body: toLexicalDocument('Published fixture article for the moderation notice test.'),
        slug,
        canonicalPath,
        publishedAt: new Date(Date.now() - 60_000).toISOString(),
        status: 'published',
        visibility: 'public',
        commentsPolicy: 'open',
        publicChangeHistoryPolicy: 'hidden',
        structuredDataMode: 'none',
        knowledgeGraphProjectionStatus: 'disabled',
        retentionMode: 'permanent',
        retentionHold: 'none',
      },
      overrideAccess: true,
    })
    const post = await addComment(
      payload,
      {
        siteId,
        attachedToCollection: 'content',
        attachedToId: String(article.id),
        title: 'Fixture discussion',
        canonicalPath,
        authorMemberId: author.id,
        body: 'private fixture evidence',
      },
      author.context,
    )
    await setMemberNotificationPreference(payload, {
      siteId,
      memberId: author.id,
      channel: 'in_app',
      frequency: 'off',
    })
    for (const action of ['warn', 'suspend_posting'] as const) {
      const report = await ingestModerationReport(payload, {
        siteId,
        reporterId: reporter.id,
        targetType: 'comment',
        targetId: post.id,
        reason: 'private reporter evidence',
      })
      const decision = await applyModerationAction(payload, {
        siteId,
        caseId: report.caseId,
        actorMemberId: operator.id,
        targetType: 'comment',
        targetId: post.id,
        action,
        scope: action === 'warn' ? 'object' : 'site_global',
        scopeId: action === 'warn' ? post.id : null,
        reason: 'private operator evidence',
        requireOpenCase: true,
      })
      const kind = action === 'warn' ? 'moderation_warning' : 'sanction_issued'
      const inbox = await getMemberNotifications(payload, author.id, author.context)
      const notice = inbox.find(
        (row) => (row.activityEvent as { type?: string } | null)?.type === kind,
      )
      expect(notice).toMatchObject({
        channels: ['in-app'],
        status: 'unread',
        activityEvent: {
          actor: { system: true },
          object: { moderationActionId: decision.actionId },
        },
      })
      expect(JSON.stringify(notice)).not.toContain('private')
    }
    const reporterInbox = await getMemberNotifications(payload, reporter.id, reporter.context)
    expect(reporterInbox).toHaveLength(0)
    expect(await getMemberNotifications(payload, author.id, author.context)).toHaveLength(2)
  } finally {
    await payload.db?.destroy?.()
  }
}, 180_000)
