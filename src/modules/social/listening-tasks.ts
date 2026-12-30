import type { Payload, TaskConfig } from 'payload'

import {
  runListeningWeeklyDigest,
  sweepDueListeningStreams,
  syncListeningStream,
} from './listening'
import { jobsQueueScheduleGuard } from '../operations/job-admission'

/**
 * SOI-07 — listening jobs (charter §7 SOI-07; gates A23–A26).
 * The sync task runs one stream; the sweep queues due streams
 * fairly (most-overdue first, bounded); the digest composes the
 * weekly per-stream summary. None of these sends anything
 * anywhere — listening is read-only by construction.
 */

export type SocialListeningSyncInput = { streamId: string }

export const socialListeningSyncTask = {
  slug: 'social-listening-sync',
  label: 'Social listening stream sync',
  inputSchema: [{ name: 'streamId', type: 'text', required: true }],
  outputSchema: [],
  retries: 0,
  concurrency: ({ input }: { input: SocialListeningSyncInput }) =>
    'social.listening:' + input.streamId,
  handler: async ({ input, req }: { input: SocialListeningSyncInput; req: { payload: Payload } }) =>
    syncListeningStream(req.payload, input.streamId),
} as unknown as TaskConfig

export const socialListeningSyncSweepTask = {
  slug: 'social-listening-sync-sweep',
  label: 'Social listening sync sweep',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'social.listening-sweep',
  schedule: [
    {
      cron: '0 */15 * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) => {
    await sweepDueListeningStreams(req.payload)
    return { output: {} }
  },
} as unknown as TaskConfig

export const socialListeningDigestTask = {
  slug: 'social-listening-digest',
  label: 'Social listening weekly digest',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'social.listening-digest',
  schedule: [
    {
      cron: '0 0 13 * * 1',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) => {
    await runListeningWeeklyDigest(req.payload)
    return { output: {} }
  },
} as unknown as TaskConfig

export const socialListeningTasks = [
  socialListeningSyncTask,
  socialListeningSyncSweepTask,
  socialListeningDigestTask,
]
