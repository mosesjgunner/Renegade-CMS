import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('../../src/app/(frontend)/graphics-studio/page.tsx', import.meta.url),
  'utf8',
)

describe('Graphics Studio status region identity (MED-EXT-02 correction)', () => {
  it('gives the studio status region a stable accessible name', () => {
    // Playwright's getByRole('status', { name }) matches the element's
    // ACCESSIBLE NAME, which for role="status" comes from aria-label —
    // never from the text content. The first MED-EXT-02 fix scoped the
    // browser spec by the status TEXT ('Layers saved'), which matched
    // nothing and timed out in CI (run 48622532979). The region now
    // carries aria-label="Graphics Studio status", mirroring the
    // MediaPicker's "Media picker results" naming.
    expect(source).toContain('role="status" aria-label="Graphics Studio status"')
  })

  it('keeps exactly one status region on the studio page', () => {
    expect(source.match(/role="status"/g)).toHaveLength(1)
  })

  it('keeps the announced text the browser journey asserts on', () => {
    // The spec asserts toContainText('Layers saved') on the named
    // region; the save flow must keep producing that text.
    expect(source).toContain("setStatus('Layers saved.')")
  })
})
