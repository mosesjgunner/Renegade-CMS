/**
 * SOI-08 — inbox AI assist: unit proof for the deterministic
 * local path, the conversation-context privacy gates (Q6), and
 * the gateway's triage/draft output validation (A27).
 *
 * The gateway cases use a fake adapter in-process; the privacy
 * cases assert on the exact prompt the gateway would send — a
 * private body that is not in the prompt cannot leak.
 */
import { describe, expect, it } from 'vitest'

import { AI_TASKS, type AiAdapter, type AiExecution } from '../../src/modules/ai/contracts'
import {
  AiGateway,
  buildInspectableContext,
  validateProposalOutput,
} from '../../src/modules/ai/gateway'
import { FixedWindowRateLimiter } from '../../src/modules/ai/rate-limit'
import {
  LOCAL_DRAFT_TEMPLATE,
  buildConversationAiContext,
  composeLocalDraft,
  localTriage,
  ownerAllowsPrivateExternal,
  scoreSavedReplyOverlap,
  tokenizeForOverlap,
} from '../../src/modules/social/inbox-ai'

describe('SOI-08 — task registry', () => {
  it('registers both inbox tasks against the conversation input only', () => {
    expect(AI_TASKS['inbox.reply-draft'].capability).toBe('ai.text.rewrite')
    expect(AI_TASKS['inbox.reply-draft'].allowedInputs).toEqual(['conversation'])
    expect(AI_TASKS['inbox.reply-draft'].outputSchema).toBe('text-proposal')
    expect(AI_TASKS['inbox.triage'].capability).toBe('ai.text.structured')
    expect(AI_TASKS['inbox.triage'].allowedInputs).toEqual(['conversation'])
    expect(AI_TASKS['inbox.triage'].outputSchema).toBe('structured-proposal')
  })
})

describe('SOI-08 — deterministic draft composer', () => {
  const replies = [
    {
      id: 'r-billing',
      title: 'Billing help',
      body: 'Sorry about the billing trouble — we can check the invoice and the payment charge for you.',
    },
    {
      id: 'r-shipping',
      title: 'Shipping status',
      body: 'Your package tracking shows the delivery is on its way.',
    },
  ]

  it('scores keyword overlap and picks the matching saved reply', () => {
    const inbound = 'My invoice payment failed and the charge looks wrong'
    expect(scoreSavedReplyOverlap(inbound, replies[0])).toBeGreaterThanOrEqual(2)
    expect(scoreSavedReplyOverlap(inbound, replies[1])).toBeLessThan(2)
    const draft = composeLocalDraft({ latestInboundText: inbound, savedReplies: replies })
    expect(draft.body).toBe(replies[0].body)
    expect(draft.matchedSavedReplyId).toBe('r-billing')
  })

  it('falls back to the neutral template when nothing matches', () => {
    const draft = composeLocalDraft({
      latestInboundText: 'What are your opening hours on Sunday?',
      savedReplies: replies,
    })
    expect(draft.body).toBe(LOCAL_DRAFT_TEMPLATE)
    expect(draft.matchedSavedReplyId).toBeNull()
    const empty = composeLocalDraft({ latestInboundText: null, savedReplies: [] })
    expect(empty.body).toBe(LOCAL_DRAFT_TEMPLATE)
  })

  it('tokenizes deterministically, dropping stopwords and short tokens', () => {
    const tokens = tokenizeForOverlap('The invoice, the INVOICE! It is on my desk.')
    expect([...tokens].sort()).toEqual(['desk', 'invoice'])
  })
})

describe('SOI-08 — deterministic triage rules', () => {
  it('raises urgency and derives tags/sentiment from the latest message', () => {
    const triage = localTriage({
      latestInboundText: 'This is urgent — my invoice payment failed and I need a refund',
      currentPriority: 'normal',
      currentTags: [],
    })
    expect(triage.priority).toBe('high')
    expect(triage.sentiment).toBe('negative')
    expect(triage.tags).toContain('billing')
    expect(triage.reason).toContain('urgent')
  })

  it('keeps the stored priority and tags when no signal fires', () => {
    const triage = localTriage({
      latestInboundText: 'What are your opening hours on Sunday?',
      currentPriority: 'low',
      currentTags: ['general'],
    })
    expect(triage.priority).toBe('low')
    expect(triage.sentiment).toBe('neutral')
    expect(triage.tags).toEqual(['general'])
  })

  it('reads a thank-you as positive and never exceeds five tags', () => {
    const triage = localTriage({
      latestInboundText: 'Thanks, the package tracking worked and the booking is perfect',
      currentPriority: 'normal',
      currentTags: ['a', 'b', 'c'],
    })
    expect(triage.sentiment).toBe('positive')
    expect(triage.tags.length).toBeLessThanOrEqual(5)
  })
})

describe('SOI-08 — conversation context + privacy gates (Q6)', () => {
  const dmConversation = { id: 'conv-dm', channelType: 'direct' }
  const dmItems = [
    {
      id: 'i1',
      direction: 'inbound',
      body: 'SECRET-DM-BODY',
      visibility: 'private',
      remoteAt: '2026-12-23T09:00:00.000Z',
    },
    {
      id: 'i2',
      direction: 'note',
      body: 'STAFF-NOTE-SECRET',
      visibility: 'private',
      remoteAt: '2026-12-23T09:01:00.000Z',
    },
    {
      id: 'i3',
      direction: 'outbound',
      body: 'Our earlier reply',
      visibility: 'private',
      remoteAt: '2026-12-23T09:02:00.000Z',
    },
  ]

  it('marks every direct-conversation item private and drops staff notes entirely', () => {
    const context = buildConversationAiContext(dmConversation, dmItems)
    expect(context?.items.map((item) => item.id)).toEqual(['i1', 'i3'])
    expect(context?.items.every((item) => item.visibility === 'private')).toBe(true)
  })

  it('withholds private bodies from the gateway prompt without the owner opt-in', () => {
    const context = { conversation: buildConversationAiContext(dmConversation, dmItems) }
    const { prompt, preview } = buildInspectableContext(AI_TASKS['inbox.reply-draft'], context, {
      includeArticle: false,
      includeBrandVoice: false,
      includeSources: false,
    })
    expect(prompt).not.toContain('SECRET-DM-BODY')
    expect(prompt).not.toContain('STAFF-NOTE-SECRET')
    expect(preview.privateItemsWithheld).toBe(2)
    expect(preview.conversationItemIds).toEqual([])
  })

  it('includes private bodies only when the owner explicitly configured it', () => {
    const context = { conversation: buildConversationAiContext(dmConversation, dmItems) }
    const { prompt, preview } = buildInspectableContext(AI_TASKS['inbox.reply-draft'], context, {
      includeArticle: false,
      includeBrandVoice: false,
      includeSources: false,
      includePrivateConversation: true,
    })
    expect(prompt).toContain('SECRET-DM-BODY')
    expect(prompt).not.toContain('STAFF-NOTE-SECRET')
    expect(preview.privateItemsWithheld).toBe(0)
  })

  it('public items flow while a private item inside a public thread stays withheld', () => {
    const context = buildConversationAiContext({ id: 'conv-pub', channelType: 'public-comment' }, [
      { id: 'p1', direction: 'inbound', body: 'Public question', visibility: 'public' },
      { id: 'p2', direction: 'inbound', body: 'Hidden moderator note body', visibility: 'private' },
    ])
    const { prompt } = buildInspectableContext(
      AI_TASKS['inbox.triage'],
      { conversation: context },
      {
        includeArticle: false,
        includeBrandVoice: false,
        includeSources: false,
      },
    )
    expect(prompt).toContain('Public question')
    expect(prompt).not.toContain('Hidden moderator note body')
  })

  it('reads the owner opt-in strictly: only an explicit true counts', () => {
    expect(ownerAllowsPrivateExternal(null)).toBe(false)
    expect(ownerAllowsPrivateExternal({ aiAssist: null })).toBe(false)
    expect(ownerAllowsPrivateExternal({ aiAssist: {} })).toBe(false)
    expect(ownerAllowsPrivateExternal({ aiAssist: { privateContentExternal: 'yes' } })).toBe(false)
    expect(ownerAllowsPrivateExternal({ aiAssist: { privateContentExternal: true } })).toBe(true)
  })
})

describe('SOI-08 — gateway execution + output validation (A27)', () => {
  const connection: AiExecution['connection'] = {
    id: 'c1',
    siteId: 'site-1',
    providerKey: 'ai.ollama',
    externalAccountId: 'acct',
    label: 'Local',
    status: 'active',
    encryptedSecretRef: null,
    scopes: [],
    expiresAt: null,
    refreshMetadata: null,
    capabilities: [],
    lastHealthCheckAt: null,
    lastError: null,
    auditEventIds: [],
  }
  const limiter = new FixedWindowRateLimiter()
  const execution = (task: AiExecution['task'], output: unknown): AiExecution => ({
    connection,
    rateLimit: {
      requestsPerMinute: 60,
      consume: async (key, limit) => limiter.consume(key, limit),
    },
    model: 'fixture',
    task,
    context: {
      conversation: {
        id: 'conv-1',
        channelType: 'public-comment',
        items: [
          {
            id: 'm1',
            text: 'My invoice payment failed',
            direction: 'inbound',
            visibility: 'public',
          },
        ],
      },
    },
    controls: { includeArticle: false, includeBrandVoice: false, includeSources: false },
    permissions: [AI_TASKS[task].permission],
    budget: { perTaskUsd: 1, monthlyUsd: 10, spentThisMonthUsd: 0 },
  })
  const adapterWith = (output: unknown): AiAdapter => ({
    providerKey: 'ai.ollama',
    supports: ['ai.text.rewrite', 'ai.text.structured'],
    complete: async () => ({ output, inputTokens: 50, outputTokens: 25 }),
  })

  it('returns a validated triage proposal', async () => {
    const gateway = new AiGateway([
      adapterWith(
        JSON.stringify({
          priority: 'high',
          tags: ['billing', 'billing'],
          sentiment: 'negative',
          reason: 'The sender reports a failed payment.',
        }),
      ),
    ])
    const result = await gateway.execute(execution('inbox.triage', null))
    expect(result.status).toBe('ready')
    expect(result.output).toEqual({
      priority: 'high',
      tags: ['billing'],
      sentiment: 'negative',
      reason: 'The sender reports a failed payment.',
    })
  })

  it('fails closed on an out-of-bounds triage proposal', async () => {
    const gateway = new AiGateway([
      adapterWith(
        JSON.stringify({ priority: 'whenever', tags: [], sentiment: 'negative', reason: 'x' }),
      ),
    ])
    const result = await gateway.execute(execution('inbox.triage', null))
    expect(result.status).toBe('failed')
    expect(result.output).not.toEqual(expect.objectContaining({ priority: 'whenever' }))
  })

  it('returns a reply draft as a plain-text proposal', async () => {
    const gateway = new AiGateway([adapterWith('Thanks for flagging this — we are on it.')])
    const result = await gateway.execute(execution('inbox.reply-draft', null))
    expect(result.status).toBe('ready')
    expect(result.output).toBe('Thanks for flagging this — we are on it.')
  })

  it('validates draft bounds directly', () => {
    expect(() => validateProposalOutput(AI_TASKS['inbox.reply-draft'], '   ')).toThrow()
    expect(() =>
      validateProposalOutput(AI_TASKS['inbox.triage'], {
        priority: 'high',
        tags: ['a', 'b', 'c', 'd', 'e', 'f'],
        sentiment: 'neutral',
        reason: 'ok',
      }),
    ).toThrow()
    expect(() =>
      validateProposalOutput(AI_TASKS['inbox.triage'], {
        priority: 'high',
        tags: [],
        sentiment: 'neutral',
        reason: 'x'.repeat(281),
      }),
    ).toThrow()
  })
})
