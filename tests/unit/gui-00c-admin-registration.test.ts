import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import config from '../../src/payload.config'

describe('GUI-00C registered admin views have generated component entries', () => {
  it('covers every all-profile custom view, including the two Quality views', async () => {
    const resolved = await config
    const views = resolved.admin.components?.views ?? {}
    expect(views.launchControl).toMatchObject({
      Component: './modules/admin/LaunchControlCenter',
      path: '/launch-control',
    })
    expect(views.renderedQuality).toMatchObject({
      Component: './modules/admin/RenderedQualityCenter',
      path: '/rendered-quality',
    })
    const map = readFileSync('src/app/(payload)/admin/importMap.js', 'utf8')
    for (const [name, view] of Object.entries(views)) {
      if (!view || !('Component' in view) || typeof view.Component !== 'string') continue
      const component = view.Component.includes('#') ? view.Component : view.Component + '#default'
      expect(map, `missing generated entry for ${name}`).toContain(JSON.stringify(component))
    }
  })
})
