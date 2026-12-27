import { validateTokens, type DesignTokens } from './tokens'

const styles = [
  {
    id: 'editorial',
    label: 'Editorial ink',
    colors: {
      'color.canvas': '#f8f6f0',
      'color.surface': '#ffffff',
      'color.ink': '#191614',
      'color.muted': '#665e57',
      'color.accent': '#9d174d',
      'color.focus': '#0369a1',
    },
    fonts: {
      'typography.body': 'var(--font-sans), system-ui, sans-serif',
      'typography.display': 'var(--font-serif), Georgia, serif',
    },
  },
  {
    id: 'professional',
    label: 'Clear professional blue',
    colors: {
      'color.canvas': '#f1f5f9',
      'color.surface': '#ffffff',
      'color.ink': '#172033',
      'color.muted': '#475569',
      'color.accent': '#1e40af',
      'color.focus': '#0e7490',
    },
    fonts: {
      'typography.body': 'var(--font-sans), system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
    },
  },
  {
    id: 'natural',
    label: 'Warm natural',
    colors: {
      'color.canvas': '#faf5e9',
      'color.surface': '#ffffff',
      'color.ink': '#29251d',
      'color.muted': '#625c50',
      'color.accent': '#365314',
      'color.focus': '#0e7490',
    },
    fonts: { 'typography.body': 'system-ui, sans-serif', 'typography.display': 'Georgia, serif' },
  },
  {
    id: 'studio',
    label: 'Bold studio',
    colors: {
      'color.canvas': '#f5f3ff',
      'color.surface': '#ffffff',
      'color.ink': '#22143c',
      'color.muted': '#57506b',
      'color.accent': '#6d28d9',
      'color.focus': '#1d4ed8',
    },
    fonts: {
      'typography.body': 'var(--font-sans), system-ui, sans-serif',
      'typography.display': 'var(--font-mono), monospace',
    },
  },
] as const
export const themeStyleSuggestions = styles.map(({ id, label }) => ({ id, label }))
export type ThemeStyleSuggestionId = (typeof styles)[number]['id']

export function suggestThemeStyle(input: {
  current: unknown
  id: ThemeStyleSuggestionId
  lockColors?: boolean
  lockTypography?: boolean
}): DesignTokens {
  const before = validateTokens(input.current)
  const style = styles.find((option) => option.id === input.id)
  if (!style) throw new Error('Unknown design suggestion.')
  return validateTokens({
    ...before,
    ...(!input.lockColors ? style.colors : {}),
    ...(!input.lockTypography ? style.fonts : {}),
  })
}
