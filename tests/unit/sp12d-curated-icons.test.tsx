import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KIT_ICON_NAMES, KitIcon, isKitIconName, kitIconInfo } from '@/modules/presentation/icons'
import tabler from '@/modules/presentation/tabler-icon-catalog.json'
import { starterComponents } from '@/modules/presentation/themes/components'
import { validateLayout, type PageLayout } from '@/modules/public/page-builder'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const read = (path: string) => readFileSync(path)
const layout = (icon: unknown): PageLayout => ({
  version: 1,
  id: 'icon-layout',
  siteId: 'site-a',
  path: '/icons',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks: [
    {
      id: 'icon',
      component: 'publisher.icon',
      componentVersion: 1,
      props: { icon, size: 'medium', iconLabel: 'Storefront' },
    },
  ],
  unknownBlocks: [],
  revision: 1,
})

describe('SP-12D licensed offline icon catalog', () => {
  it('pins a complete upstream notice and source hashes alongside exact local path data', () => {
    const manifest = JSON.parse(read('public/icons/licenses/tabler.json').toString())
    expect(manifest.package).toBe('@tabler/icons@3.62.0')
    expect(manifest.license).toBe('MIT')
    const notice = read('public/icons/licenses/tabler-MIT.txt')
    expect(notice.toString()).toContain('Copyright (c) 2020-2026 Paweł Kuna')
    expect(notice.toString()).toContain('Permission is hereby granted')
    expect(sha(notice)).toBe(manifest.noticeSha256)
    expect(sha(read(manifest.catalog))).toBe(manifest.catalogSha256)
    expect(manifest.tarballSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(Object.keys(tabler)).toHaveLength(12)
    expect(manifest.icons).toEqual(
      Object.entries(tabler).map(([id, row]) => ({
        id,
        source: row.source,
        sourceSha256: row.sourceSha256,
      })),
    )
    for (const [name, row] of Object.entries(tabler)) {
      expect(isKitIconName(name)).toBe(true)
      expect(name).not.toContain('brand')
      expect(row.sourceSha256).toMatch(/^[a-f0-9]{64}$/)
      for (const d of row.paths) expect(d).toMatch(/^[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\s-]{1,2048}$/)
    }
  })

  it('extends the native closed field options and renders only data and accessible semantics', () => {
    expect(KIT_ICON_NAMES).toHaveLength(32)
    expect(new Set(KIT_ICON_NAMES).size).toBe(32)
    expect(isKitIconName('shield')).toBe(true)
    const name = 'tabler-building-store'
    expect(kitIconInfo(name)).toEqual({
      label: 'Storefront',
      license: '/icons/licenses/tabler-MIT.txt',
    })
    expect(validateLayout(layout(name)).errors).toEqual([])
    const named = renderToStaticMarkup(<KitIcon name={name} label={'<script>Store</script>'} />)
    expect(named).toContain('role="img"')
    expect(named).toContain('&lt;script&gt;Store&lt;/script&gt;')
    expect(named).not.toContain('<script>')
    expect(named).not.toContain('href=')
    expect(named).not.toContain('onload=')
    for (const d of tabler[name].paths) expect(named).toContain(`d="${d}"`)
    const decorative = renderToStaticMarkup(<KitIcon name={name} />)
    expect(decorative).toContain('aria-hidden="true"')
    expect(decorative).not.toContain('role="img"')
    expect(renderToStaticMarkup(<KitIcon name="shield" />)).toContain('stroke-width="1.8"')
    const feature = renderToStaticMarkup(
      starterComponents['publisher.feature-grid'].render({
        feature1Title: 'Storefront',
        feature1Icon: name,
      }),
    )
    expect(feature).toContain(tabler[name].paths[0])
    expect(feature).toContain('aria-hidden="true"')
  })

  it.each([
    '<svg onload="evil()" />',
    'https://evil.test/icon.svg',
    'tabler-brand-facebook',
    '__proto__',
  ])('refuses arbitrary, remote, trademark and prototype values: %s', (hostile) => {
    expect(isKitIconName(hostile)).toBe(false)
    expect(validateLayout(layout(hostile)).errors.join('\n')).toContain('not theme-approved')
    const html = renderToStaticMarkup(starterComponents['publisher.icon'].render({ icon: hostile }))
    expect(html).not.toContain(hostile)
  })
})
