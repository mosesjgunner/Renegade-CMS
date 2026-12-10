import { describe, expect, it } from 'vitest'
import { reconstructPresentation } from '../../src/modules/portability/legacy-migration/presentation'

describe('V1-12 WordPress navigation link fidelity', () => {
  it('preserves query and fragment for selected internal links and keeps off-site destinations', () => {
    const plan = reconstructPresentation(
      undefined,
      undefined,
      [
        {
          name: 'Main navigation',
          slug: 'main',
          items: [
            {
              id: '1',
              title: 'Hours',
              url: 'https://wordpress.example.test/about?from=nav#hours',
              order: 1,
            },
            {
              id: '2',
              title: 'Partner',
              url: 'https://partner.example.test/donate?from=nav#monthly',
              order: 2,
            },
            { id: '3', title: 'Contact', url: '/contact#address', order: 3 },
          ],
        },
      ],
      { title: 'Example', link: 'https://wordpress.example.test/' },
      [],
    )
    expect(plan.header.navigation).toEqual([
      { label: 'Hours', href: '/about?from=nav#hours' },
      { label: 'Partner', href: 'https://partner.example.test/donate?from=nav#monthly' },
      { label: 'Contact', href: '/contact#address' },
    ])
  })

  it('does not guess that an absolute link is internal when the source origin is unknown', () => {
    const url = 'https://partner.example.test/about?from=nav#hours'
    const plan = reconstructPresentation(
      undefined,
      undefined,
      [
        {
          name: 'Main navigation',
          slug: 'main',
          items: [{ id: '1', title: 'Partner', url, order: 1 }],
        },
      ],
      { title: 'Example', link: '/' },
      [],
    )
    expect(plan.header.navigation).toEqual([{ label: 'Partner', href: url }])
  })
})
