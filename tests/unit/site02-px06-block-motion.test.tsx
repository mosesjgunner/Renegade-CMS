import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { resolveBlockMotion, setBlockMotion } from '../../src/modules/presentation/block-motion'
import { fromEditorData, toEditorData } from '../../src/modules/presentation/VisualEditor'
import {
  publishLayout,
  renderLayout,
  validateLayout,
  type BlockInteraction,
  type PageLayout,
} from '../../src/modules/public/page-builder'

const recipe: BlockInteraction = {
  trigger: 'viewport-enter',
  action: 'animate',
  target: 'self',
  duration: '150ms',
  recipe: 'reveal',
}
const other: BlockInteraction = {
  trigger: 'click',
  action: 'toggle',
  target: 'second',
}

function fixture(interactions?: readonly BlockInteraction[]): PageLayout {
  return {
    version: 1,
    id: 'px06-layout',
    siteId: 'site-a',
    path: '/px06',
    status: 'draft',
    themeId: 'neutral-starter',
    surface: 'page',
    slot: 'main',
    revision: 1,
    blocks: [
      {
        id: 'first',
        component: 'publisher.hero',
        componentVersion: 1,
        props: { title: 'Read this without JavaScript' },
        ...(interactions ? { interactions } : {}),
      },
      {
        id: 'second',
        component: 'publisher.hero',
        componentVersion: 1,
        props: { title: 'Second block' },
      },
    ],
  }
}

describe('SITE-02 PX-06 bounded block motion', () => {
  it('accepts only supported self animations and bounded durations', () => {
    expect(resolveBlockMotion([recipe])).toEqual({
      recipe: 'reveal',
      trigger: 'viewport-enter',
      ms: 150,
    })
    for (const bad of [
      { ...recipe, target: 'second' },
      { ...recipe, trigger: 'click' },
      { ...recipe, recipe: 'unknown' },
      { ...recipe, duration: '25s' },
      { ...recipe, selector: 'body' },
      other,
    ])
      expect(resolveBlockMotion([bad])).toBeUndefined()
    expect(resolveBlockMotion(Array(5).fill(recipe))).toBeUndefined()
  })

  it('does not follow target cycles or dangling references', () => {
    const cyclic = fixture([{ ...recipe, target: 'second' }])
    cyclic.blocks[1].interactions = [{ ...recipe, target: 'first' }]
    expect(renderToStaticMarkup(renderLayout(cyclic))).not.toContain('data-block-motion')
    const dangling = fixture([{ ...recipe, target: 'missing' }])
    expect(validateLayout(dangling).errors.join(' ')).toContain('missing')
  })

  it('round-trips editor motion and other rules through the normal publish contract', () => {
    const initial = fixture([other])
    const data = toEditorData(initial)
    data.content[0].props.__interactions = setBlockMotion([other], 'reveal')
    const saved = fromEditorData(initial, data)
    const published = publishLayout(saved, ['layout:publish'])
    expect(published.blocks[0].interactions).toEqual([other, recipe])
    expect(published.blocks[0].props).not.toHaveProperty('__interactions')
    const html = renderToStaticMarkup(renderLayout(published))
    expect(html).toContain('data-block-motion="reveal"')
    expect(html).toContain('Read this without JavaScript')
    expect(html).not.toContain('motionPending')
    expect(html).not.toContain('opacity:0')
  })

  it('clears supported motion without deleting unrelated rules or changing old markup', () => {
    const current = fixture([recipe, other])
    const data = toEditorData(current)
    data.content[0].props.__interactions = setBlockMotion(current.blocks[0].interactions, '') ?? []
    const saved = fromEditorData(current, data)
    expect(saved.blocks[0].interactions).toEqual([other])
    expect(renderToStaticMarkup(renderLayout(saved))).toBe(
      renderToStaticMarkup(renderLayout(fixture())),
    )
    expect(setBlockMotion([other, other, other, other], 'fade')).toHaveLength(4)
  })
})
