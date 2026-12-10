import { describe, expect, it } from 'vitest'
import type { AiAdapter, AiExecution } from '../../src/modules/ai/contracts'
import { AiGateway } from '../../src/modules/ai/gateway'
import { FixedWindowRateLimiter, parseRateLimitPerMinute } from '../../src/modules/ai/rate-limit'
import { providerDisclosureForEndpoint } from '../../src/modules/ai/provider-disclosure'
import {
  AgentToolRuntime,
  RENEGRADE_TOOL_MANIFESTS,
} from '../../src/modules/extensions/agent-runtime'
import type { ToolManifest } from '../../src/modules/extensions/contracts'
import { aiWorkflowUpdate, type AiWorkflowTarget } from '../../src/modules/ai/workflows'
import { summarizeOperatorEvents } from '../../src/modules/analytics/operator-report'
import { evaluateAudienceHealth } from '../../src/modules/audience/command-center-service'

// RC4-08 / RAI-00: every declared limit gets an executed negative test —
// the blocked call must produce no provider/tool invocation at all.

const connection: AiExecution['connection'] = {
  id: 'c1',
  siteId: 'site-1',
  providerKey: 'ai.openai-compatible',
  externalAccountId: 'acct',
  label: 'BYO',
  status: 'active',
  encryptedSecretRef: 'vault://c1',
  scopes: [],
  expiresAt: null,
  refreshMetadata: null,
  capabilities: [],
  lastHealthCheckAt: null,
  lastError: null,
  auditEventIds: [],
}

describe('RC4-08 gateway rate limit (RAI-00)', () => {
  it('blocks the (limit+1)th call in the window without invoking the adapter', async () => {
    let calls = 0
    const adapter: AiAdapter = {
      providerKey: 'ai.openai-compatible',
      supports: ['ai.text.rewrite', 'ai.text.structured'],
      complete: async () => {
        calls += 1
        return { output: 'A proposal.', inputTokens: 10, outputTokens: 5 }
      },
    }
    const limiter = new FixedWindowRateLimiter()
    const execution = (): AiExecution => ({
      connection,
      siteId: 'site-1',
      actorId: 'user-1',
      model: 'test-model',
      task: 'editor.tighten',
      context: { selection: 'Original draft' },
      controls: { includeArticle: false, includeBrandVoice: false, includeSources: false },
      permissions: ['ai.use'],
      budget: { perTaskUsd: 1, monthlyUsd: 10, spentThisMonthUsd: 0 },
      rateLimit: {
        requestsPerMinute: 2,
        consume: async (key, limit) => limiter.consume(key, limit),
      },
    })
    const gateway = new AiGateway([adapter])
    expect((await gateway.execute(execution())).status).toBe('ready')
    expect((await gateway.execute(execution())).status).toBe('ready')
    const blocked = await gateway.execute(execution())
    expect(blocked.status).toBe('rate-limited')
    expect(blocked.output).toBeNull()
    expect(calls).toBe(2)
  })

  it('scopes the window per actor: a second actor is not blocked by the first', async () => {
    let calls = 0
    const adapter: AiAdapter = {
      providerKey: 'ai.openai-compatible',
      supports: ['ai.text.rewrite', 'ai.text.structured'],
      complete: async () => {
        calls += 1
        return { output: 'ok', inputTokens: 10, outputTokens: 5 }
      },
    }
    const limiter = new FixedWindowRateLimiter()
    const execution = (actorId: string): AiExecution => ({
      connection,
      siteId: 'site-1',
      actorId,
      model: 'test-model',
      task: 'editor.tighten',
      context: { selection: 'Draft' },
      controls: { includeArticle: false, includeBrandVoice: false, includeSources: false },
      permissions: ['ai.use'],
      budget: { perTaskUsd: 1, monthlyUsd: 10, spentThisMonthUsd: 0 },
      rateLimit: { requestsPerMinute: 1, consume: async (k, l) => limiter.consume(k, l) },
    })
    const gateway = new AiGateway([adapter])
    expect((await gateway.execute(execution('user-a'))).status).toBe('ready')
    expect((await gateway.execute(execution('user-a'))).status).toBe('rate-limited')
    expect((await gateway.execute(execution('user-b'))).status).toBe('ready')
    expect(calls).toBe(2)
  })

  it('fails closed when the limiter errors', async () => {
    let calls = 0
    const adapter: AiAdapter = {
      providerKey: 'ai.openai-compatible',
      supports: ['ai.text.rewrite'],
      complete: async () => {
        calls += 1
        return { output: 'ok', inputTokens: 1, outputTokens: 1 }
      },
    }
    const result = await new AiGateway([adapter]).execute({
      connection,
      siteId: 'site-1',
      actorId: 'user-1',
      model: 'm',
      task: 'editor.tighten',
      context: { selection: 'Draft' },
      controls: { includeArticle: false, includeBrandVoice: false, includeSources: false },
      permissions: ['ai.use'],
      budget: { perTaskUsd: 1, monthlyUsd: 10, spentThisMonthUsd: 0 },
      rateLimit: {
        requestsPerMinute: 5,
        consume: async () => {
          throw new Error('store unavailable')
        },
      },
    })
    expect(result.status).toBe('rate-limited')
    expect(calls).toBe(0)
  })
})

describe('RC4-08 rate limit declaration parsing', () => {
  it('parses declared limits and rejects unparseable ones (fail closed)', () => {
    expect(parseRateLimitPerMinute('60/min')?.limit).toBe(60)
    expect(parseRateLimitPerMinute('10/minute')?.limit).toBe(10)
    expect(parseRateLimitPerMinute('2/s')?.limit).toBe(120)
    expect(parseRateLimitPerMinute('unlimited')).toBeNull()
    expect(parseRateLimitPerMinute('')).toBeNull()
    expect(parseRateLimitPerMinute('0/min')).toBeNull()
    expect(parseRateLimitPerMinute('-5/min')).toBeNull()
  })
})

const manifest = (overrides: Partial<ToolManifest>): ToolManifest => ({
  name: 'test.tool',
  version: 1,
  input: {},
  output: {},
  permission: 'test.use',
  dataSensitivity: 'staff',
  rateLimit: '2/min',
  idempotency: 'none',
  approval: 'never',
  timeoutMs: 50,
  audit: 'required',
  rollback: 'none',
  ...overrides,
})
const run = () => ({ id: 'run-1', agentId: 'agent-1', status: 'running' as const, toolCalls: [] })

describe('RC4-08 agent tool enforcement (RAI-00)', () => {
  it('enforces the declared rate limit: the (limit+1)th call never executes', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({}),
        execute: async () => {
          executions += 1
          return { ok: true }
        },
      },
    })
    const first = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
    const second = await runtime.invoke(first.run, 'test.tool', {}, ['test.use'])
    const third = await runtime.invoke(second.run, 'test.tool', {}, ['test.use'])
    expect(executions).toBe(2)
    expect(third.run.toolCalls.at(-1)?.status).toBe('rate-limited')
  })

  it('does not reset the rate-limit window for a fresh run of the same agent', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({}),
        execute: async () => {
          executions += 1
          return { ok: true }
        },
      },
    })
    const freshRun = (id: string, agentId = 'agent-1') => ({ ...run(), id, agentId })
    await runtime.invoke(freshRun('run-a'), 'test.tool', {}, ['test.use'])
    await runtime.invoke(freshRun('run-b'), 'test.tool', {}, ['test.use'])
    const third = await runtime.invoke(freshRun('run-c'), 'test.tool', {}, ['test.use'])
    expect(executions).toBe(2)
    expect(third.run.toolCalls.at(-1)?.status).toBe('rate-limited')
    const otherAgent = await runtime.invoke(freshRun('run-d', 'agent-2'), 'test.tool', {}, [
      'test.use',
    ])
    expect(executions).toBe(3)
    expect(otherAgent.run.status).toBe('completed')
  })

  it('aborts a hanging tool at its declared timeout and marks the outcome unknown', async () => {
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: '60/min', timeoutMs: 20 }),
        execute: () => new Promise(() => {}),
      },
    })
    const result = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
    const call = result.run.toolCalls.at(-1)
    expect(call?.status).toBe('timed-out')
    expect(call?.outcomeUnknown).toBe(true)
    expect(call?.output).toBeUndefined()
  })

  it('fails closed on an unparseable rate limit declaration', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: 'whenever' }),
        execute: async () => {
          executions += 1
          return {}
        },
      },
    })
    const result = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
    expect(result.run.status).toBe('denied')
    expect(executions).toBe(0)
  })

  it('dedupes idempotent calls within the run: same key executes once', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: '60/min', idempotency: 'required' }),
        execute: async () => {
          executions += 1
          return { n: executions }
        },
      },
    })
    const first = await runtime.invoke(run(), 'test.tool', {}, ['test.use'], {
      idempotencyKey: 'k-1',
    })
    const second = await runtime.invoke(first.run, 'test.tool', {}, ['test.use'], {
      idempotencyKey: 'k-1',
    })
    expect(executions).toBe(1)
    expect(second.run.status).toBe('completed')
    // A keyless call for a required-idempotency manifest is refused:
    // it cannot be deduped, so it must not execute at all.
    const keyless = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
    expect(keyless.run.status).toBe('denied')
    expect(keyless.run.toolCalls.at(-1)?.status).toBe('denied')
    expect(executions).toBe(1)
  })

  it('binds the idempotency key to its input: same key, different input is denied (HARD-06 F6-3)', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: '60/min', idempotency: 'required' }),
        execute: async (input) => {
          executions += 1
          return { orderId: String(input.orderId), n: executions }
        },
      },
    })
    const first = await runtime.invoke(run(), 'test.tool', { orderId: 'o-1' }, ['test.use'], {
      idempotencyKey: 'k-bind',
    })
    expect(first.run.status).toBe('completed')
    // True match: replays without re-executing and carries the prior output.
    const replay = await runtime.invoke(first.run, 'test.tool', { orderId: 'o-1' }, ['test.use'], {
      idempotencyKey: 'k-bind',
    })
    expect(replay.run.status).toBe('completed')
    expect(replay.run.toolCalls.at(-1)?.output).toEqual({ orderId: 'o-1', n: 1 })
    expect(executions).toBe(1)
    // Same key, different input: denied, executor untouched, no output replayed.
    const reuse = await runtime.invoke(replay.run, 'test.tool', { orderId: 'o-2' }, ['test.use'], {
      idempotencyKey: 'k-bind',
    })
    expect(reuse.run.status).toBe('denied')
    expect(reuse.run.toolCalls.at(-1)?.status).toBe('denied')
    expect(reuse.run.toolCalls.at(-1)?.output).toBeUndefined()
    expect(executions).toBe(1)
  })

  it('refuses a keyless required-idempotency call without executing', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: '60/min', idempotency: 'required' }),
        execute: async () => {
          executions += 1
          return { ok: true }
        },
      },
    })
    const result = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
    expect(result.run.status).toBe('denied')
    expect(result.run.toolCalls.at(-1)?.status).toBe('denied')
    expect(executions).toBe(0)
  })

  it('refuses a keyless required-idempotency call for a payments.refund-shaped manifest before approval', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'payments.refund': {
        manifest: { ...RENEGRADE_TOOL_MANIFESTS[2], approval: 'never' },
        execute: async () => {
          executions += 1
          return {}
        },
      },
    })
    const result = await runtime.invoke(run(), 'payments.refund', { orderId: 'o-1' }, [
      'payments.refund',
    ])
    expect(result.run.status).toBe('denied')
    expect(result.run.toolCalls.at(-1)?.status).toBe('denied')
    expect(executions).toBe(0)
  })

  it('still executes keyless calls when idempotency is not required', async () => {
    for (const idempotency of ['supported', 'none'] as const) {
      let executions = 0
      const runtime = new AgentToolRuntime({
        'test.tool': {
          manifest: manifest({ rateLimit: '60/min', idempotency }),
          execute: async () => {
            executions += 1
            return { ok: true }
          },
        },
      })
      const result = await runtime.invoke(run(), 'test.tool', {}, ['test.use'])
      expect(result.run.status).toBe('completed')
      expect(executions).toBe(1)
    }
  })

  it('keeps the approval gate ahead of execution for the refund manifest', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'payments.refund': {
        manifest: RENEGRADE_TOOL_MANIFESTS[2],
        execute: async () => {
          executions += 1
          return {}
        },
      },
    })
    const result = await runtime.invoke(
      run(),
      'payments.refund',
      { orderId: 'o-1' },
      ['payments.refund'],
      { idempotencyKey: 'refund-1' },
    )
    expect(result.run.status).toBe('awaiting-approval')
    expect(result.approval?.status).toBe('pending')
    expect(executions).toBe(0)
  })

  it('records a pre-aborted invocation as cancelled without executing', async () => {
    let executions = 0
    const runtime = new AgentToolRuntime({
      'test.tool': {
        manifest: manifest({ rateLimit: '60/min' }),
        execute: async () => {
          executions += 1
          return {}
        },
      },
    })
    const controller = new AbortController()
    controller.abort()
    const result = await runtime.invoke(run(), 'test.tool', {}, ['test.use'], {
      signal: controller.signal,
    })
    expect(result.run.toolCalls.at(-1)?.status).toBe('cancelled')
    expect(executions).toBe(0)
  })
})

describe('RC4-08 provider data-trade disclosure', () => {
  it('names the Google free-tier training trade and Groq non-retention', () => {
    const google = providerDisclosureForEndpoint('https://generativelanguage.googleapis.com/v1beta')
    expect(google?.knownFreeTier).toBe(true)
    expect(google?.dataTrade).toContain('training data')
    const groq = providerDisclosureForEndpoint('https://api.groq.com/openai/v1')
    expect(groq?.dataTrade).toContain('does not retain')
    const local = providerDisclosureForEndpoint('http://127.0.0.1:11434')
    expect(local?.dataTrade).toContain('do not leave your server')
    const generic = providerDisclosureForEndpoint('https://api.example.com/v1')
    expect(generic?.knownFreeTier).toBe(false)
    expect(providerDisclosureForEndpoint('not a url')).toBeNull()
  })
})

describe('RC4-08 taxonomy / related-links apply validation (#59)', () => {
  const target = (allowedSets: AiWorkflowTarget['allowedSets']): AiWorkflowTarget => ({
    task: 'intelligence.taxonomy',
    collection: 'content',
    doc: { id: 'content-1', body: null },
    siteId: 'site-1',
    publicationId: null,
    original: null,
    context: {},
    updatedAt: '2026-12-05T00:00:00.000Z',
    allowedSets,
  })
  it('accepts prefixed source IDs and writes bare vocabulary IDs', () => {
    const update = aiWorkflowUpdate(
      target({ taxonomy: { categories: ['cat-1'], topics: ['top-1'], tags: [] } }),
      { categories: ['category:cat-1'], topics: ['top-1'], tags: [] },
    )
    expect(update).toEqual({ categories: ['cat-1'], topics: ['top-1'], tags: [] })
  })
  it('rejects a term outside the site vocabulary (no cross-site suggestions)', () => {
    expect(() =>
      aiWorkflowUpdate(target({ taxonomy: { categories: [], topics: [], tags: [] } }), {
        categories: ['category:other-site-term'],
        topics: [],
        tags: [],
      }),
    ).toThrow('outside this site')
  })
  it('rejects related links outside the fresh candidate set', () => {
    const relatedTarget: AiWorkflowTarget = {
      ...target(undefined),
      task: 'intelligence.related-links',
      allowedSets: { relatedCandidates: ['content-2'] },
    }
    expect(aiWorkflowUpdate(relatedTarget, { related: ['content-2'] })).toEqual({
      relatedContent: ['content-2'],
    })
    expect(() => aiWorkflowUpdate(relatedTarget, { related: ['content-9'] })).toThrow(
      'outside this site',
    )
  })
})

describe('RC4-08 analytics truthfulness', () => {
  it('reports no reconciliation when nothing was compared to a provider report', () => {
    const { financialSummary, campaignFunnels } = summarizeOperatorEvents(
      [],
      [
        {
          id: 'order-1',
          state: 'paid',
          receipt: { receiptNumber: 'R-1' },
          amountMinor: '1200',
          currency: 'USD',
        },
      ],
    )
    expect(financialSummary[0].grossMinor).toBe('1200')
    expect(financialSummary[0].reconciledMinor).toBeNull()
    expect(financialSummary[0].unreconciledMinor).toBe('1200')
    expect(financialSummary[0].reconciliationRatePct).toBeNull()
    expect(campaignFunnels).toEqual([])
  })

  it('does not fabricate an impressions stage in campaign funnels', () => {
    const events = [
      {
        eventType: 'page_view',
        anonymousHash: 'subject-1',
        occurredAt: '2026-12-01T00:00:00.000Z',
        context: { utm: { utm_campaign: 'launch' } },
      },
    ]
    const { campaignFunnels } = summarizeOperatorEvents(events, [])
    expect(campaignFunnels[0].landings).toBe(1)
    expect('impressions' in campaignFunnels[0]).toBe(false)
  })

  it('marks unmeasured health signals unknown instead of normal-zero', () => {
    const health = evaluateAudienceHealth({
      siteId: 'site-1',
      emailProviderStatus: 'healthy',
      emailProviderName: 'SMTP',
      spfVerified: true,
      dkimVerified: true,
      dmarcVerified: true,
      tlsVerified: null,
      telecomProviderStatus: 'healthy',
      telecomProviderName: 'Twilio',
      telecomOutboundAllowed: true,
      totalSentRecently: 100,
      hardBouncesRecently: 1,
      complaintsRecently: 0,
      queueAgeMinutesMax: null,
      webhookLagSecondsMax: null,
      staleSegmentCount: null,
      invalidFormCount: null,
      failingAutomationsCount: null,
    })
    expect(health.metrics.queueAgeMinutes.currentValue).toBeNull()
    expect(health.metrics.queueAgeMinutes.severity).toBe('unknown')
    expect(health.metrics.queueAgeMinutes.formattedValue).toBe('Not measured')
    expect(health.metrics.staleSegmentCount.severity).toBe('unknown')
    expect(health.providers.email.tlsVerified).toBeNull()
    expect(health.remediationsAvailable).toEqual([])
  })
})
