import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { publicDirectionsUrl } from '@/modules/presentation/directions'
import { starterComponents } from '@/modules/presentation/themes/components'
import { validateLayout, type PageLayout } from '@/modules/public/page-builder'

const component = starterComponents['publisher.contact-info']
const props = { title: 'Visit us', address: '10 Example Road', phone: '(210) 555-0100' }
const layout = (extra: Record<string, unknown>): PageLayout => ({
  version: 1,
  id: 'local-fixture',
  siteId: 'site-a',
  path: '/visit',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  revision: 1,
  unknownBlocks: [],
  blocks: [
    {
      id: 'contact',
      component: 'publisher.contact-info',
      componentVersion: 1,
      props: { ...props, ...extra },
    },
  ],
})
describe('SP-12I owner-authored location directions', () => {
  it('renders address, phone and arrival text with no external provider', () => {
    const html = renderToStaticMarkup(
      component.render({ ...props, directionsNote: 'Enter via the west door.' }),
    )
    expect(html).toContain('10 Example Road')
    expect(html).toContain('tel:2105550100')
    expect(html).toContain('Enter via the west door.')
    expect(html).not.toMatch(/<iframe|https?:\/\//)
    expect(validateLayout(layout({ directionsNote: 'Enter via west door.' })).errors).toEqual([])
  })
  it('renders an explicit external link without iframe, visitor origin or tracking', () => {
    const url = 'https://www.google.com/maps/dir/?api=1&destination=10%20Example%20Road'
    const html = renderToStaticMarkup(component.render({ ...props, directionsUrl: url }))
    expect(html).toContain('Directions (external website)')
    expect(html).toContain('rel="noreferrer noopener"')
    expect(html).toContain('destination=10%20Example%20Road')
    expect(html).not.toMatch(/<iframe|<script|<img/)
    expect(validateLayout(layout({ directionsUrl: url })).errors).toEqual([])
  })
  it.each([
    'javascript:alert(1)',
    '//maps.example.test/a',
    'http://maps.example.test/a',
    'https://user:secret@maps.example.test/',
    'https://127.0.0.1/a',
    'https://[::1]/',
    'https://something.local/a',
    'https://maps.example.test:1234/a',
    'https://maps.example.test/white space',
  ])('rejects unsafe or unsupported URL %s in validation and public rendering', (url) => {
    expect(publicDirectionsUrl(url)).toBeNull()
    expect(component.validate({ ...props, directionsUrl: url })).not.toEqual([])
    const html = renderToStaticMarkup(component.render({ ...props, directionsUrl: url }))
    expect(html).not.toContain('Directions (external website)')
    expect(html).toContain('10 Example Road')
  })
  it('keeps previous layouts valid without new fields', () => {
    expect(validateLayout(layout({})).errors).toEqual([])
  })
})
