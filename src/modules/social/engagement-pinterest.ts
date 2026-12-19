import type { SocialEngagementAdapter } from './engagement'

/**
 * SOI-04 tranche two — Pinterest honest surface (charter §7
 * SOI-04; CAPABILITY-MATRIX: no documented general comment API
 * is promised anywhere in SOI).
 *
 * Pinterest documents pin/board management and analytics, not a
 * comment or messaging surface an install can read or answer.
 * Rather than leaving Pinterest intents to die on
 * `adapter-not-registered`, this adapter is registered so every
 * engagement operation settles honestly as `unsupported` with
 * the reason recorded: the network's honest surface is metrics
 * plus the source-link/manual workflow, and any future
 * documented comment API lands here as a real implementation.
 */

const REASON =
  'Pinterest documents no general comment or messaging API; engagement actions stay disabled. The honest Pinterest surface is metrics and the manual source-link workflow.'

export const pinterestEngagementAdapter: SocialEngagementAdapter = {
  network: 'pinterest',

  async replyPublic() {
    return { kind: 'unsupported', reason: REASON }
  },

  async replyPrivate() {
    return { kind: 'unsupported', reason: REASON }
  },

  async moderate() {
    return { kind: 'unsupported', reason: REASON }
  },

  async react() {
    return { kind: 'unsupported', reason: REASON }
  },

  async reconcileReply() {
    return { kind: 'unknown', message: REASON }
  },

  async reconcilePrivateReply() {
    return { kind: 'unknown', message: REASON }
  },
}
