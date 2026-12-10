import { describe, expect, it } from 'vitest'

import { legacyThemes } from '@/modules/presentation/themes/legacy'
import { tokenDefaults, tokenStyle, validateTokens } from '@/modules/presentation/tokens'

/**
 * PERF-09: the two public token layers must describe the same contract.
 *
 * Layer 1 (manifest): ThemeTokens in src/modules/public/contracts.ts —
 * every shipped theme manifest carries color.{canvas,surface,ink,muted,
 * accent,focus} and spacing.{compact,normal,relaxed}; themeStyle()
 * emits them as --presentation-* variables and the starter stylesheet
 * consumes them.
 *
 * Layer 2 (package/owner overrides): tokenDefaults + validateTokens +
 * tokenStyle in tokens.ts. Before PERF-09 this layer had no
 * color.muted / spacing.compact / spacing.relaxed keys at all, so an
 * owner or a theme package could not legally set values the CSS was
 * already reading (validateTokens rejects unknown keys), and its
 * color.focus default (#005ea8) disagreed with the neutral-starter
 * values the rest of the defaults mirror (#0369a1).
 */
describe('PERF-09 token contract parity', () => {
  it('defaults mirror the neutral-starter manifest for every shared key', () => {
    const base = legacyThemes['neutral-starter'].tokens
    expect(tokenDefaults['color.canvas']).toBe(base.color.canvas)
    expect(tokenDefaults['color.surface']).toBe(base.color.surface)
    expect(tokenDefaults['color.ink']).toBe(base.color.ink)
    expect(tokenDefaults['color.muted']).toBe(base.color.muted)
    expect(tokenDefaults['color.accent']).toBe(base.color.accent)
    expect(tokenDefaults['color.focus']).toBe(base.color.focus)
    expect(tokenDefaults['spacing.compact']).toBe(base.spacing.compact)
    expect(tokenDefaults['spacing.normal']).toBe(base.spacing.normal)
    expect(tokenDefaults['spacing.relaxed']).toBe(base.spacing.relaxed)
  })

  it('accepts the completed keys and emits their presentation variables', () => {
    const tokens = validateTokens({
      'color.muted': '#6e675e',
      'spacing.compact': '0.5rem',
      'spacing.relaxed': '2.5rem',
    })
    const style = tokenStyle(tokens) as Record<string, string>
    expect(style['--presentation-muted']).toBe('#6e675e')
    expect(style['--presentation-spacing-compact']).toBe('0.5rem')
    expect(style['--presentation-spacing-relaxed']).toBe('2.5rem')
  })

  it('still rejects unknown keys and malformed values', () => {
    expect(() => validateTokens({ 'color.unknown': '#123456' })).toThrow('Unknown design token')
    expect(() => validateTokens({ 'spacing.relaxed': '12vw' })).toThrow('Invalid token')
    expect(() => validateTokens({ 'color.muted': 'red' })).toThrow('Invalid token')
  })

  it('holds muted to the 3:1 floor against canvas and surface', () => {
    // #d6d0c8 on the default near-white canvas/surface is ~1.5:1.
    expect(() => validateTokens({ 'color.muted': '#d6d0c8' })).toThrow('Insufficient contrast')
    // The shipped default passes on the default backgrounds.
    expect(() => validateTokens({})).not.toThrow()
    expect(() => validateTokens({ 'color.muted': '#857d74' })).not.toThrow()
  })
})
