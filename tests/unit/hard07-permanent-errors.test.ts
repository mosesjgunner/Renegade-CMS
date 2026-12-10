import { describe, expect, it, vi } from 'vitest'
import { editorialPublishTask } from '@/modules/editorial/tasks'
import { qualityScanTask } from '@/modules/quality/tasks'
import { processPaymentEventTask } from '@/modules/commerce/tasks'

/**
 * HARD-07 F7-9: plain framework handlers must not spend their retry
 * ladder on permanent failures (record gone, contract mismatch). A
 * permanent failure completes in ONE attempt with a failure output —
 * in framework terms the handler resolves, so `totalTried` stays 1
 * and no `waitUntil` retry is ever scheduled. Transient conditions
 * still throw.
 */
describe('editorial-publish permanent failures (F7-9)', () => {
  const handler = editorialPublishTask.handler as unknown as (args: never) => Promise<unknown>

  it('a deleted scheduled-publish contract completes in one attempt with a failure output', async () => {
    const req = {
      payload: {
        find: vi.fn(async () => ({ docs: [] })),
        logger: { warn: vi.fn(), info: vi.fn() },
      },
    }
    const result = (await handler({
      input: { articleId: 'article-1', actorId: 'actor-1', key: 'key-gone' },
      req,
    } as never)) as { output: { articleId: string; published: boolean } }
    // Resolving (not throwing) is the whole point: the framework marks
    // the job complete after this single attempt — no retry, no
    // waitUntil, totalTried stays 1.
    expect(result.output).toEqual({ articleId: 'article-1', published: false })
  })

  it('an article mismatch against the contract completes with a failure output', async () => {
    const req = {
      payload: {
        find: vi.fn(async () => ({
          docs: [{ id: 'contract-1', article: 'article-other', status: 'scheduled' }],
        })),
        logger: { warn: vi.fn(), info: vi.fn() },
      },
    }
    const result = (await handler({
      input: { articleId: 'article-1', actorId: 'actor-1', key: 'key-1' },
      req,
    } as never)) as { output: { articleId: string; published: boolean } }
    expect(result.output).toEqual({ articleId: 'article-1', published: false })
  })
})

describe('quality-scan permanent failures (F7-9)', () => {
  const handler = qualityScanTask.handler as unknown as (args: never) => Promise<unknown>

  it('a deleted scan record completes with an empty summary instead of throwing', async () => {
    const req = {
      payload: {
        findByID: vi.fn(async () => {
          throw new Error('Not Found')
        }),
      },
    }
    const result = (await handler({ input: { scanId: 'scan-gone' }, req } as never)) as {
      output: Record<string, number>
    }
    expect(result.output).toEqual({ created: 0, updated: 0, reopened: 0, resolved: 0, findings: 0 })
  })
})

describe('commerce-process-payment-event permanent failures (F7-9)', () => {
  const handler = processPaymentEventTask.handler as unknown as (args: never) => Promise<unknown>

  it('a deleted payment-webhook inbox row completes instead of throwing into the retry ladder', async () => {
    const req = {
      payload: {
        findByID: vi.fn(async () => {
          throw new Error('Not Found')
        }),
      },
    }
    await expect(handler({ input: { webhookEventId: 'evt-gone' }, req } as never)).resolves.toEqual(
      { output: {} },
    )
  })

  it('an already-processed inbox still returns early (unchanged)', async () => {
    const req = {
      payload: {
        findByID: vi.fn(async () => ({ id: 'evt-1', processingState: 'processed' })),
      },
    }
    await expect(handler({ input: { webhookEventId: 'evt-1' }, req } as never)).resolves.toEqual({
      output: {},
    })
  })
})
