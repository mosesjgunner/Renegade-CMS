/** Closed, install-local typography vocabulary. These are existing CSS variables
 * backed by bundled OFL fonts, plus browser-native fallbacks. No URLs or
 * arbitrary font-family strings are accepted as owner token overrides. */
export const typographyChoices = [
  { label: 'System sans', value: 'system-ui, sans-serif', license: null },
  { label: 'System serif (Georgia)', value: 'Georgia, serif', license: null },
  { label: 'System monospace', value: 'monospace', license: null },
  {
    label: 'Inter (local)',
    value: 'var(--font-sans), system-ui, sans-serif',
    license: '/fonts/licenses/inter-OFL.txt',
  },
  {
    label: 'Newsreader (local)',
    value: 'var(--font-serif), Georgia, serif',
    license: '/fonts/licenses/newsreader-OFL.txt',
  },
  {
    label: 'JetBrains Mono (local)',
    value: 'var(--font-mono), monospace',
    license: '/fonts/licenses/jetbrains-mono-OFL.txt',
  },
] as const
