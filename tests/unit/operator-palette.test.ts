import { describe, expect, it } from 'vitest'
import { operatorPalette } from '@/modules/admin/operator-palette'

function luminance(hex: string) {
  const rgb = [1, 3, 5].map((index) => {
    const srgb = parseInt(hex.slice(index, index + 2), 16) / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
}
function contrast(a: string, b: string) {
  const pair = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (pair[0] + 0.05) / (pair[1] + 0.05)
}
describe('operator muted text contrast', () => {
  it.each(['light', 'dark'] as const)(
    '%s palette clears 4.5:1 on its documented surfaces',
    (tone) => {
      const colors = operatorPalette[tone]
      expect(contrast(colors.muted, colors.canvas)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(colors.muted, colors.raised)).toBeGreaterThanOrEqual(4.5)
    },
  )
})
