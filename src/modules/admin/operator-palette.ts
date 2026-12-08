/**
 * Legacy fixed-surface colors. Use the palette matching the actual panel
 * background, not the OS theme. New Payload surfaces use admin semantic tokens.
 */
export const operatorPalette = {
  light: { muted: '#475569', canvas: '#ffffff', raised: '#f1f5f9' },
  dark: { muted: '#a8b5c8', canvas: '#0f172a', raised: '#1e293b' },
} as const
