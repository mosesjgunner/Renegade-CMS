import { describe, expect, it } from 'vitest'

import {
  aiEditDraftHash,
  aiEditHistoryLine,
  aiEditUndoUpdate,
  aiEditUpdateFor,
  assertAiEditScope,
  emailIsAllowlisted,
  hashAiEditToken,
  plainTextToLexical,
} from '../../src/modules/ai-edit/contracts'
import { validateProposalOutput } from '../../src/modules/ai/gateway'
import { AI_TASKS } from '../../src/modules/ai/contracts'

describe('AI-EDIT slice 1 — scope gate (default 4)', () => {
  it('accepts hours/prices/announcement style content edits', () => {
    expect(assertAiEditScope({ kind: 'update-content', summary: 'Open 9–7 every day.' })).toEqual({
      kind: 'update-content',
      summary: 'Open 9–7 every day.',
    })
  })
  it('refuses layout, commerce, member, permission and publish changes', () => {
    for (const bad of [
      { kind: 'update-content', layout: 'new' },
      { kind: 'update-content', price: 10 },
      { kind: 'update-content', payment: 'x' },
      { kind: 'update-content', role: 'owner' },
      { kind: 'update-content', status: 'published' },
      { kind: 'update-content', slug: 'x' },
    ]) {
      expect(() => assertAiEditScope(bad)).toThrow()
    }
  })
  it('refuses unknown kinds and empty updates', () => {
    expect(() => assertAiEditScope({ kind: 'delete-everything' })).toThrow()
    expect(() => assertAiEditScope({ kind: 'update-content' })).toThrow()
    expect(() => assertAiEditScope({ kind: 'swap-image' })).toThrow()
    expect(() => assertAiEditScope({ kind: 'create-content', title: 'Hi' })).toThrow()
  })
  it('gateway validator enforces the same scope for the ai-edit task', () => {
    const task = AI_TASKS['ai-edit.content']
    expect(task).toBeTruthy()
    expect(
      validateProposalOutput(task, JSON.stringify({ kind: 'update-content', title: 'New' })),
    ).toEqual({ kind: 'update-content', title: 'New' })
    expect(() =>
      validateProposalOutput(task, JSON.stringify({ kind: 'update-content', status: 'published' })),
    ).toThrow()
  })
})

describe('AI-EDIT slice 1 — hash-bound approval (default 2, SOI-06 discipline)', () => {
  const base = {
    siteId: 'site-1',
    kind: 'update-content' as const,
    targetCollection: 'content',
    targetId: 'doc-1',
    targetUpdatedAt: '2026-12-28T00:00:00.000Z',
    proposal: { kind: 'update-content' as const, title: 'Shown title' },
  }
  it('is stable for the exact draft shown', () => {
    expect(aiEditDraftHash(base)).toBe(aiEditDraftHash({ ...base }))
  })
  it('changes when the draft, target, or target version changes', () => {
    const hash = aiEditDraftHash(base)
    expect(
      aiEditDraftHash({ ...base, proposal: { kind: 'update-content', title: 'Other' } }),
    ).not.toBe(hash)
    expect(aiEditDraftHash({ ...base, targetId: 'doc-2' })).not.toBe(hash)
    expect(aiEditDraftHash({ ...base, targetUpdatedAt: '2026-12-29T00:00:00.000Z' })).not.toBe(hash)
    expect(aiEditDraftHash({ ...base, siteId: 'site-2' })).not.toBe(hash)
  })
})

describe('AI-EDIT slice 1 — apply/undo shapes', () => {
  it('apply writes only slice-1 fields and never a status', () => {
    const update = aiEditUpdateFor(
      { kind: 'update-content', title: 'T', bodyText: 'One.\n\nTwo.' },
      {},
    )
    expect(Object.keys(update).sort()).toEqual(['body', 'title'])
    expect(update).not.toHaveProperty('status')
    const body = update.body as any
    expect(body.root.children).toHaveLength(2)
  })
  it('undo restores exactly the before snapshot fields', () => {
    const undo = aiEditUndoUpdate({ title: 'Old', summary: null, heroMedia: 'm1', status: 'x' })
    expect(undo).toEqual({ title: 'Old', summary: null, heroMedia: 'm1' })
  })
  it('plain text becomes a lexical document', () => {
    const doc = plainTextToLexical('Hello world') as any
    expect(doc.root.children[0].children[0].text).toBe('Hello world')
  })
})

describe('AI-EDIT slice 1 — email gate + history (defaults 3 + 6)', () => {
  it('allowlist matching is exact and case-insensitive', () => {
    expect(emailIsAllowlisted(' Owner@Example.com ', ['owner@example.com'])).toBe(true)
    expect(emailIsAllowlisted('owner@evil.example.com', ['owner@example.com'])).toBe(false)
    expect(emailIsAllowlisted('not-an-email', ['owner@example.com'])).toBe(false)
  })
  it('token hashes are deterministic and do not contain the token', () => {
    expect(hashAiEditToken('abc')).toBe(hashAiEditToken('abc'))
    expect(hashAiEditToken('abc')).not.toContain('abc')
  })
  it('history lines are plain words and honest about no-provider / cap states', () => {
    expect(
      aiEditHistoryLine({ status: 'no-provider', kind: 'update-content', prompt: 'x' }),
    ).toMatch(/No AI provider is connected/)
    expect(aiEditHistoryLine({ status: 'no-budget', kind: 'update-content', prompt: 'x' })).toMatch(
      /spending cap/,
    )
    expect(aiEditHistoryLine({ status: 'draft', kind: 'create-content', prompt: 'x' })).toMatch(
      /nothing on your site has changed/i,
    )
  })
})
