import { describe, expect, it } from 'vitest'
import {
  suggestThemeStyle,
  themeStyleSuggestions,
} from '@/modules/presentation/theme-style-suggestions'
import { validateTokens } from '@/modules/presentation/tokens'

describe('SP12K original theme palette and font suggestions', () => {
  it('provides four distinct contrast-checked local styles without altering unrelated tokens', () => {
    const current = { 'spacing.compact': '1rem' }
    const options = themeStyleSuggestions.map(({ id }) => suggestThemeStyle({ current, id }))
    expect(new Set(options.map((style) => JSON.stringify(style))).size).toBe(4)
    for (const option of options) {
      expect(validateTokens(option)).toEqual(option)
      expect(option['spacing.compact']).toBe('1rem')
    }
    expect(current).toEqual({ 'spacing.compact': '1rem' })
  })
  it('locks color or typography and refuses invalid existing overrides', () => {
    const current = { 'color.accent': '#9d174d', 'typography.body': 'system-ui, sans-serif' }
    expect(suggestThemeStyle({ current, id: 'studio', lockColors: true })['color.accent']).toBe(
      '#9d174d',
    )
    expect(
      suggestThemeStyle({ current, id: 'studio', lockTypography: true })['typography.body'],
    ).toBe('system-ui, sans-serif')
    expect(() =>
      suggestThemeStyle({
        current: { 'typography.body': 'url(https://bad.example/font)' },
        id: 'studio',
      }),
    ).toThrow()
  })
})
