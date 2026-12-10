import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { legacyThemes } from '@/modules/presentation/themes/legacy'
import { tokenDefaults, tokenStyle } from '@/modules/presentation/tokens'

/**
 * PERF-09 CSS ratchets.
 *
 * These pin the design-system discipline measured in the PERF-09 audit
 * so it cannot silently regress: raw-hex and !important counts in the
 * module CSS files may only go DOWN from the audited baseline (raise a
 * number only with a PERF-lane evidence note explaining why), the
 * admin-wide focus rule lives in the token layer rather than an editor
 * stylesheet, and every --presentation-* variable consumed by any
 * stylesheet under src/ is actually produced by one of the two token
 * emitters (themeStyle for manifests, tokenStyle for package/owner
 * overrides).
 */

const srcRoot = new URL('../../src', import.meta.url).pathname

function readSrc(rel: string): string {
  return readFileSync(join(srcRoot, rel), 'utf8')
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return cssFiles(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

const HEX = /#[0-9a-fA-F]{3,8}\b/g

/** Audited base-tree counts (PERF-09, 2026-12-10). Ratchet: at or below. */
const HEX_BASELINE: Record<string, number> = {
  'modules/admin/ThemeCenter.module.css': 45,
  'modules/media/image-editor/ImageEditorModal.module.css': 47,
  'modules/admin/PublishingCenter.module.css': 0,
  'modules/admin/RevisionHistory.module.css': 0,
  'modules/admin/ScheduleContentAction.module.css': 0,
  'modules/admin/writing-canvas.css': 6,
  'modules/admin/writing-editor.module.css': 0,
  'modules/admin/primitives/primitives.module.css': 0,
  'modules/admin/styles/admin-tokens.css': 0,
  'modules/creator-studio/PortfolioView.module.css': 0,
  'modules/creator-studio/PortfolioWorkspace.module.css': 2,
  'modules/creator-studio/RecorderWorkspace.module.css': 0,
}

const IMPORTANT_BASELINE: Record<string, number> = {
  'modules/admin/ThemeCenter.module.css': 5,
  'modules/admin/writing-canvas.css': 1,
  'modules/creator-studio/RecorderWorkspace.module.css': 3,
}

describe('PERF-09 CSS ratchets', () => {
  it('module CSS raw-hex counts stay at or below the audited baseline', () => {
    for (const [rel, baseline] of Object.entries(HEX_BASELINE)) {
      const count = (readSrc(rel).match(HEX) ?? []).length
      expect(count, rel).toBeLessThanOrEqual(baseline)
    }
  })

  it('module CSS !important counts stay at or below the audited baseline', () => {
    for (const [rel, baseline] of Object.entries(IMPORTANT_BASELINE)) {
      const count = readSrc(rel).split('!important').length - 1
      expect(count, rel).toBeLessThanOrEqual(baseline)
    }
  })

  it('keeps the admin-wide focus rule in the token layer, not the editor stylesheet', () => {
    expect(readSrc('modules/admin/styles/admin-tokens.css')).toContain(':focus-visible')
    expect(readSrc('modules/admin/writing-canvas.css')).not.toMatch(/\n:focus-visible\s*\{/)
  })

  it('starter stylesheet: no decomposed accent literals, no dead palette vars, one article rule', () => {
    const starter = readSrc('modules/presentation/themes/starter.css')
    expect(starter).not.toContain('rgba(185')
    expect(starter).not.toContain('--color-bg-surface-elevated')
    expect(starter).not.toContain('--color-border-subtle')
    expect(starter.match(/main\[aria-labelledby='article-title'\]/g)).toHaveLength(1)
    expect(starter.match(/color-mix\(in srgb, var\(--color-accent\)/g)).toHaveLength(3)
  })

  it('every --presentation-* variable consumed in CSS is produced by a token emitter', () => {
    const produced = new Set<string>()
    // Layer 2 emitter: tokenStyle over the full default key set.
    for (const key of Object.keys(tokenStyle({ ...tokenDefaults }))) produced.add(key)
    // Layer 1 emitter: themeStyle maps manifest color/spacing keys and
    // the two font variables (runtime.ts) — derived from the shipped
    // manifests so a new manifest key is covered automatically.
    for (const theme of Object.values(legacyThemes)) {
      for (const key of Object.keys(theme.tokens.color)) produced.add(`--presentation-${key}`)
      for (const key of Object.keys(theme.tokens.spacing))
        produced.add(`--presentation-spacing-${key}`)
    }
    produced.add('--presentation-font-display')
    produced.add('--presentation-font-body')

    const consumed = new Set<string>()
    for (const file of cssFiles(srcRoot)) {
      for (const match of readFileSync(file, 'utf8').matchAll(/var\((--presentation-[a-z0-9-]+)/g))
        consumed.add(match[1])
    }
    const orphans = [...consumed].filter((name) => !produced.has(name))
    expect(orphans).toEqual([])
  })
})
