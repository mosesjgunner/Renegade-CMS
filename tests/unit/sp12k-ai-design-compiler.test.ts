import { describe, expect, it } from 'vitest'
import {
  compileAiDesignDrafts,
  compileAiSectionImprovement,
} from '@/modules/presentation/ai-design-compiler'
import type { PageLayout } from '@/modules/public/page-builder'

const anchor: PageLayout = {
  version: 1,
  id: 'home',
  siteId: 'site-a',
  path: '/',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  revision: 2,
  blocks: [],
}
const plan = {
  version: 1,
  pages: ['/', '/about'].map((path) => ({
    path,
    title: 'My real shop',
    sections: [
      {
        kind: 'hero',
        heading: 'Welcome',
        body: 'Review these facts.',
        assetSearch: 'blue bicycle',
      },
      { kind: 'story', heading: 'Our story', body: 'Original copy' },
      { kind: 'call-to-action', heading: 'Visit', body: 'Visit our shop' },
    ],
  })),
}

describe('SP12K compile safe AI output to editable native drafts', () => {
  it('creates native multi-page plans with allocated identity and no publication or asset download', () => {
    const drafts = compileAiDesignDrafts(anchor, plan, () => 'new-about')
    expect(
      drafts.map(({ layout }) => [layout.id, layout.path, layout.status, layout.siteId]),
    ).toEqual([
      ['home', '/', 'draft', 'site-a'],
      ['new-about', '/about', 'draft', 'site-a'],
    ])
    expect(drafts[0].layout.blocks.map((b) => b.component)).toEqual([
      'publisher.hero',
      'publisher.rich-content',
      'publisher.cta',
    ])
    expect(drafts[0].assetSuggestions).toEqual([{ blockId: 'ai-section-1', query: 'blue bicycle' }])
    expect(drafts[0].layout.blocks[0].props.media).toBeUndefined()
    expect(anchor.blocks).toEqual([])
    expect(() =>
      compileAiDesignDrafts({ ...anchor, status: 'published' }, plan, () => 'new'),
    ).toThrow()
    expect(() =>
      compileAiDesignDrafts({ ...anchor, blocks: drafts[0].layout.blocks }, plan, () => 'new'),
    ).toThrow()
  })

  it('changes only the reviewed section heading/body, leaving source links and other blocks unchanged', () => {
    const draft = compileAiDesignDrafts(anchor, plan, () => 'new-about')[0].layout
    draft.blocks[0].props.link = {
      id: 'route:about',
      siteId: 'site-a',
      href: '/about',
      label: 'About',
    }
    const improved = compileAiSectionImprovement(draft, 'ai-section-1', {
      kind: 'hero',
      heading: 'New heading',
      body: 'New copy',
    })
    expect(improved.blocks[0].props.link).toEqual(draft.blocks[0].props.link)
    expect(improved.blocks[0].props.title).toBe('New heading')
    expect(improved.blocks.slice(1)).toEqual(draft.blocks.slice(1))
    expect(draft.blocks[0].props.title).toBe('Welcome')
    expect(() =>
      compileAiSectionImprovement(draft, 'ai-section-1', {
        kind: 'story',
        heading: 'No',
        body: 'No',
      }),
    ).toThrow()
  })
})
