import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { convertWordpressBlocks } from '../../src/modules/portability/legacy-migration/wordpress-blocks'
import { validateLayout, PAGE_LAYOUT_VERSION } from '../../src/modules/public/page-builder'

it('projects a synthetic Webflow-style snapshot as editable draft copy and separates its script', async () => {
  const source = await readFile('tests/fixtures/legacy-migration/v113/webflow-static.html', 'utf8')
  const projected = convertWordpressBlocks(source)
  const copy = projected.blocks.find((block) => block.component === 'publisher.rich-content')
  expect(copy?.props?.body).toContain('Repair workshops on Saturdays.')
  expect(projected.report).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ outcome: 'approximated' }),
      expect.objectContaining({
        outcome: 'quarantined',
        quarantineKind: 'script',
        targetIds: [],
      }),
    ]),
  )
  const draft = {
    version: PAGE_LAYOUT_VERSION,
    id: 'cedar-studio',
    siteId: 'synthetic-v113-site',
    path: '/studio',
    name: 'Cedar Studio',
    status: 'draft' as const,
    themeId: 'neutral-starter',
    blocks: projected.blocks,
    revision: 1,
  }
  expect(validateLayout(draft).errors).toEqual([])
  expect(JSON.stringify(draft)).not.toContain('publisher-runtime.js')
})
