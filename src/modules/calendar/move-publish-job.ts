import { createLocalReq, type Payload } from 'payload'
import type { User } from '../../payload-types'
import { transactionPayload } from '../core/transaction-payload'
import { withExecutionLock } from '../operations/execution-lock'

export class CalendarMoveConflict extends Error {}

const relationId = (value: unknown) =>
  value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value ?? '')

/** Move one existing publication, not the article or its pinned revision. */
export async function moveQueuedArticleSchedule(
  payload: Payload,
  input: {
    user: User
    articleId: string
    scheduleId: string
    expectedStartsAt: string
    startsAt: string
    timeZone: string
  },
) {
  if (!['owner', 'administrator'].includes(String(input.user.role)))
    throw new CalendarMoveConflict('Publishing access is required to move a scheduled article.')

  return withExecutionLock(payload, `scheduled-job:${input.scheduleId}`, async () => {
    const req = await createLocalReq({ user: input.user }, payload)
    const transactionID = await payload.db.beginTransaction()
    if (!transactionID) throw new Error('Transactional scheduling storage is unavailable.')
    req.transactionID = transactionID
    const tx = transactionPayload(payload, req)
    try {
      const article = await tx.findByID({
        collection: 'article-family-content',
        id: input.articleId,
        depth: 0,
        overrideAccess: true,
        disableErrors: true,
      })
      if (article?.lifecycle !== 'scheduled')
        throw new CalendarMoveConflict('Only a scheduled article can be moved.')
      const schedule = await tx.findByID({
        collection: 'scheduled-publish-jobs',
        id: input.scheduleId,
        depth: 0,
        overrideAccess: true,
        disableErrors: true,
      })
      if (!schedule || relationId(schedule.article) !== input.articleId)
        throw new CalendarMoveConflict('The article’s scheduled publication could not be found.')
      const now = Date.now()
      const oldTime = Date.parse(schedule.scheduledFor)
      if (
        schedule.status !== 'queued' ||
        !Number.isFinite(oldTime) ||
        oldTime <= now + 30_000 ||
        oldTime !== Date.parse(input.expectedStartsAt)
      )
        throw new CalendarMoveConflict(
          'This schedule changed or is about to run. Refresh the calendar before trying again.',
        )
      if (!Number.isFinite(Date.parse(input.startsAt)) || Date.parse(input.startsAt) <= now)
        throw new CalendarMoveConflict('Choose a new publishing time in the future.')

      const queueId = relationId(schedule.job)
      const job = queueId
        ? await tx.findByID({
            collection: 'payload-jobs',
            id: queueId,
            depth: 0,
            overrideAccess: true,
            disableErrors: true,
          })
        : null
      const jobInput =
        job?.input && typeof job.input === 'object' && !Array.isArray(job.input) ? job.input : null
      if (
        !job ||
        job.taskSlug !== 'editorial-publish' ||
        jobInput?.articleId !== input.articleId ||
        jobInput.key !== schedule.idempotencyKey ||
        job.processing ||
        job.completedAt ||
        job.hasError ||
        !job.waitUntil ||
        Date.parse(job.waitUntil) !== oldTime
      )
        throw new CalendarMoveConflict('The publication queue changed. Refresh before retrying.')

      await tx.update({
        collection: 'payload-jobs',
        id: job.id,
        data: { waitUntil: input.startsAt },
        overrideAccess: true,
      })
      await tx.update({
        collection: 'scheduled-publish-jobs',
        id: schedule.id,
        data: { scheduledFor: input.startsAt, timeZone: input.timeZone },
        overrideAccess: true,
      })
      await tx.create({
        collection: 'calendar-entry-audits',
        data: {
          article: input.articleId,
          action: 'calendar.rescheduled',
          actor: input.user.id,
          before: { scheduledFor: schedule.scheduledFor, timeZone: schedule.timeZone },
          after: { scheduledFor: input.startsAt, timeZone: input.timeZone },
          createdAt: new Date().toISOString(),
        },
        overrideAccess: true,
      })
      await payload.db.commitTransaction(transactionID)
    } catch (error) {
      await payload.db.rollbackTransaction(transactionID)
      throw error
    }
  })
}
