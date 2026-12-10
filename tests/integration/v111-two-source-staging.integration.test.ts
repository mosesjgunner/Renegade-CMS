/**
 * V1-11 format-boundary probe. Static HTML is a synthetic text-only fixture,
 * not a claim of CSS conversion or a commercial platform adapter.
 */
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { getPayload, type PayloadRequest } from 'payload'
import { expect, it } from 'vitest'

import config from '../../src/payload.config'
import { transactionPayload } from '../../src/modules/core/transaction-payload'
import { parseWxr } from '../../src/modules/portability/legacy-migration/parser'
import { convertWordpressBlocks } from '../../src/modules/portability/legacy-migration/wordpress-blocks'
import {
  importPresentationPackage,
  type PresentationPackage,
} from '../../src/modules/presentation/composition'
import { themePool } from '../../src/modules/presentation/lifecycle'
import {
  applyLayoutAction,
  PAGE_LAYOUT_VERSION,
  validateLayout,
  type PageLayout,
} from '../../src/modules/public/page-builder'

it('projects two local source inputs into native drafts, with no dry-run writes and a transactional rollback', async () => {
  const payload = await getPayload({ config })
  const siteId = randomUUID()
  const pool = themePool(payload)
  let txId: string | number | undefined
  try {
    await pool.query(
      "INSERT INTO sites (id,name,slug,lifecycle) VALUES ($1::uuid,$1::text,$1::text,'active')",
      [siteId],
    )
    const fixture = await readFile('tests/fixtures/legacy-migration/wordpress-fixture.xml', 'utf8')
    const page = parseWxr(fixture).items.find((item) => item.postType === 'page' && item.rawContent)
    if (!page) throw new Error('Expected one populated WXR fixture page')
    const sources = [
      { id: 'legacy-wxr', name: page.title, html: page.rawContent },
      {
        id: 'portable-html',
        name: 'Local studio',
        html: '<main><h1>Local studio</h1><p>Appointments on Thursdays.</p></main>',
      },
    ]
    const packageFor = (): PresentationPackage => ({
      schema: 'renegade-presentation-package',
      version: 1,
      exportedAt: '2026-12-10T00:00:00.000Z',
      siteId,
      theme: { id: 'neutral-starter' },
      pages: sources.map((source) => {
        const projected = convertWordpressBlocks(source.html)
        expect(projected.report.length).toBeGreaterThan(0)
        expect(projected.blocks.length).toBeGreaterThan(0)
        const draft: PageLayout = {
          version: PAGE_LAYOUT_VERSION,
          id: source.id,
          name: source.name,
          siteId,
          path: `/jailbreak/${source.id}`,
          status: 'draft',
          themeId: 'neutral-starter',
          blocks: projected.blocks,
          revision: 1,
        }
        expect(validateLayout(draft).errors).toEqual([])
        return draft
      }),
      templates: [],
      patterns: [],
      globals: [],
    })
    const first = packageFor()
    const second = packageFor()
    expect(second.pages).toEqual(first.pages)
    const options = { siteId, targetThemeId: first.theme.id, packageData: first }
    const filter = { site: { equals: siteId } }
    const dryRun = await importPresentationPackage(payload, { ...options, dryRun: true })
    expect(dryRun).toMatchObject({ valid: true, compatible: true, importedCount: 0, conflicts: [] })
    expect((await payload.count({ collection: 'page-layouts', where: filter })).totalDocs).toBe(0)

    txId = (await payload.db.beginTransaction()) ?? undefined
    if (!txId) throw new Error('Expected a real staging transaction')
    const req = { transactionID: txId } as PayloadRequest
    const tx = transactionPayload(payload, req)
    const staged = await importPresentationPackage(payload, { ...options, req })
    expect(staged).toMatchObject({ valid: true, compatible: true, importedCount: 2, conflicts: [] })
    const drafts = await tx.find({ collection: 'page-layouts', where: filter, depth: 0 })
    expect(drafts.docs.map(({ path }) => path).sort()).toEqual([
      '/jailbreak/legacy-wxr',
      '/jailbreak/portable-html',
    ])
    expect(drafts.docs.every((row) => row.status === 'draft')).toBe(true)
    expect(drafts.docs.every((row) => Array.isArray(row.blocks) && row.blocks.length > 0)).toBe(
      true,
    )
    expect(JSON.stringify(drafts.docs)).toContain('Appointments on Thursdays.')

    const staticSource = first.pages.find(({ id }) => id === 'portable-html')
    const saved = drafts.docs.find(({ path }) => path === '/jailbreak/portable-html')
    const firstBlock = staticSource?.blocks[0]
    if (!staticSource || !saved || !firstBlock)
      throw new Error('Expected the imported static draft')
    const edited = applyLayoutAction(staticSource, {
      type: 'edit',
      id: firstBlock.id,
      props: { body: 'Appointments moved to Fridays.' },
    })
    await tx.update({
      collection: 'page-layouts',
      id: saved.id,
      data: { blocks: edited.blocks, revision: edited.revision },
    })

    // The same reviewed package is now stale. Re-import must not erase native edits.
    const replay = await importPresentationPackage(payload, { ...options, req })
    expect(replay.importedCount).toBe(0)
    expect(replay.conflicts).toHaveLength(1)
    const retained = await tx.findByID({ collection: 'page-layouts', id: saved.id, depth: 0 })
    expect(JSON.stringify(retained.blocks)).toContain('Appointments moved to Fridays.')
    expect((await tx.count({ collection: 'page-layouts', where: filter })).totalDocs).toBe(2)

    await payload.db.rollbackTransaction(txId)
    txId = undefined
    expect((await payload.count({ collection: 'page-layouts', where: filter })).totalDocs).toBe(0)
  } finally {
    if (txId) await payload.db.rollbackTransaction(txId)
    await pool.query('DELETE FROM sites WHERE id=$1', [siteId])
    await payload.db.destroy?.()
  }
}, 60_000)
