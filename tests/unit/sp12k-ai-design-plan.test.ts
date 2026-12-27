import { describe, expect, it } from 'vitest'
import {
  validateAiDesignPlan,
  validateAiDesignSection,
} from '@/modules/presentation/ai-design-plan'

const page = (business: string, path = '/') => ({
  path,
  title: business,
  sections: [
    {
      kind: 'hero',
      heading: business,
      body: 'Locally owned. Review business facts before publishing.',
    },
    {
      kind: 'story',
      heading: 'Our story',
      body: 'Tell visitors what makes you different.',
      assetSearch: 'local storefront',
    },
  ],
})

describe('SP12K schema-constrained original AI design', () => {
  for (const business of ['Barber', 'Restaurant', 'Creator', 'Professional practice']) {
    it(`accepts an original bounded ${business} plan without a provider`, () => {
      const plan = { version: 1, pages: [page(business), page('About', '/about')] }
      expect(validateAiDesignPlan(plan)).toEqual(plan)
    })
  }
  it('rejects code, unknown components, model-supplied identity/URL, reserved or duplicate routes', () => {
    for (const hostile of [
      { ...page('Bad'), id: 'another-site' },
      { ...page('Bad'), path: '/admin' },
      { ...page('Bad'), path: '/store' },
      { ...page('Bad'), path: '//evil.test' },
      { ...page('Bad'), sections: [{ kind: 'script', heading: 'Bad', body: 'Bad' }] },
      {
        ...page('Bad'),
        sections: [{ kind: 'hero', heading: '<script>bad</script>', body: 'Bad' }],
      },
      {
        ...page('Bad'),
        sections: [{ kind: 'hero', heading: 'Bad', body: 'Bad', href: 'https://evil.test' }],
      },
    ]) {
      expect(() => validateAiDesignPlan({ version: 1, pages: [hostile] })).toThrow()
    }
    expect(() => validateAiDesignPlan({ version: 1, pages: [page('One'), page('Two')] })).toThrow()
  })
  it('permits a bounded section proposal without accepting a caller or model supplied target ID', () => {
    expect(validateAiDesignSection({ kind: 'story', heading: 'About', body: 'Copy' })).toEqual({
      kind: 'story',
      heading: 'About',
      body: 'Copy',
    })
    expect(() =>
      validateAiDesignSection({
        kind: 'story',
        heading: 'About',
        body: 'Copy',
        targetId: 'foreign',
      }),
    ).toThrow()
  })
})
