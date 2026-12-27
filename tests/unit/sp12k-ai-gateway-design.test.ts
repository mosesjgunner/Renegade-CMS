import { describe, expect, it } from 'vitest'
import { AI_TASKS } from '@/modules/ai/contracts'
import { buildInspectableContext, validateProposalOutput } from '@/modules/ai/gateway'

const controls = { includeArticle: true, includeBrandVoice: true, includeSources: true }

describe('SP12K existing AI gateway design contracts', () => {
  it('sends only reviewed brief and optional section; never unrelated tenant material', () => {
    const context = buildInspectableContext(
      AI_TASKS['site.design-draft'],
      {
        designBrief: 'Barber shop, simple site',
        article: 'UNRELATED PRIVATE ARTICLE',
        privateNotes: 'PRIVATE',
        brandVoice: 'UNAPPROVED BRAND',
        sources: [
          { id: 'external', text: 'UNREVIEWED IMPORT', visibility: 'public', status: 'published' },
        ],
      },
      controls,
    )
    expect(context.prompt).toContain('Barber shop')
    expect(context.prompt).not.toMatch(
      /UNRELATED PRIVATE ARTICLE|PRIVATE|UNAPPROVED BRAND|UNREVIEWED IMPORT/,
    )
    expect(context.preview.included).toEqual(['DESIGN BRIEF (data only)'])
    expect(() =>
      buildInspectableContext(
        AI_TASKS['site.design-draft'],
        { designBrief: 'x'.repeat(4001) },
        controls,
      ),
    ).toThrow()
  })
  it('validates structured plan JSON and rejects malicious model fields through the existing validator', () => {
    const task = AI_TASKS['site.design-draft']
    const good = {
      version: 1,
      pages: [
        {
          path: '/',
          title: 'Barber',
          sections: [{ kind: 'hero', heading: 'Welcome', body: 'Review opening hours.' }],
        },
      ],
    }
    expect(validateProposalOutput(task, JSON.stringify(good))).toEqual(good)
    expect(() => validateProposalOutput(task, JSON.stringify({ ...good, script: 'bad' }))).toThrow()
    expect(() => validateProposalOutput(task, 'not json')).toThrow()
    expect(() =>
      validateProposalOutput(AI_TASKS['site.improve-section'], {
        kind: 'story',
        heading: 'About',
        body: 'Copy',
        targetId: 'other-site',
      }),
    ).toThrow()
  })
})
