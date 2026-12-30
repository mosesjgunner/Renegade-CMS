import type { Payload, TaskConfig } from 'payload'

import { projectInboundEnvelope, runSocialInboundRetention } from './inbound'
import { runSocialInboundPoll, sweepDueSocialInboundPolls } from './inbound-poll'
import { jobsQueueScheduleGuard } from '../operations/job-admission'

/**
 * SOI-02 — inbound runtime jobs (CONTRACTS route/job matrix).
 *
 * All four run on the existing `operations` queue as ordinary
 * Payload jobs on PostgreSQL — no new broker, no admission-hook
 * reliance (THREAT-MODEL #4): the bounds live in the services
 * (page caps, per-day quota, lease, fair sweep limit).
 */

export type SocialInboundProjectInput = { envelopeId: string }
export type SocialInboundPollInput = { accountId: string; stream: string }

export const socialInboundProjectTask = {
  slug: 'social-inbound-project',
  label: 'Social inbound projection',
  inputSchema: [{ name: 'envelopeId', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: ({ input }: { input: SocialInboundProjectInput }) =>
    'social.inbound-project:' + input.envelopeId,
  handler: async ({
    input,
    req,
  }: {
    input: SocialInboundProjectInput
    req: { payload: Payload }
  }) => projectInboundEnvelope(req.payload, input.envelopeId).then((output) => ({ output })),
} as unknown as TaskConfig

export const socialInboundPollTask = {
  slug: 'social-inbound-poll',
  label: 'Social inbound polling',
  inputSchema: [
    { name: 'accountId', type: 'text', required: true },
    { name: 'stream', type: 'text', required: true },
  ],
  outputSchema: [],
  retries: 0,
  concurrency: ({ input }: { input: SocialInboundPollInput }) =>
    `social.inbound-poll:${input.accountId}:${input.stream}`,
  handler: async ({ input, req }: { input: SocialInboundPollInput; req: { payload: Payload } }) =>
    runSocialInboundPoll(req.payload, {
      accountId: input.accountId,
      stream: input.stream,
      workerId: 'social-inbound-poll',
    }).then((output) => ({ output })),
} as unknown as TaskConfig

export const socialInboundPollSweepTask = {
  slug: 'social-inbound-poll-sweep',
  label: 'Social inbound polling sweep',
  inputSchema: [],
  outputSchema: [],
  retries: 0,
  concurrency: () => 'social.inbound-poll-sweep',
  schedule: [
    {
      cron: '0 */5 * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) =>
    sweepDueSocialInboundPolls(req.payload).then((output) => ({ output })),
} as unknown as TaskConfig

export const socialInboundRetentionTask = {
  slug: 'social-inbound-retention',
  label: 'Social inbound retention',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 5000, type: 'exponential' } },
  concurrency: () => 'social.inbound-retention',
  schedule: [
    {
      cron: '0 30 3 * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: { payload: Payload } }) =>
    runSocialInboundRetention(req.payload).then((output) => ({ output })),
} as unknown as TaskConfig

export const socialInboundTasks = [
  socialInboundProjectTask,
  socialInboundPollTask,
  socialInboundPollSweepTask,
  socialInboundRetentionTask,
]
