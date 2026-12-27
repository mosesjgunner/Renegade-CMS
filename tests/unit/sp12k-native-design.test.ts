import { describe, expect, it } from 'vitest'
import { designSuggestions, suggestNativeDesign } from '@/modules/presentation/design-suggestions'
import type { PageLayout } from '@/modules/public/page-builder'

const fixture = (): PageLayout => ({
  id: 'layout',
  siteId: 'site-a',
  version: 1,
  path: '/',
  status: 'published',
  surface: 'page',
  slot: 'main',
  themeId: 'neutral-starter',
  revision: 3,
  publishedRevision: 2,
  blocks: [
    {
      id: 'hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: {
        title: 'My real business',
        body: 'Original text',
        link: { id: 'route:contact', siteId: 'site-a', href: '/contact', label: 'Call me' },
      },
      style: { breakpoints: { mobile: { spacing: 'compact' } } },
    },
    {
      id: 'body',
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: { title: 'About us', body: 'Preserve this.' },
    },
  ],
})

describe('SP12K original no-provider design suggestions', () => {
  it('cycles distinct valid native designs without changing content, site, published revision or responsive overrides', () => {
    const original = fixture()
    const results = designSuggestions.map(({ id }) =>
      suggestNativeDesign({ layout: original, design: id }),
    )
    expect(new Set(results.map(({ proposal }) => JSON.stringify(proposal.blocks))).size).toBe(
      designSuggestions.length,
    )
    for (const { proposal } of results) {
      expect(proposal.siteId).toBe(original.siteId)
      expect(proposal.publishedRevision).toBe(original.publishedRevision)
      expect(proposal.revision).toBe(original.revision)
      expect(proposal.blocks[0].props.title).toBe(original.blocks[0].props.title)
      expect(proposal.blocks[0].props.link).toEqual(original.blocks[0].props.link)
      expect(proposal.blocks[0].style).toEqual(original.blocks[0].style)
      expect(proposal.blocks[1].props.body).toBe(original.blocks[1].props.body)
    }
    expect(original).toEqual(fixture())
  })
  it('locks exact original blocks or targets a single section and does not publish', () => {
    const original = fixture()
    const locked = suggestNativeDesign({
      layout: original,
      design: 'showcase',
      lockedBlockIds: ['hero'],
    })
    expect(locked.proposal.blocks[0]).toEqual(original.blocks[0])
    expect(locked.changedBlockIds).toEqual(['body'])
    const one = suggestNativeDesign({
      layout: original,
      design: 'showcase',
      selectedBlockId: 'hero',
    })
    expect(one.changedBlockIds).toEqual(['hero'])
    expect(one.proposal.blocks[1]).toEqual(original.blocks[1])
  })
  it('fails before suggesting from a retired or stale target', () => {
    expect(() =>
      suggestNativeDesign({ layout: { ...fixture(), isRetired: true }, design: 'editorial' }),
    ).toThrow()
    expect(() =>
      suggestNativeDesign({ layout: fixture(), design: 'editorial', lockedBlockIds: ['missing'] }),
    ).toThrow()
    expect(() =>
      suggestNativeDesign({
        layout: fixture(),
        design: 'editorial',
        selectedBlockId: 'other-site',
      }),
    ).toThrow()
  })
})
