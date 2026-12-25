import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { typographyChoices } from '../../src/modules/presentation/typography-catalog'
import { validateTokens, tokenStyle } from '../../src/modules/presentation/tokens'

const read = (path: string) => readFileSync(path)
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

describe('SP12D bundled Latin fonts', () => {
  it('pins byte-identical licensed assets and their complete notices; build uses only local files', () => {
    const manifest = JSON.parse(read('public/fonts/licenses/manifest.json').toString())
    expect(manifest.fonts).toHaveLength(4)
    const layout = read('src/app/(frontend)/layout.tsx').toString()
    expect(layout).not.toContain('next/font/google')
    expect(layout).toContain('next/font/local')
    for (const row of manifest.fonts) {
      expect(row.license).toBe('OFL-1.1')
      const bytes = read(row.asset)
      const notice = read(row.notice)
      expect(bytes.subarray(0, 4).toString()).toBe('wOF2')
      expect(bytes.byteLength).toBe(row.bytes)
      expect(bytes.byteLength).toBeLessThan(100_000)
      expect(sha(bytes)).toBe(row.sha256)
      expect(sha(notice)).toBe(row.noticeSha256)
      expect(notice.toString()).toMatch(/SIL OPEN FONT LICENSE/i)
      expect(notice.toString()).toContain('Copyright')
      expect(row.tarballSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(layout).toContain(row.asset.split('/').at(-1))
    }
  })
  it('permits only the six documented local/font fallback stacks in actual theme overrides', () => {
    for (const font of typographyChoices) {
      const options = { 'typography.body': font.value, 'typography.display': font.value }
      expect(validateTokens(options)).toEqual(options)
      expect(tokenStyle(options)).toMatchObject({
        '--presentation-font-body': font.value,
        '--presentation-font-display': font.value,
      })
      if (font.license)
        expect(read(`public${font.license}`).toString()).toMatch(/SIL OPEN FONT LICENSE/i)
    }
    for (const hostile of [
      'url(https://attacker.test/font)',
      'var(--unknown), serif',
      'Inter; color:red',
      'https://fonts.googleapis.com',
    ]) {
      expect(() => validateTokens({ 'typography.body': hostile })).toThrow(/Invalid token/)
    }
  })
})
