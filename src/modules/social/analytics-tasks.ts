import type { Payload, TaskConfig } from 'payload'

import { sweepDueAnalyticsPolls } from './analytics-ingest'
import { runAnalyticsWeeklySummary } from './analytics-report'
import { jobsQueueScheduleGuard } from '../operations/job-admission'

/**
 * SOI-09 — analytics jobs (charter §7 SOI-09; gates A30–A33).
 * The poll sweep reads each plannable account's provider metrics
 * on a 6-hour cadence and snapshots them; the summary composes
 * the weekly per-site aggregate report (adopted default: on).
 * Neither sends anything anywhere — analytics is read + report
 * only, and X is never planned (no adapter; metered reads stay
 * off until the owner records a hard cap).
 */

export const socialAnalyticsPollSweepTask = {
  slug: 'social-analytics-poll-sweep',
  label: 'Social analytics poll sweep',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'social.analytics-poll-sweep',
  schedule: [
    {
      cron: '0 0 */6 * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) => {
    await sweepDueAnalyticsPolls(req.payload)
    return { output: {} }
  },
} as unknown as TaskConfig

export const socialAnalyticsSummaryTask = {
  slug: 'social-analytics-summary',
  label: 'Social analytics weekly summary',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'social.analytics-summary',
  schedule: [
    {
      cron: '0 30 13 * * 1',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) => {
    await runAnalyticsWeeklySummary(req.payload)
    return { output: {} }
  },
} as unknown as TaskConfig

export const socialAnalyticsTasks = [socialAnalyticsPollSweepTask, socialAnalyticsSummaryTask]
