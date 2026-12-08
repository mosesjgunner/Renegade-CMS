import { describe, expect, it } from 'vitest'
import { aiContextReviewKey, workflowContextControls } from '@/modules/ai/context-review'
import { aiDestination, aiProposalStatus } from '@/modules/admin/ai-review-copy'

describe('UX-12 capability review', () => {
  it('only includes controlled sources for the workflows that use them', () => {
    expect(workflowContextControls('intelligence.taxonomy').includeSources).toBe(true)
    expect(workflowContextControls('intelligence.related-links').includeSources).toBe(true)
    expect(workflowContextControls('editor.improve-selection').includeSources).toBe(false)
    expect(workflowContextControls('media.alt-text').includeBrandVoice).toBe(false)
  })
  it('binds the preview to the exact site, task, source revision and context', () => {
    const sample = {
      siteId: 'A',
      task: 'intelligence.taxonomy',
      targetId: 'article',
      updatedAt: '2026-12-08',
      contextText: 'Original vocabulary',
    }
    const make = (changes = {}) =>
      aiContextReviewKey('local-test-secret-value', { ...sample, ...changes })
    const reviewed = make()
    expect(reviewed).toMatch(/^[a-f0-9]{64}$/)
    expect(make({ siteId: 'B' })).not.toBe(reviewed)
    expect(make({ task: 'intelligence.related-links' })).not.toBe(reviewed)
    expect(make({ updatedAt: '2026-12-09' })).not.toBe(reviewed)
    expect(make({ contextText: 'Current vocabulary' })).not.toBe(reviewed)
  })
  it('does not display provider URL userinfo, path or query, or imply a send on no-provider', () => {
    expect(aiDestination('https://fixture:hidden@example.test/path?key=private')).toBe(
      'https://example.test',
    )
    expect(aiDestination('file:///tmp/private')).toBe('Configured provider')
    expect(aiProposalStatus('no-provider')).toMatch(/nothing generated/)
    expect(aiProposalStatus('no-budget')).toMatch(/Budget limit/)
  })
})
