import type { CSSProperties } from 'react'
import { typographyChoices } from './typography-catalog'
export const tokenDefaults = {
  'color.canvas': '#f8f6f0',
  'color.surface': '#ffffff',
  'color.ink': '#191614',
  // The manifest token contract (ThemeTokens) has always carried a muted
  // color and themeStyle() emits --presentation-muted for it, but the
  // package/owner override layer could not set it until PERF-09: the key
  // was missing here, so validateTokens rejected it as unknown. The
  // default mirrors the shipped neutral-starter manifest value.
  'color.muted': '#857d74',
  'color.accent': '#b91c1c',
  // #0369a1 is the neutral-starter manifest focus color (and the starter
  // stylesheet's highlight); tokenDefaults otherwise mirrors that theme
  // value for value. #005ea8 remains the renegade-party manifest's own
  // focus color — it was never the neutral default.
  'color.focus': '#0369a1',
  'typography.body': 'system-ui, sans-serif',
  'typography.display': 'Georgia, serif',
  // Same contract completion as color.muted: manifests carry compact
  // and relaxed spacing steps and themeStyle() emits both variables,
  // but the override layer had no keys for them (and the compact
  // variable had no CSS consumer at all until PERF-09 wired it into
  // the [data-spacing='compact'] block rule).
  'spacing.compact': '0.75rem',
  'spacing.normal': '1.5rem',
  'spacing.relaxed': '3rem',
  'radii.normal': '0.5rem',
  'borders.width': '1px',
  'shadows.card': 'none',
  'widths.content': '72rem',
  'motion.duration': '0ms',
}
export type DesignTokens = Partial<Record<keyof typeof tokenDefaults, string>>
export function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const rgb = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
  }
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
export function validateTokens(input: unknown): DesignTokens {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Tokens must be an object.')
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(tokenDefaults, key) || typeof value !== 'string')
      throw new Error('Unknown design token.')
    const valid = key.startsWith('color.')
      ? /^#[0-9a-f]{6}$/i.test(value)
      : key.startsWith('typography.')
        ? typographyChoices.some((font) => font.value === value)
        : key === 'shadows.card'
          ? ['none', '0 2px 8px #00000020'].includes(value)
          : key === 'motion.duration'
            ? /^(0|50|100|150|200)ms$/.test(value)
            : /^(\d{1,3}(\.\d{1,3})?)(px|rem)$/.test(value) && parseFloat(value) <= 200
    if (!valid) throw new Error(`Invalid token: ${key}. Use the documented allowed values.`)
  }
  const tokens = { ...tokenDefaults, ...input }
  for (const bg of ['color.canvas', 'color.surface'] as const) {
    if (
      contrast(tokens['color.ink'], tokens[bg]) < 4.5 ||
      contrast(tokens['color.accent'], tokens[bg]) < 4.5 ||
      contrast(tokens['color.focus'], tokens[bg]) < 3 ||
      // Muted is secondary text: held to the 3:1 large-text/UI bar, not
      // the 4.5:1 body-text bar (the shipped default measures ~3.8:1 on
      // canvas). The check runs on the merged set, so a background change
      // that would strand the default muted below 3:1 is refused too.
      contrast(tokens['color.muted'], tokens[bg]) < 3
    )
      throw new Error(
        'Insufficient contrast: text/accent require 4.5:1 and focus/muted require 3:1 against canvas and surface.',
      )
  }
  return input as DesignTokens
}
export function tokenStyle(tokens: DesignTokens): CSSProperties {
  return Object.fromEntries(
    Object.entries(tokens).map(([key, value]) => [
      `--presentation-${key
        .replace(/^color\./, '')
        .replace('typography.', 'font-')
        .replaceAll('.', '-')}`,
      value,
    ]),
  ) as CSSProperties
}
