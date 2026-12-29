// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'

import { starterComponents } from '../../src/modules/presentation/themes/components'
import { PublicLayout } from '../../src/modules/public/PublicLayout'
import { PublicNavigationBar } from '../../src/modules/public/PublicNavigation'
import type { ComponentDefinition } from '../../src/modules/public/page-builder'

/**
 * RC4-03 — accessibility COMPONENT contracts for the shipped public UI.
 *
 * This is component-level proof, not a site WCAG audit: each presentation
 * block in the `starterComponents` registry (plus the public navigation
 * bar and layout shell) is rendered server-side with representative
 * fixture props derived from its own `fields` definition, the markup is
 * loaded into a DOM, and explicit structural contracts are asserted:
 * heading level/text, image alt, link/button discernible text, named
 * landmarks when several share a role, labelled form controls, no
 * positive tabindex, no duplicate ids. axe-core then runs over the same
 * fragment with the WCAG 2 A/AA tag set as a second layer.
 *
 * Note on axe under happy-dom: happy-dom has no layout engine, so
 * layout-dependent rules (color-contrast, link-in-text-block) report as
 * "incomplete", never as violations; only `violations` are asserted.
 */

/**
 * Exclusions: components that throw with fixture props or fundamentally
 * need live data/context. At time of writing every registry component
 * renders from plain props, so the table is empty — the coverage test
 * below fails if a registry component is neither covered nor listed
 * here with a reason.
 */
const EXCLUSIONS: Array<{ id: string; reason: string }> = []

/**
 * Components whose DEFAULT heading level is h3 (every other heading-bearing
 * component defaults to h2, except publisher.hero at h1). Before RC4-14 the
 * three components below — plus publisher.columns and the composition-shell
 * components (album-and-gallery, form, custom-embed) — declared the
 * `headingLevel` field but ignored the prop and always rendered their
 * default tag; the RC4-03 version of this test codified that defect in
 * BESPOKE_H3/SHELL_H2 sets. RC4-14 wired the prop through, so the
 * headingLevel-honouring test below now covers every heading-bearing
 * component instead of only the simple family.
 */
const DEFAULT_H3 = new Set([
  'publisher.newsletter-cta',
  'publisher.donation',
  'publisher.product-showcase',
])
const NO_HEADING = new Set([
  'publisher.pattern',
  // EXTENSION-PRO A07: the contribution block is a stable reference, not
  // a heading-bearing component — unhydrated it renders the labelled
  // fallback placeholder (no heading by design); hydrated, the heading
  // structure belongs to the contribution's own sanitized view tree,
  // which the A07 suites contract-test directly.
  'extension.contribution',
])

const coveredIds = Object.keys(starterComponents).filter(
  (id) => !EXCLUSIONS.some((exclusion) => exclusion.id === id),
)
const headingLevelIds = coveredIds.filter(
  (id) => !NO_HEADING.has(id) && !id.startsWith('commerce.'),
)

function expectedHeading(id: string): string | null {
  if (DEFAULT_H3.has(id)) return 'h3'
  if (NO_HEADING.has(id) || id.startsWith('commerce.')) return null
  return id === 'publisher.hero' ? 'h1' : 'h2'
}

/** Representative fixture props derived from the component's own fields. */
function fixtureProps(definition: ComponentDefinition): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(definition.fields)) {
    // headingLevel is left unset so the component's default level is what
    // gets asserted; the override is exercised in its own test below.
    if (key === 'headingLevel') continue
    switch (field.type) {
      case 'text':
        props[key] = key === 'title' ? 'Sample heading' : `Sample ${key}`
        break
      case 'long-text':
        props[key] = 'Sample body text for this component.'
        break
      case 'link':
        props[key] = { href: `/sample-${key}`, label: `Sample ${key} link` }
        break
      case 'media':
        props[key] = { href: '/images/sample.jpg', label: 'Sample image' }
        break
      case 'content-query':
        props.queryResults = [
          { id: 'result-1', title: 'First result', href: '/first-result' },
          { id: 'result-2', title: 'Second result', href: '/second-result' },
        ]
        break
      case 'select':
      case 'token':
      case 'alignment':
        props[key] = field.options?.[0]
        break
      case 'number':
        props[key] = 2
        break
      case 'slot':
        props[key] = `Sample ${key} content.`
        break
      default:
        break
    }
  }
  // Hydrated props the public renderer resolves server-side; supplied as
  // plain fixtures so the real render path (not the configuration state)
  // is what gets checked.
  if (definition.id === 'publisher.album-and-gallery') {
    props.galleryItems = [
      {
        media: { id: 'a1b2c3d4-1111-4222-8333-444455556666', altText: 'Gallery sample alt text' },
        caption: 'A sample caption',
      },
    ]
  }
  if (definition.id === 'publisher.form') {
    props.formDefinition = {
      id: 'form-1',
      title: 'Sample form',
      endpoint: '/api/forms/form-1/submit',
      consentText: 'We only use these details to reply.',
      fields: [
        { key: 'name', type: 'text', label: 'Your name', required: true },
        { key: 'email', type: 'email', label: 'Email address', required: true },
        {
          key: 'topic',
          type: 'select',
          label: 'Topic',
          validation: { options: ['Sales', 'Support'] },
        },
        { key: 'message', type: 'textarea', label: 'Message', helpText: 'Tell us more.' },
        {
          key: 'choice',
          type: 'radio',
          label: 'Choice',
          validation: { options: ['Option A', 'Option B'] },
        },
        { key: 'agree', type: 'checkbox', label: 'I agree' },
      ],
    }
  }
  if (definition.id === 'publisher.custom-embed') {
    props.embed = { url: 'https://www.youtube-nocookie.com/embed/abc123', title: 'Sample video' }
  }
  // PX-05: the carousel hydrates from the same album projection as
  // the gallery — supply it so the real render path (not the
  // configuration state) is what the contracts check. The playlist
  // deliberately gets NO projection fixture: its player
  // (PodcastPlayer) renders its own episode headings by design, so —
  // exactly like publisher.audio — the contracts check its
  // configuration state here and the projected render is covered by
  // the PX-05 suite instead.
  if (definition.id === 'publisher.carousel') {
    props.galleryItems = [
      {
        media: { id: 'a1b2c3d4-1111-4222-8333-444455556666', altText: 'Carousel sample alt text' },
        caption: 'A sample caption',
      },
      {
        media: { id: 'b2c3d4e5-2222-4333-8444-555566667777', altText: 'Second sample alt text' },
      },
    ]
  }
  return props
}

function renderIntoDom(node: ReactElement): HTMLElement {
  document.body.innerHTML = renderToStaticMarkup(node)
  return document.body
}

function renderComponentIntoDom(id: string, extra: Record<string, unknown> = {}): HTMLElement {
  const definition = starterComponents[id]
  return renderIntoDom(definition.render({ ...fixtureProps(definition), ...extra }) as ReactElement)
}

function discernibleText(element: Element): boolean {
  if (element.textContent?.trim()) return true
  if (element.getAttribute('aria-label')?.trim()) return true
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy?.trim()) {
    return labelledBy.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())
  }
  return false
}

function expectContracts(root: HTMLElement, heading: string | null): void {
  // 1. Headings: level matches the component's declared/default level and
  //    heading text is non-empty.
  const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')]
  for (const element of headings) {
    expect(element.textContent?.trim(), 'heading text must be non-empty').toBeTruthy()
  }
  if (heading === null) {
    expect(headings, 'component renders no heading by design').toHaveLength(0)
  } else {
    expect(headings.length, 'component renders exactly one heading').toBe(1)
    expect(headings[0].tagName.toLowerCase()).toBe(heading)
  }

  // 2. Images: every <img> carries alt; empty alt only when decorative.
  for (const img of root.querySelectorAll('img')) {
    expect(img.hasAttribute('alt'), `<img src="${img.getAttribute('src')}"> needs an alt`).toBe(
      true,
    )
    if (img.getAttribute('alt') === '') {
      const decorative =
        img.getAttribute('role') === 'presentation' || img.getAttribute('aria-hidden') === 'true'
      expect(decorative, 'empty alt is only allowed on decorative images').toBe(true)
    }
  }

  // 3. Links: href present and discernible text.
  for (const link of root.querySelectorAll('a')) {
    expect(link.getAttribute('href')?.trim(), 'link needs an href').toBeTruthy()
    expect(
      discernibleText(link),
      `link to ${link.getAttribute('href')} needs discernible text`,
    ).toBe(true)
  }

  // 4. Buttons: discernible text or accessible name.
  for (const button of root.querySelectorAll('button')) {
    expect(discernibleText(button), 'button needs discernible text or aria-label').toBe(true)
  }

  // 5. Landmarks: when several <nav> landmarks render, each is named.
  const navs = [...root.querySelectorAll('nav')]
  if (navs.length > 1) {
    for (const nav of navs) {
      const named =
        nav.getAttribute('aria-label')?.trim() || nav.getAttribute('aria-labelledby')?.trim()
      expect(named, 'each <nav> among several needs an accessible name').toBeTruthy()
    }
  }

  // 6. Forms: every control has an associated label. Hidden inputs and
  //    the aria-hidden honeypot are exempt — they are not presented to
  //    assistive technology at all.
  for (const control of root.querySelectorAll('input, select, textarea')) {
    if (control.getAttribute('type') === 'hidden') continue
    if (control.getAttribute('aria-hidden') === 'true') continue
    const id = control.getAttribute('id')
    const labelled =
      Boolean(control.closest('label')) ||
      Boolean(id && root.querySelector(`label[for="${id}"]`)) ||
      Boolean(control.getAttribute('aria-label')?.trim()) ||
      Boolean(control.getAttribute('aria-labelledby')?.trim())
    expect(
      labelled,
      `<${control.tagName.toLowerCase()} name="${control.getAttribute('name')}"> needs a label`,
    ).toBe(true)
  }

  // 7. No positive tabindex anywhere.
  for (const element of root.querySelectorAll('[tabindex]')) {
    expect(
      Number(element.getAttribute('tabindex')),
      'tabindex must never be positive',
    ).toBeLessThanOrEqual(0)
  }

  // 8. No duplicate id attributes within the fragment.
  const ids = [...root.querySelectorAll('[id]')].map((element) => element.getAttribute('id'))
  expect(new Set(ids).size, `duplicate ids: ${ids.join(', ')}`).toBe(ids.length)
}

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
}

async function expectAxeClean(root: HTMLElement): Promise<void> {
  const results = await axe.run(root, AXE_OPTIONS)
  expect(
    results.violations.map((violation) => `${violation.id}: ${violation.nodes.length} node(s)`),
  ).toEqual([])
}

describe('RC4-03 a11y component contracts — coverage', () => {
  it('accounts for every registry component (covered or explicitly excluded)', () => {
    const excludedIds = EXCLUSIONS.map((exclusion) => exclusion.id)
    for (const exclusion of EXCLUSIONS) {
      expect(starterComponents[exclusion.id], 'exclusion must name a real component').toBeTruthy()
      expect(exclusion.reason.trim(), 'exclusion needs a reason').toBeTruthy()
    }
    expect([...coveredIds, ...excludedIds].sort()).toEqual(Object.keys(starterComponents).sort())
    expect(coveredIds.length).toBeGreaterThan(0)
  })
})

describe('RC4-03 a11y component contracts — starterComponents', () => {
  it.each(coveredIds)('%s satisfies the explicit contracts', (id) => {
    const root = renderComponentIntoDom(id)
    expectContracts(root, expectedHeading(id))
  })

  it.each(coveredIds)('%s has no axe WCAG 2 A/AA violations', async (id) => {
    const root = renderComponentIntoDom(id)
    await expectAxeClean(root)
  })

  it.each(headingLevelIds)('%s honours an explicit headingLevel prop', (id) => {
    // Use a level that differs from the component's default, so the test
    // fails if the component ignores the prop (the pre-RC4-14 defect).
    const level = expectedHeading(id) === 'h3' ? 'h4' : 'h3'
    const root = renderComponentIntoDom(id, { headingLevel: level })
    const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')]
    expect(headings).toHaveLength(1)
    expect(headings[0].tagName.toLowerCase()).toBe(level)
    expect(headings[0].textContent?.trim()).toBeTruthy()
  })
})

describe('RC4-03 a11y component contracts — public shell', () => {
  const navigation = {
    primary: [
      { label: 'Home', href: '/', children: [] },
      {
        label: 'Stories',
        href: '/stories',
        children: [{ label: 'Latest stories', href: '/stories/latest', children: [] }],
      },
      { label: 'Example partner', href: 'https://example.org', children: [] },
    ],
    secondary: [{ label: 'About', href: '/about', children: [] }],
    footer: [],
  }

  it('PublicNavigationBar keeps one home link label with or without a decorative logo', () => {
    const root = renderIntoDom(
      createElement(PublicNavigationBar, {
        siteName: 'Sample Site',
        logoUrl: '/logo.png',
        navigation,
      }),
    )
    expectContracts(root, null)
    const navs = [...root.querySelectorAll('nav')]
    expect(navs.length).toBeGreaterThan(1)
    for (const nav of navs) expect(nav.getAttribute('aria-label')?.trim()).toBeTruthy()
    const homeLink = root.querySelector('a[href="/"]')
    const logo = homeLink?.querySelector('img')
    expect(logo?.getAttribute('alt')).toBe('')
    expect(logo?.getAttribute('aria-hidden')).toBe('true')
    expect(homeLink?.textContent?.trim()).toBe('Sample Site')

    const withoutLogo = renderIntoDom(
      createElement(PublicNavigationBar, { siteName: 'Sample Site', navigation }),
    )
    expectContracts(withoutLogo, null)
    const homeLinkWithoutLogo = withoutLogo.querySelector('a[href="/"]')
    expect(homeLinkWithoutLogo?.querySelector('img')).toBeNull()
    expect(homeLinkWithoutLogo?.textContent?.trim()).toBe('Sample Site')
  })

  it('PublicNavigationBar has no axe WCAG 2 A/AA violations', async () => {
    const root = renderIntoDom(
      createElement(PublicNavigationBar, {
        siteName: 'Sample Site',
        logoUrl: '/logo.png',
        navigation,
      }),
    )
    await expectAxeClean(root)
  })

  it('PublicLayout renders its blocks inside a main landmark and satisfies the contracts', async () => {
    const root = renderIntoDom(
      createElement(PublicLayout, {
        record: {
          id: 'page-1',
          blocks: [
            {
              id: 'block-1',
              component: 'publisher.hero',
              componentVersion: 1,
              props: {
                title: 'Layout sample heading',
                body: 'Layout sample body text.',
                link: { href: '/sample-link', label: 'Sample link' },
              },
            },
          ],
        },
        path: '/sample',
      }),
    )
    const main = root.querySelector('main')
    expect(main, 'layout renders a <main> landmark').toBeTruthy()
    expect(main?.querySelector('h1')?.textContent?.trim()).toBe('Layout sample heading')
    expectContracts(root, 'h1')
    await expectAxeClean(root)
  })
})
