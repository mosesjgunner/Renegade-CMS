import { NextResponse, type NextRequest } from 'next/server'
import configPromise from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { convertLocalToUtc } from '@/modules/calendar/timezone'
import { evaluateScheduleRules } from '@/modules/calendar/dependencies'
import {
  scheduleEditorialPublication,
  cancelScheduledPublication,
} from '@/modules/editorial/persistence'
import { EditorialPermissionError, type EditorialActor } from '@/modules/editorial/workflow'
import { checkOperatorRecordAccess } from '@/modules/operations/operator-grants'
import { transactionPayload } from '@/modules/core/transaction-payload'
import {
  CalendarMoveConflict,
  moveQueuedArticleSchedule,
} from '@/modules/calendar/move-publish-job'

type Doc = Record<string, any>

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value) return String(value.id)
  return String(value ?? '')
}

export async function POST(req: NextRequest) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: req.headers })
    if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
      return NextResponse.json({ error: 'Staff access required.' }, { status: 403 })
    const body = await req.json()
    const {
      action,
      sourceId,
      sourceType = 'article',
      startsAt,
      timeZone = 'America/Chicago',
      expectedSequence,
      scheduleId,
      expectedStartsAt,

      reason,
      policy = 'block',
    } = body

    if (!sourceId) {
      return NextResponse.json({ error: 'sourceId is required.' }, { status: 400 })
    }

    if (
      sourceType === 'article' &&
      !(await checkOperatorRecordAccess(
        payload,
        auth.user,
        'article-family-content',
        String(sourceId),
        'content.site',
      ))
    )
      return NextResponse.json({ error: 'Staff site access required.' }, { status: 403 })

    const actorUserId = String(auth.user.id)
    // WP-SEC-1 (Red R-2): the editorial actor derives ONLY from the
    // authenticated session. A request-body `role` is never honored — a
    // plain staff account previously scheduled as a publisher by sending
    // "role":"publisher". Mirrors the workflow/actions route: staff is
    // fixed to editor; owner/administrator hold publisher authority.
    const canPublish = ['owner', 'administrator'].includes(String(auth.user.role))
    const actor: EditorialActor = {
      id: actorUserId,
      role: canPublish ? 'publisher' : 'editor',
    }

    if (action === 'cancel') {
      if (sourceType === 'article') {
        const idempotencyKey = `cancel-cal-${sourceId}-${Date.now()}`
        await cancelScheduledPublication(payload, {
          articleId: sourceId,
          actor,
          idempotencyKey,
          reason,
          actorUserId,
        })
        return NextResponse.json({ ok: true, message: `Schedule cancelled for ${sourceId}.` })
      }
    }

    if (action === 'schedule' || action === 'reschedule') {
      if (!startsAt) {
        return NextResponse.json(
          { error: 'startsAt is required for schedule/reschedule.' },
          { status: 400 },
        )
      }

      // 1. Timezone conversion with DST handling
      const tzResult = convertLocalToUtc(startsAt, timeZone, {
        nonexistentHandling: 'advance',
        ambiguousPreference: 'earlier',
      })

      // 2. Fetch target item for concurrency & dependency check
      if (sourceType === 'article') {
        const article = (await payload.findByID({
          collection: 'article-family-content',
          id: sourceId,
          depth: 1,
          overrideAccess: true,
        })) as Doc

        if (!article) {
          return NextResponse.json(
            { error: `Article "${sourceId}" was not found.` },
            { status: 404 },
          )
        }

        // Optimistic concurrency protection
        const currentSequence = Number(article.currentRevisionSequence ?? 1)
        if (expectedSequence !== undefined && expectedSequence !== currentSequence) {
          return NextResponse.json(
            {
              error: 'Optimistic Concurrency Conflict',
              message: `The item has been updated by another user (expected revision sequence ${expectedSequence}, current is ${currentSequence}).`,
              currentSequence,
            },
            { status: 409 },
          )
        }

        // Evaluate schedule dependency rules
        const evalResult = evaluateScheduleRules(
          {
            id: sourceId,
            title: String(article.title ?? 'Untitled'),
            status: String(article.lifecycle ?? article.status ?? 'draft'),
            scheduledFor: tzResult.utcInstant,
            siteId: idOf(article.site),
            publicationId: article.publication ? idOf(article.publication) : null,
          },
          [],
          { policy: policy as 'block' | 'warn' },
        )

        if (!evalResult.allowed) {
          return NextResponse.json(
            {
              error: 'Schedule Validation Failed',
              violations: evalResult.violations,
            },
            { status: 422 },
          )
        }

        if (action === 'reschedule') {
          if (!canPublish)
            return NextResponse.json({ error: 'Publishing access required.' }, { status: 403 })
          if (typeof scheduleId !== 'string' || !scheduleId || typeof expectedStartsAt !== 'string')
            return NextResponse.json(
              { error: 'Select a queued article in the calendar before rescheduling.' },
              { status: 400 },
            )
          await moveQueuedArticleSchedule(payload, {
            user: auth.user,
            articleId: String(sourceId),
            scheduleId,
            expectedStartsAt,
            startsAt: tzResult.utcInstant,
            timeZone: tzResult.timeZone,
          })
          return NextResponse.json({
            ok: true,
            scheduledForUtc: tzResult.utcInstant,
            timeZone: tzResult.timeZone,
            localFormatted: tzResult.localFormatted,
            isDst: tzResult.isDst,
            wasNonexistent: tzResult.wasNonexistent,
            isAmbiguous: tzResult.isAmbiguous,
          })
        }

        // Scheduling and its real source audit either persist together or roll back.
        const idempotencyKey = `sched-cal-${sourceId}-${Date.now()}`
        const transactionID = await payload.db.beginTransaction()
        if (!transactionID) throw new Error('Transactional scheduling storage is unavailable.')
        const transactionReq = await createLocalReq({ user: auth.user }, payload)
        transactionReq.transactionID = transactionID
        const transactional = transactionPayload(payload, transactionReq)
        try {
          await scheduleEditorialPublication(transactional, {
            articleId: sourceId,
            scheduledFor: tzResult.utcInstant,
            timeZone: tzResult.timeZone,
            actor,
            idempotencyKey,
            actorUserId,
          })

          // Log calendar audit
          await transactional.create({
            collection: 'calendar-entry-audits',
            data: {
              article: String(article.id),
              action: 'calendar.scheduled',
              actor: actorUserId,
              before: { scheduledFor: article.scheduledFor, timeZone: article.timeZone },
              after: {
                scheduledFor: tzResult.utcInstant,
                timeZone: tzResult.timeZone,
                localFormatted: tzResult.localFormatted,
              },
              createdAt: new Date().toISOString(),
            },
            overrideAccess: true,
          } as never)
          await payload.db.commitTransaction(transactionID)
        } catch (error) {
          await payload.db.rollbackTransaction(transactionID)
          throw error
        }

        return NextResponse.json({
          ok: true,
          scheduledForUtc: tzResult.utcInstant,
          timeZone: tzResult.timeZone,
          localFormatted: tzResult.localFormatted,
          isDst: tzResult.isDst,
          wasNonexistent: tzResult.wasNonexistent,
          isAmbiguous: tzResult.isAmbiguous,
        })
      }
    }

    return NextResponse.json(
      { error: `Unsupported action "${action}" or sourceType "${sourceType}".` },
      { status: 400 },
    )
  } catch (error) {
    if (error instanceof CalendarMoveConflict)
      return NextResponse.json({ error: error.message }, { status: 409 })
    if (error instanceof EditorialPermissionError) {
      // Authorization denial (e.g. staff attempting publisher-only
      // scheduling): log it and answer 403, not a 500.
      console.warn('API /api/admin/calendar/schedule authorization denial:', error.message)
      return NextResponse.json({ error: error.message }, { status: 403 })
    }
    console.error('API /api/admin/calendar/schedule error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    )
  }
}
