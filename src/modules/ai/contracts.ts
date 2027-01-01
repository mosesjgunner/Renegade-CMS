import type { ConnectionRecord } from '../extensions/contracts'

export type AiTaskKey =
  | 'editor.improve-selection'
  | 'editor.tighten'
  | 'editor.expand'
  | 'editor.simplify'
  | 'editor.clarify'
  | 'editor.alternatives'
  | 'editor.headlines'
  | 'editor.subtitle'
  | 'editor.opening-ideas'
  | 'editor.conclusion-ideas'
  | 'editor.excerpt'
  | 'editor.summary'
  | 'editor.outline'
  | 'editor.faq'
  | 'editor.tone-brand'
  | 'editor.grammar-explain'
  | 'content.repurpose'
  | 'brand.about-mission'
  | 'intelligence.taxonomy'
  | 'intelligence.related-links'
  | 'intelligence.overlap'
  | 'intelligence.metadata-seo'
  | 'intelligence.social-newsletter'
  | 'intelligence.quotes'
  | 'intelligence.transcript-cleanup'
  | 'intelligence.chapters'
  | 'intelligence.event'
  | 'intelligence.timeline'
  | 'intelligence.product'
  | 'discussion.intelligence'
  | 'image.assist'
  | 'media.alt-text'
  | 'distribution.copy-variants'
  | 'inbox.reply-draft'
  | 'inbox.triage'
  | 'site.design-draft'
  | 'site.improve-section'
  | 'ai-edit.content'
export type AiTaskDefinition = {
  key: AiTaskKey
  capability: 'ai.text.rewrite' | 'ai.text.structured' | 'ai.image.assist'
  allowedInputs: readonly string[]
  outputSchema: 'text-proposal' | 'structured-proposal'
  quality: 'fast' | 'standard' | 'high'
  maxCostClass: 'low' | 'medium' | 'high'
  timeoutMs: number
  maxContextChars: number
  sensitiveData: 'exclude-private-notes'
  permission: string
  audit: 'required'
  fallback: 'unavailable-state' | 'manual-copyable-prompt'
}
const textKeys = [
  'editor.improve-selection',
  'editor.tighten',
  'editor.expand',
  'editor.simplify',
  'editor.clarify',
  'editor.alternatives',
  'editor.headlines',
  'editor.subtitle',
  'editor.opening-ideas',
  'editor.conclusion-ideas',
  'editor.excerpt',
  'editor.summary',
  'editor.outline',
  'editor.faq',
  'editor.tone-brand',
  'editor.grammar-explain',
  'content.repurpose',
  'brand.about-mission',
] as const
const structuredKeys = [
  'intelligence.taxonomy',
  'intelligence.related-links',
  'intelligence.overlap',
  'intelligence.metadata-seo',
  'intelligence.social-newsletter',
  'intelligence.quotes',
  'intelligence.transcript-cleanup',
  'intelligence.chapters',
  'intelligence.event',
  'intelligence.timeline',
  'intelligence.product',
  'discussion.intelligence',
  'media.alt-text',
  'distribution.copy-variants',
] as const
const task = (
  key: AiTaskKey,
  capability: AiTaskDefinition['capability'],
  inputs: readonly string[] = ['article'],
): AiTaskDefinition => ({
  key,
  capability,
  allowedInputs: inputs,
  outputSchema: capability === 'ai.text.rewrite' ? 'text-proposal' : 'structured-proposal',
  quality: 'standard',
  maxCostClass: 'medium',
  timeoutMs: 20_000,
  maxContextChars: 24_000,
  sensitiveData: 'exclude-private-notes',
  permission: capability === 'ai.text.rewrite' ? 'ai.use' : 'ai.intelligence.use',
  audit: 'required',
  fallback: capability === 'ai.image.assist' ? 'manual-copyable-prompt' : 'unavailable-state',
})
export const AI_TASKS: Readonly<Record<AiTaskKey, AiTaskDefinition>> = Object.fromEntries([
  ...textKeys.map((key) => [
    key,
    task(
      key,
      'ai.text.rewrite',
      key.includes('brand') || key.includes('tone')
        ? ['article', 'brand']
        : ['selection', 'article'],
    ),
  ]),
  ...structuredKeys.map((key) => [
    key,
    task(
      key,
      'ai.text.structured',
      key === 'discussion.intelligence'
        ? ['discussion-visible-posts', 'sources']
        : key === 'media.alt-text' || key === 'distribution.copy-variants'
          ? ['article']
          : ['article', 'sources'],
    ),
  ]),
  ['image.assist', task('image.assist', 'ai.image.assist', ['article', 'brand'])],
  // SOI-08: inbox assist. Both tasks read a conversation context
  // input only — never an article — and produce proposals a human
  // accepts or dismisses. Neither task has a send path; outbound
  // stays on the SOI-03 action-intent family.
  ['inbox.reply-draft', task('inbox.reply-draft', 'ai.text.rewrite', ['conversation'])],
  ['inbox.triage', task('inbox.triage', 'ai.text.structured', ['conversation'])],
  ['site.design-draft', task('site.design-draft', 'ai.text.structured', ['design-brief'])],
  [
    'site.improve-section',
    task('site.improve-section', 'ai.text.structured', ['design-brief', 'design-section']),
  ],
  // AI-EDIT slice 1: a plain-language owner request plus the target's
  // current plain-text snapshot in, one bounded content-edit proposal
  // out. The proposal is validated in the gateway and applied only
  // through the ai-edit draft → approve → undo flow; the gateway
  // itself still never writes.
  [
    'ai-edit.content',
    task('ai-edit.content', 'ai.text.structured', ['ai-edit-request', 'article']),
  ],
]) as Record<AiTaskKey, AiTaskDefinition>
export type AiContextControls = {
  includeArticle: boolean
  includeBrandVoice: boolean
  includeSources: boolean
  includePrivateNotes?: boolean
  /**
   * SOI-08 / OWNER-APPROVALS Q6 (adopted 2026-12-23): private
   * (direct) conversation content may be sent to an external model
   * only when the site owner has explicitly configured it. Absent
   * or false, the gateway withholds every private conversation
   * item and the inbox service takes the deterministic local path.
   */
  includePrivateConversation?: boolean
}
export type AiContext = {
  articleId?: string
  revisionId?: string
  article?: string
  selection?: string
  brandVoice?: string
  sources?: readonly {
    id: string
    text: string
    visibility?: 'public' | 'private'
    status?: 'published' | 'draft'
  }[]
  privateNotes?: string
  designBrief?: string
  designSection?: { kind: string; heading: string; body: string }
  /** AI-EDIT slice 1: the owner's plain-language edit request (data only). */
  editRequest?: string
  /** AI-EDIT slice 1: plain-text snapshot of the target being edited, if any. */
  editTarget?: string
  visiblePosts?: readonly {
    id: string
    text: string
    visibility: 'public' | 'private'
    status: 'published' | 'held' | 'deleted'
  }[]
  /**
   * SOI-08: an inbox conversation as inspectable context. Mirrors
   * the visiblePosts discipline: every item carries its own
   * visibility, the gateway includes public items only unless the
   * owner explicitly configured private content for external
   * models (see AiContextControls.includePrivateConversation),
   * and staff notes never appear here at all — the inbox service
   * excludes them before building the context.
   */
  conversation?: {
    id: string
    channelType: string
    items: readonly {
      id: string
      text: string
      direction: 'inbound' | 'outbound'
      visibility: 'public' | 'private'
    }[]
  }
}
export type AiProposal = {
  status:
    | 'ready'
    | 'no-provider'
    | 'no-budget'
    | 'busy'
    | 'cancelled'
    | 'timed-out'
    | 'failed'
    | 'rate-limited'
  task: AiTaskKey
  original: string | null
  output: unknown
  contextPreview: Record<string, unknown>
  usage?: { inputTokens: number; outputTokens: number; estimatedCostUsd: number | null }
  audit: { id: string; redacted: true; providerKey?: string; model?: string }
}
export type AiBudget = { perTaskUsd: number; monthlyUsd: number; spentThisMonthUsd: number }
export type AiAdapter = {
  providerKey: string
  supports: readonly AiTaskDefinition['capability'][]
  complete(input: {
    model: string
    prompt: string
    signal: AbortSignal
    maxOutputTokens?: number
    structured: boolean
  }): Promise<{ output: unknown; inputTokens: number; outputTokens: number }>
}
export type AiExecution = {
  connection: ConnectionRecord
  siteId?: string
  publicationId?: string
  spaceId?: string
  /** The staff user on whose behalf the call runs; part of the rate-limit scope. */
  actorId?: string
  /**
   * RC4-08 / RAI-00: the declared per-connection request rate limit and the
   * consumer that enforces it. The gateway refuses dispatch when the
   * consumer reports the window exhausted — the adapter is never called.
   * This field is required: the gateway refuses dispatch without a
   * consumer, including for callers that bypass the type at runtime.
   * Callers with a database pass `dbRateLimitConsumer(payload)`; the limit
   * itself comes from the connection record, never from the request body.
   */
  rateLimit: {
    requestsPerMinute: number
    consume: (scopeKey: string, limitPerMinute: number) => Promise<boolean>
  }
  model: string
  task: AiTaskKey
  context: AiContext
  controls: AiContextControls
  permissions: readonly string[]
  budget: AiBudget
  maxInputTokens?: number
  maxOutputTokens?: number
  timeoutMs?: number
  allowedTasks?: readonly AiTaskKey[]
  allowedModels?: readonly string[]
  cancel?: AbortSignal
  pricePer1kTokensUsd?: { input: number; output: number }
}
