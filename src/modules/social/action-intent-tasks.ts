import type { Payload, TaskConfig } from 'payload'

import { executeSocialActionIntent } from './action-intents'

/**
 * SOI-03 — action-intent execution job (CONTRACTS §5).
 *
 * One task, deliberately conservative: `retries: 0`. A send whose
 * outcome is unproven settles the intent `unknown` and quarantines
 * it — infrastructure must never blind-retry a social send. A
 * crashed run leaves the intent `sending` under an expiring lease;
 * re-execution after lease expiry quarantines rather than resends
 * (see executeSocialActionIntent). The concurrency key serializes
 * runs per intent, which is the send lock the state machine's
 * claim discipline builds on.
 */

export type SocialActionExecuteInput = { intentId: string }

export const socialActionExecuteTask = {
  slug: 'social-action-execute',
  label: 'Social action intent execution',
  inputSchema: [{ name: 'intentId', type: 'text', required: true }],
  outputSchema: [],
  retries: 0,
  concurrency: ({ input }: { input: SocialActionExecuteInput }) =>
    'social.action-execute:' + input.intentId,
  handler: async ({ input, req }: { input: SocialActionExecuteInput; req: { payload: Payload } }) =>
    executeSocialActionIntent(req.payload, input.intentId, {
      workerId: 'social-action-execute',
    }).then((output) => ({ output })),
} as unknown as TaskConfig

export const socialActionIntentTasks = [socialActionExecuteTask]
