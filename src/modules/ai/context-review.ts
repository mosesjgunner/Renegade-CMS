import { createHmac } from 'node:crypto'
import type { AiWorkflowTask } from './workflows'

/** Preview and execution must use the same source allowlist. */
export function workflowContextControls(task: AiWorkflowTask) {
  return {
    includeArticle: true,
    includeBrandVoice: false,
    includeSources: task === 'intelligence.taxonomy' || task === 'intelligence.related-links',
  }
}

export function aiContextReviewKey(
  secret: string,
  review: {
    siteId: string
    task: string
    targetId: string
    updatedAt: string
    contextText: string
  },
) {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        review.siteId,
        review.task,
        review.targetId,
        review.updatedAt,
        review.contextText,
      ]),
    )
    .digest('hex')
}
