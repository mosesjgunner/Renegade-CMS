/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest'
import {
  canTransitionContentStatus,
  guardContentStatusTransition,
} from '../../src/modules/editorial/content-transition-guard'

describe('HARD-06 F6-10 content status transition table', () => {
  it('names the legal and illegal direct edges', () => {
    expect(canTransitionContentStatus('draft', 'review')).toBe(true)
    expect(canTransitionContentStatus('draft', 'published')).toBe(true)
    expect(canTransitionContentStatus('approved', 'published')).toBe(true)
    expect(canTransitionContentStatus('scheduled', 'published')).toBe(true)
    expect(canTransitionContentStatus('published', 'archived')).toBe(true)
    expect(canTransitionContentStatus('published', 'updated')).toBe(true)
    expect(canTransitionContentStatus('archived', 'draft')).toBe(true)
    expect(canTransitionContentStatus('published', 'published')).toBe(true)
    // The two regressions this fix exists to refuse:
    expect(canTransitionContentStatus('published', 'draft')).toBe(false)
    expect(canTransitionContentStatus('archived', 'published')).toBe(false)
    expect(canTransitionContentStatus('published', 'review')).toBe(false)
    expect(canTransitionContentStatus('archived', 'review')).toBe(false)
    expect(canTransitionContentStatus('draft', 'rejected')).toBe(false)
  })

  const callHook = (args: {
    from: string
    to?: string
    user?: unknown
    context?: Record<string, unknown>
  }) =>
    (guardContentStatusTransition as any)({
      data: args.to === undefined ? {} : { status: args.to },
      originalDoc: { status: args.from },
      req: {
        user: args.user === undefined ? { id: 'editor-1' } : args.user,
        context: args.context ?? {},
      },
      operation: 'update',
    })

  it('rejects direct published -> draft and archived -> published writes', async () => {
    await expect(callHook({ from: 'published', to: 'draft' })).rejects.toThrow(
      'cannot move directly from published to draft',
    )
    await expect(callHook({ from: 'archived', to: 'published' })).rejects.toThrow(
      'cannot move directly from archived to published',
    )
  })

  it('allows ordinary direct writes and same-status updates', async () => {
    await expect(callHook({ from: 'draft', to: 'review' })).resolves.toEqual({
      status: 'review',
    })
    await expect(callHook({ from: 'published', to: 'archived' })).resolves.toEqual({
      status: 'archived',
    })
    await expect(callHook({ from: 'published' })).resolves.toEqual({})
  })

  it('keeps the editorial-workflow path and system writes unconstrained', async () => {
    await expect(
      callHook({
        from: 'published',
        to: 'draft',
        context: { editorialWorkflowAction: true },
      }),
    ).resolves.toEqual({ status: 'draft' })
    await expect(callHook({ from: 'archived', to: 'published', user: null })).resolves.toEqual({
      status: 'published',
    })
  })
})
