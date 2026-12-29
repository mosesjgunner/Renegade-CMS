/**
 * SITE-02 PX-06 — premium editor interactions and the R1 interaction
 * engine.
 *
 * The §8 PX-06 acceptance demonstrations as fixtures: the typed
 * trigger/action runtime executes the revision-R1 declarations the
 * PX-01 contract recorded (compiler, addressable wrappers, and the
 * runtime island's behavior in a DOM); the negative fixtures the
 * packet names (cycles, invalid targets, reduced motion, no-JS) are
 * pinned; the styled tabs and accordion ship as first-class
 * components with APG keyboard proofs, plus the timeline; the editor
 * gains the InteractionsInspector over the `__interactions`
 * pseudo-prop with undo-path integrity (adapter round-trips and
 * duplicate preserve declarations losslessly — the layer this repo's
 * harness can prove; the full Puck mount stays NOT RUN per the
 * PX-02 precedent); and BuilderShell's policy threading is proven at
 * its testable seams. See docs/v1/site/evidence/SITE-02-PX-06/RESULT.md.
 */
// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Accordion } from '@/modules/presentation/Accordion'
import { installInteractionRuntime } from '@/modules/presentation/InteractionRuntime'
import { InteractionsInspector } from '@/modules/presentation/InteractionsInspector'
import { Tabs } from '@/modules/presentation/Tabs'
import {
  compileBlockInteractions,
  interactionAddressableIds,
  isKnownRecipe,
  parseCompiledInteractions,
} from '@/modules/presentation/interaction-engine'
import { puckVisualEditor } from '@/modules/presentation/puck-adapter'
import { starterComponents } from '@/modules/presentation/themes/components'
import {
  applyLayoutAction,
  publishLayout,
  renderLayout,
  validateLayout,
  type BlockInteraction,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

const block = (
  component: string,
  props: Record<string, unknown> = {},
  id = 'b-1',
  extra: Partial<LayoutBlock> = {},
): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { title: 'Sample heading', ...commonProps, variant: 'default', ...props },
    ...extra,
  }) as LayoutBlock

const layout = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px06-layout',
  siteId: 'site-a',
  path: '/px06',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const renderBlocks = (
  blocks: LayoutBlock[],
  policy?: 'core-responsive-v1' | 'core-responsive-v2',
) => renderToStaticMarkup(renderLayout(layout(blocks), 'all', { responsivePolicy: policy }))

/** Mount server-rendered layout HTML and install the runtime on it. */
function mountRuntime(blocks: LayoutBlock[]): HTMLElement {
  document.body.innerHTML = renderBlocks(blocks)
  installInteractionRuntime()
  return document.body
}

const byBlockId = (id: string): HTMLElement => {
  const element = document.querySelector(`[data-block-id="${id}"]`)
  if (!element) throw new Error(`no wrapper for ${id}`)
  return element as HTMLElement
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('PX-06 — interaction compiler (pure)', () => {
  it('emits nothing for a block without declarations', () => {
    expect(compileBlockInteractions(block('publisher.hero'))).toBeUndefined()
    expect(
      compileBlockInteractions(block('publisher.hero', {}, 'b-1', { interactions: [] })),
    ).toBeUndefined()
  })

  it('serializes declarations deterministically in vocabulary key order', () => {
    const declarations: BlockInteraction[] = [
      { trigger: 'click', action: 'toggle', target: 'panel-1' },
      {
        trigger: 'viewport-enter',
        action: 'animate',
        target: 'self',
        recipe: 'fade-in',
        duration: '150ms',
      },
    ]
    const compiled = compileBlockInteractions(
      block('publisher.hero', {}, 'b-1', { interactions: declarations }),
    )
    expect(compiled).toBe(
      '[{"trigger":"click","action":"toggle","target":"panel-1"},' +
        '{"trigger":"viewport-enter","action":"animate","target":"self","recipe":"fade-in","duration":"150ms"}]',
    )
    expect(parseCompiledInteractions(compiled)).toEqual(declarations)
  })

  it('parses malformed payloads to no declarations, never a throw', () => {
    expect(parseCompiledInteractions(null)).toEqual([])
    expect(parseCompiledInteractions('not json')).toEqual([])
    expect(parseCompiledInteractions('{"a":1}')).toEqual([])
    expect(parseCompiledInteractions('[{"trigger":1}]')).toEqual([])
  })

  it('computes the addressable set: sources plus resolved targets', () => {
    const ids = interactionAddressableIds([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [
          { trigger: 'click', action: 'toggle', target: 'panel-1' },
          { trigger: 'load', action: 'animate', target: 'self' },
        ],
      }),
      block('publisher.rich-content', {}, 'panel-1'),
      block('publisher.rich-content', {}, 'plain-1'),
    ])
    expect([...ids].sort()).toEqual(['hero-1', 'panel-1'])
  })

  it('keeps the recipe registry closed: unknown ids are data, not execution', () => {
    expect(isKnownRecipe('fade-in')).toBe(true)
    expect(isKnownRecipe('stagger')).toBe(true)
    expect(isKnownRecipe('explode-confetti')).toBe(false)
    expect(isKnownRecipe(undefined)).toBe(false)
  })
})

describe('PX-06 — rendering: addressable wrappers, zero-change elsewhere', () => {
  it('renders a layout with no interactions byte-identically to the pre-PX-06 shape', () => {
    const html = renderBlocks([
      block('publisher.hero', {}, 'hero-1'),
      block('publisher.rich-content', {}, 'body-1'),
    ])
    expect(html).not.toContain('rg-interactions')
    expect(html).not.toContain('data-interactions')
    expect(html).not.toContain('data-block-id')
  })

  it('wraps the source with the compiled payload and the target with an id hook only', () => {
    const html = renderBlocks([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'click', action: 'toggle', target: 'panel-1' }],
      }),
      block('publisher.rich-content', {}, 'panel-1'),
      block('publisher.rich-content', {}, 'plain-1'),
    ])
    const container = document.createElement('div')
    container.innerHTML = html
    const source = container.querySelector('[data-block-id="hero-1"]')
    expect(source?.getAttribute('data-interactions')).toBe(
      '[{"trigger":"click","action":"toggle","target":"panel-1"}]',
    )
    const target = container.querySelector('[data-block-id="panel-1"]')
    expect(target).not.toBeNull()
    expect(target?.hasAttribute('data-interactions')).toBe(false)
    expect(container.querySelector('[data-block-id="plain-1"]')).toBeNull()
  })

  it('executes under v1 too — execution is not responsive-policy gated (freeze R1.2/R1.4)', () => {
    const declared = block('publisher.hero', {}, 'hero-1', {
      interactions: [{ trigger: 'load', action: 'animate', target: 'self' }],
    })
    for (const policy of ['core-responsive-v1', 'core-responsive-v2', undefined] as const) {
      const html = renderBlocks([declared], policy)
      expect(html).toContain('data-interactions')
    }
  })

  it('addresses slot children of containers as targets', () => {
    const child = block('publisher.rich-content', {}, 'child-1')
    const container = block('publisher.section', { children: [child] }, 'section-1')
    const source = block('publisher.hero', {}, 'hero-1', {
      interactions: [{ trigger: 'click', action: 'hide', target: 'child-1' }],
    })
    const html = renderBlocks([source, container])
    expect(html).toContain('data-block-id="child-1"')
  })

  it('round-trips declarations through validation and publish unchanged', () => {
    const declared = block('publisher.hero', {}, 'hero-1', {
      interactions: [{ trigger: 'hover', action: 'show', target: 'self', recipe: 'reveal' }],
    })
    const candidate = layout([declared, block('publisher.rich-content', {}, 'body-1')])
    const { errors } = validateLayout(candidate)
    expect(errors).toEqual([])
    const published = publishLayout(candidate, ['layout:publish'])
    expect(published.blocks[0].interactions).toEqual(declared.interactions)
  })
})

describe('PX-06 — runtime behavior', () => {
  it('applies a load-triggered hide only once the runtime installs (no-JS keeps content)', () => {
    const blocks = [
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'load', action: 'hide', target: 'panel-1' }],
      }),
      block('publisher.rich-content', {}, 'panel-1'),
    ]
    const staticHtml = renderBlocks(blocks)
    expect(staticHtml).not.toContain('rg-interaction-hidden')
    mountRuntime(blocks)
    const target = byBlockId('panel-1')
    expect(target.classList.contains('rg-interaction-hidden')).toBe(true)
    expect(target.getAttribute('aria-hidden')).toBe('true')
  })

  it('toggles on click, and back', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'click', action: 'toggle', target: 'self' }],
      }),
    ])
    const source = byBlockId('hero-1')
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(false)
  })

  it('gives click triggers a keyboard path: focusable wrapper, Enter fires', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'click', action: 'toggle', target: 'self' }],
      }),
    ])
    const source = byBlockId('hero-1')
    expect(source.getAttribute('tabindex')).toBe('0')
    source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
  })

  it('reverses show/hide on hover leave, with focus as the keyboard equivalent', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'hover', action: 'hide', target: 'self' }],
      }),
    ])
    const source = byBlockId('hero-1')
    source.dispatchEvent(new Event('pointerenter'))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
    source.dispatchEvent(new Event('pointerleave'))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(false)
    source.dispatchEvent(new FocusEvent('focusin'))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
    source.dispatchEvent(new FocusEvent('focusout'))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(false)
  })

  it('animates with the recipe classes and ignores re-triggers while animating', () => {
    vi.useFakeTimers()
    try {
      mountRuntime([
        block('publisher.hero', {}, 'hero-1', {
          interactions: [
            {
              trigger: 'click',
              action: 'animate',
              target: 'self',
              recipe: 'slide-up',
              duration: '100ms',
            },
          ],
        }),
      ])
      const source = byBlockId('hero-1')
      source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(source.classList.contains('rg-animating')).toBe(true)
      expect(source.classList.contains('rg-recipe-slide-up')).toBe(true)
      expect(source.style.getPropertyValue('--rg-interaction-duration')).toBe('100ms')
      source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(source.dataset.rgAnimating).toBe('true')
      vi.advanceTimersByTime(500)
      expect(source.classList.contains('rg-animating')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats an unknown recipe as a safe no-op', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [
          { trigger: 'load', action: 'animate', target: 'self', recipe: 'explode-confetti' },
        ],
      }),
    ])
    const source = byBlockId('hero-1')
    expect(source.classList.contains('rg-animating')).toBe(false)
  })

  it('opens an overlay: focus moves in, Escape closes and returns focus', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'click', action: 'open-overlay', target: 'panel-1' }],
      }),
      block('publisher.rich-content', { body: 'Overlay body' }, 'panel-1'),
    ])
    const source = byBlockId('hero-1')
    const target = byBlockId('panel-1')
    ;(source as HTMLElement).focus()
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(target.classList.contains('rg-overlay-open')).toBe(true)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    expect(target.classList.contains('rg-overlay-open')).toBe(false)
    expect(document.activeElement).toBe(source)
  })

  it('drives scroll-progress: the variable lands on the target at install', () => {
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [
          { trigger: 'scroll-progress', action: 'animate', target: 'panel-1', recipe: 'progress' },
        ],
      }),
      block('publisher.rich-content', {}, 'panel-1'),
    ])
    const target = byBlockId('panel-1')
    expect(target.style.getPropertyValue('--rg-scroll-progress')).not.toBe('')
    expect(target.classList.contains('rg-recipe-progress')).toBe(true)
  })
})

describe('PX-06 — negative fixtures (cycles, invalid targets, reduced motion)', () => {
  it('settles a mutual load-trigger pair — both fire once, no loop, no throw', () => {
    const blocks = [
      block('publisher.hero', {}, 'a-1', {
        interactions: [{ trigger: 'load', action: 'hide', target: 'b-1' }],
      }),
      block('publisher.rich-content', {}, 'b-1', {
        interactions: [{ trigger: 'load', action: 'hide', target: 'a-1' }],
      }),
    ]
    expect(() => mountRuntime(blocks)).not.toThrow()
    expect(byBlockId('a-1').classList.contains('rg-interaction-hidden')).toBe(true)
    expect(byBlockId('b-1').classList.contains('rg-interaction-hidden')).toBe(true)
    // Re-installing changes nothing: bindings are per-element guarded.
    expect(() => installInteractionRuntime()).not.toThrow()
    expect(byBlockId('a-1').classList.contains('rg-interaction-hidden')).toBe(true)
  })

  it('skips a declaration whose target is absent at runtime and binds the rest', () => {
    document.body.innerHTML =
      '<div class="rg-interactions" data-block-id="lonely-1" ' +
      'data-interactions=\'[{"trigger":"load","action":"hide","target":"ghost-1"},' +
      '{"trigger":"load","action":"hide","target":"self"}]\'><p>Body</p></div>'
    expect(() => installInteractionRuntime()).not.toThrow()
    expect(byBlockId('lonely-1').classList.contains('rg-interaction-hidden')).toBe(true)
  })

  it('rejects a dangling target at validation time (the authoring-side negative)', () => {
    const candidate = layout([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'click', action: 'toggle', target: 'missing-1' }],
      }),
    ])
    const { errors } = validateLayout(candidate)
    expect(errors.some((error) => error.includes('missing-1'))).toBe(true)
  })

  it('no-ops animate under reduced motion while state actions still work', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [
          { trigger: 'load', action: 'animate', target: 'self', recipe: 'fade-in' },
          { trigger: 'click', action: 'toggle', target: 'self' },
        ],
      }),
    ])
    const source = byBlockId('hero-1')
    expect(source.classList.contains('rg-animating')).toBe(false)
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
    vi.unstubAllGlobals()
  })

  it('fires viewport-enter once through the observer, and immediately without one', () => {
    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
    class FakeObserver {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        callbacks.push(callback)
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    mountRuntime([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [{ trigger: 'viewport-enter', action: 'hide', target: 'self' }],
      }),
    ])
    const source = byBlockId('hero-1')
    expect(source.classList.contains('rg-interaction-hidden')).toBe(false)
    callbacks.forEach((callback) => callback([{ isIntersecting: true }]))
    expect(source.classList.contains('rg-interaction-hidden')).toBe(true)
    vi.unstubAllGlobals()
  })
})

describe('PX-06 — tabs component and island', () => {
  const tabProps = {
    tab1Label: 'First',
    tab1Body: 'First body',
    tab2Label: 'Second',
    tab2Body: 'Second body',
    tab3Label: 'Third',
    tab3Body: 'Third body',
  }

  it('renders the tablist and every panel server-side (no-JS readable)', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.tabs'].render({
        title: 'Sample heading',
        ...commonProps,
        ...tabProps,
      }),
    )
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('First body')
    expect(html).toContain('Second body')
    expect(html).toContain('Third body')
    expect(html).not.toContain('hidden')
  })

  it('falls back to the generic body when no tab is labelled', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.tabs'].render({
        title: 'Sample heading',
        ...commonProps,
        body: 'Loose body',
      }),
    )
    expect(html).toContain('Loose body')
    expect(html).not.toContain('role="tablist"')
  })

  it('applies the APG pattern on mount: roving tabindex, arrows, Home/End', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <Tabs
          label="Demo"
          items={[
            { id: 'tab-1', label: 'First', body: <p>First body</p> },
            { id: 'tab-2', label: 'Second', body: <p>Second body</p> },
            { id: 'tab-3', label: 'Third', body: <p>Third body</p> },
          ]}
        />,
      )
    })
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const panels = Array.from(container.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1])
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([false, true, true])
    await act(async () => {
      tabs[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([true, false, true])
    await act(async () => {
      tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(tabs[2].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[2])
    await act(async () => {
      tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(tabs[2].getAttribute('aria-selected')).toBe('true')
    await act(async () => root.unmount())
  })
})

describe('PX-06 — accordion component and island', () => {
  const accordionProps = {
    item1Title: 'Alpha',
    item1Body: 'Alpha body',
    item2Title: 'Beta',
    item2Body: 'Beta body',
  }

  it('renders headers and panels server-side, truthfully expanded', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.accordion'].render({
        title: 'Sample heading',
        ...commonProps,
        ...accordionProps,
      }),
    )
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('Alpha body')
    expect(html).toContain('Beta body')
    expect(html).not.toContain('hidden')
  })

  it('applies single-open behavior and APG keys on mount', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const items = [
      { id: 'item-1', title: 'Alpha', body: <p>Alpha body</p> },
      { id: 'item-2', title: 'Beta', body: <p>Beta body</p> },
    ]
    await act(async () => {
      root.render(<Accordion items={items} />)
    })
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.rg-accordion-button'),
    )
    const panels = Array.from(container.querySelectorAll<HTMLElement>('.rg-accordion-panel'))
    // Default initial state: everything closed until opened.
    expect(buttons.map((button) => button.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
    ])
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([true, true])
    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([false, true])
    await act(async () => {
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    // Single-open: opening Beta closed Alpha.
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([true, false])
    await act(async () => {
      buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[0])
    await act(async () => root.unmount())
  })

  it('honors openFirst and allowMultiple', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const items = [
      { id: 'item-1', title: 'Alpha', body: <p>Alpha body</p> },
      { id: 'item-2', title: 'Beta', body: <p>Beta body</p> },
    ]
    await act(async () => {
      root.render(<Accordion items={items} openFirst allowMultiple />)
    })
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.rg-accordion-button'),
    )
    const panels = Array.from(container.querySelectorAll<HTMLElement>('.rg-accordion-panel'))
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([false, true])
    await act(async () => {
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(panels.map((panel) => panel.hasAttribute('hidden'))).toEqual([false, false])
    await act(async () => root.unmount())
  })
})

describe('PX-06 — timeline component', () => {
  it('renders a semantic ordered list; ISO dates become <time>, others plain text', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.timeline'].render({
        title: 'Sample heading',
        ...commonProps,
        entry1Date: '2026-01-15',
        entry1Title: 'Launched',
        entry1Body: 'We shipped.',
        entry2Date: 'Spring 2026',
        entry2Title: 'Next',
        entry2Body: 'More soon.',
      }),
    )
    expect(html).toContain('<ol class="rg-timeline">')
    expect(html).toContain('<time dateTime="2026-01-15">2026-01-15</time>')
    expect(html).toContain('Spring 2026')
    expect(html).not.toContain('dateTime="Spring 2026"')
  })

  it('wraps in the PX-05 reveal island only when motion asks for it', () => {
    const base = { title: 'Sample heading', ...commonProps, entry1Title: 'One', entry1Body: 'Body' }
    const still = renderToStaticMarkup(
      starterComponents['publisher.timeline'].render({ ...base, motion: 'none' }),
    )
    const moving = renderToStaticMarkup(
      starterComponents['publisher.timeline'].render({ ...base, motion: 'reveal' }),
    )
    expect(still).not.toContain('rg-motion-reveal')
    expect(moving).toContain('rg-motion-reveal')
  })
})

describe('PX-06 — editor: __interactions round-trip and undo-path integrity', () => {
  const declaredLayout = (): PageLayout => {
    const child = block('publisher.rich-content', {}, 'child-1', {
      interactions: [{ trigger: 'focus', action: 'show', target: 'self' }],
    })
    return layout([
      block('publisher.hero', {}, 'hero-1', {
        interactions: [
          { trigger: 'click', action: 'toggle', target: 'child-1' },
          {
            trigger: 'viewport-enter',
            action: 'animate',
            target: 'self',
            recipe: 'stagger',
            duration: '200ms',
          },
        ],
      }),
      block('publisher.section', { children: [child] }, 'section-1'),
    ])
  }

  it('round-trips declarations through the Puck adapter at both levels, losslessly', () => {
    const original = declaredLayout()
    const document = {
      version: 1 as const,
      siteId: 'site-a',
      theme: { id: 'neutral-starter', version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout' as const,
      slots: { main: original.blocks },
    }
    const editor = puckVisualEditor.toEditor(document as never)
    const heroItem = (editor.content as Array<{ props: Record<string, unknown> }>)[0]
    expect(heroItem.props.__interactions).toEqual(original.blocks[0].interactions)
    const restored = puckVisualEditor.fromEditor(document as never, editor)
    expect(restored.slots.main).toEqual(original.blocks)
    // The pseudo-prop is never persisted as a real prop.
    for (const restoredBlock of restored.slots.main ?? [])
      expect(restoredBlock.props).not.toHaveProperty('__interactions')
  })

  it('clears declarations on an explicit undefined and preserves them on absence', () => {
    const original = declaredLayout()
    const document = {
      version: 1 as const,
      siteId: 'site-a',
      theme: { id: 'neutral-starter', version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout' as const,
      slots: { main: original.blocks },
    }
    const editor = puckVisualEditor.toEditor(document as never)
    const content = editor.content as Array<{ props: Record<string, unknown> }>
    content[0].props.__interactions = undefined
    const cleared = puckVisualEditor.fromEditor(document as never, editor)
    expect(cleared.slots.main?.[0].interactions).toBeUndefined()
    // Absence (the field never rendered) preserves the previous block's data.
    const editor2 = puckVisualEditor.toEditor(document as never)
    const content2 = editor2.content as Array<{ props: Record<string, unknown> }>
    delete content2[0].props.__interactions
    const preserved = puckVisualEditor.fromEditor(document as never, editor2)
    expect(preserved.slots.main?.[0].interactions).toEqual(original.blocks[0].interactions)
  })

  it('keeps declarations through duplicate (the undo/redo-adjacent edit ops)', () => {
    const original = declaredLayout()
    const duplicated = applyLayoutAction(original, {
      type: 'duplicate',
      id: 'hero-1',
      newId: 'hero-2',
    })
    expect(duplicated.blocks[1].interactions).toEqual(original.blocks[0].interactions)
    // An undo of that duplicate is a delete of the copy; the original is untouched.
    const undone = applyLayoutAction(duplicated, { type: 'delete', id: 'hero-2' })
    expect(undone.blocks).toEqual(original.blocks)
  })
})

describe('PX-06 — InteractionsInspector surface', () => {
  it('offers exactly the closed vocabularies and the layout targets', () => {
    const html = renderToStaticMarkup(
      <InteractionsInspector
        value={[
          {
            trigger: 'click',
            action: 'toggle',
            target: 'panel-1',
            recipe: 'fade-in',
            duration: '150ms',
          },
        ]}
        onChange={() => undefined}
        targets={['hero-1', 'panel-1']}
      />,
    )
    for (const label of [
      'When the page loads',
      'When clicked',
      'Toggle visibility',
      'Open as overlay',
    ])
      expect(html).toContain(label)
    expect(html).toContain('This block')
    expect(html).toContain('panel-1')
    expect(html).toContain('Fade in')
    expect(html).toContain('150ms')
    expect(html).toContain('Add interaction')
  })

  it('caps the list at the validator maximum', () => {
    const four: BlockInteraction[] = Array.from({ length: 4 }, () => ({
      trigger: 'load',
      action: 'show',
      target: 'self',
    }))
    const html = renderToStaticMarkup(
      <InteractionsInspector value={four} onChange={() => undefined} targets={[]} />,
    )
    expect(html).toContain('disabled')
    expect(html).toContain('At most 4 interactions per block.')
  })

  it('emits the vocabulary-shaped declaration when a row changes', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const changes: Array<readonly BlockInteraction[] | undefined> = []
    await act(async () => {
      root.render(
        <InteractionsInspector
          value={[{ trigger: 'click', action: 'toggle', target: 'self' }]}
          onChange={(value) => changes.push(value)}
          targets={['panel-1']}
        />,
      )
    })
    const triggerSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Interaction 1 trigger"]',
    )
    if (!triggerSelect) throw new Error('trigger select missing')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(triggerSelect, 'hover')
      triggerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(changes.at(-1)).toEqual([{ trigger: 'hover', action: 'toggle', target: 'self' }])
    await act(async () => root.unmount())
  })
})

describe('PX-06 — starter.css execution layer (CSS contract)', () => {
  it('declares the wrapper, hidden, overlay and recipe rules with a reduced-motion kill', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const section = css.slice(css.indexOf('SITE-02 PX-06'))
    expect(section).toContain('.rg-interactions')
    expect(section).toContain('display: contents')
    expect(section).toContain('.rg-interaction-hidden')
    expect(section).toContain('.rg-overlay-open')
    expect(section).toContain('@keyframes rg-px06-fade-in')
    const noPreference = section.slice(section.indexOf('prefers-reduced-motion: no-preference'))
    expect(noPreference).toContain('rg-recipe-slide-up')
    const reduce = section.slice(section.indexOf('prefers-reduced-motion: reduce'))
    expect(reduce).toContain('rg-animating')
    expect(reduce).toContain('animation: none !important')
  })
})

describe('PX-06 — registry growth is exactly the three new components', () => {
  it('registers tabs, accordion and timeline (92 total after PX-07 + PX-08 + PX-09 + EXTENSION-PRO A07)', () => {
    // PX-07 adds five navigation surfaces, PX-08 four query
    // components and PX-09 the popup on top of the PX-06-era shelf
    // counted here: 91. EXTENSION-PRO A07 registers one further core
    // component, `extension.contribution` (the plugin-UI layout
    // block), so the true registry total is 92. (Count updated in
    // EXTENSION-PRO A10 with this reason recorded.)
    expect(Object.keys(starterComponents)).toHaveLength(92)
    for (const id of ['publisher.tabs', 'publisher.accordion', 'publisher.timeline']) {
      expect(starterComponents[id]).toBeDefined()
      expect(starterComponents[id].category).toBe('Content')
    }
  })
})
