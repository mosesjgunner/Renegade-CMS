/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A07: the full content lifecycle of a native surface
// against REAL PostgreSQL and the REAL Payload config — a contribution
// block created in a layout, previewed, published, theme-changed and
// reloaded; the plugin removed and reinstalled underneath it.
//
// Requires a disposable, migrations-built database; the suite is
// skipped unless A07_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A07_PG_URL=postgresql://postgres@127.0.0.1:54331/a07_release_acceptance \
//   DATABASE_URL=<same> RENEGADE_MODULES=all npm test -- <this file>
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import { createPayloadSurfaceService } from '../../src/modules/extensions/surface-service'
import { publishLayout, type PageLayout } from '../../src/modules/public/page-builder'
import { renderPresentation } from '../../src/modules/presentation/document'
import { hydratePublicLayoutRecord } from '../../src/modules/presentation/public-queries'
import { resolveTheme, themes } from '../../src/modules/presentation/registry'

const pgUrl = process.env.A07_PG_URL
const nonce = randomUUID().slice(0, 8)

describe.skipIf(!pgUrl)('A07 PostgreSQL content lifecycle', () => {
  let payload: Payload
  let siteId = ''
  let layoutDocId = ''
  let layout: PageLayout

  const reloadDoc = async () =>
    (await payload.findByID({
      collection: 'page-layouts',
      id: layoutDocId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any

  /** The public path exactly as the site renders it: published snapshot → hydration → presentation render. */
  const renderPublic = async (): Promise<string> => {
    const doc = await reloadDoc()
    const hydrated = await hydratePublicLayoutRecord(payload, doc as Record<string, unknown>)
    const presentation = (hydrated.publishedPresentation as any)?.document
    if (!presentation) return ''
    return renderToStaticMarkup(
      renderPresentation(presentation, resolveTheme(presentation.theme.id)),
    )
  }

  const saveAndPublish = async (next: PageLayout) => {
    const published = publishLayout(next, ['layout:edit', 'layout:publish'])
    await payload.update({
      collection: 'page-layouts',
      id: layoutDocId,
      data: {
        status: 'published',
        visibility: 'public',
        themeId: published.themeId,
        blocks: published.blocks,
        unknownBlocks: published.unknownBlocks ?? [],
        revision: published.revision,
        publishedRevision: published.publishedRevision,
      },
      overrideAccess: true,
    } as never)
    layout = published
  }

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A07_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })

    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `A07 Site ${nonce}`,
        slug: `a07-${nonce}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: [],
      } as never,
      overrideAccess: true,
    })
    siteId = String(site.id)

    // Enable the example extension through the real lifecycle service.
    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    await lifecycle.hydrate()
    lifecycle.install('example.health-check')
    await lifecycle.enable('example.health-check')
    await lifecycle.flushPersistence()

    // The contribution block, built by the surface service's typed
    // insertion path — including an unknown prop the host must preserve.
    const surfaces = await createPayloadSurfaceService(payload)
    const block = surfaces.buildContributionBlock('example.health-check.public-banner', {
      text: 'PG <b>banner</b> & "quotes"',
      futureProp: 'kept',
    })

    layout = {
      version: 1,
      id: `a07-layout-${nonce}`,
      siteId,
      name: 'A07 home',
      path: `/a07-${nonce}`,
      status: 'draft',
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      blocks: [block],
      unknownBlocks: [],
      revision: 1,
    }
    const created = await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        name: layout.name,
        path: layout.path,
        themeId: layout.themeId,
        layoutVersion: 1,
        surface: 'page',
        slot: 'main',
        status: 'draft',
        visibility: 'public',
        blocks: layout.blocks,
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [{ revision: 1 }],
      },
      overrideAccess: true,
    } as never)
    layoutDocId = String(created.id)
  }, 240_000)

  afterAll(async () => {
    await payload?.db.destroy?.()
  }, 60_000)

  it('draft layouts publish nothing publicly', async () => {
    expect(await renderPublic()).toBe('')
  })

  it('publishes: the contribution renders, escaped, through the public snapshot path', async () => {
    await saveAndPublish(layout)
    const markup = await renderPublic()
    expect(markup).toContain('PG &lt;b&gt;banner&lt;/b&gt; &amp; &quot;quotes&quot;')
    expect(markup).not.toContain('<b>banner</b>')
  })

  it('draft edits never leak into the public render (draft isolation)', async () => {
    const draftEdit: PageLayout = {
      ...layout,
      revision: layout.revision + 1,
      blocks: layout.blocks.map((block) => ({
        ...block,
        props: {
          ...block.props,
          valuesJson: JSON.stringify({ text: 'DRAFT-ONLY-TEXT', futureProp: 'kept' }),
        },
      })),
    }
    await payload.update({
      collection: 'page-layouts',
      id: layoutDocId,
      data: { blocks: draftEdit.blocks, revision: draftEdit.revision },
      overrideAccess: true,
    } as never)
    layout = draftEdit

    const markup = await renderPublic()
    expect(markup).toContain('PG &lt;b&gt;banner&lt;/b&gt;')
    expect(markup).not.toContain('DRAFT-ONLY-TEXT')

    // Publishing the edit is what moves the public render.
    await saveAndPublish(layout)
    const after = await renderPublic()
    expect(after).toContain('DRAFT-ONLY-TEXT')
    expect(after).not.toContain('PG &lt;b&gt;banner&lt;/b&gt;')
  })

  it('survives a theme change and a full reload with placements and records intact', async () => {
    const otherTheme = Object.keys(themes).find((id) => id !== 'neutral-starter')
    expect(otherTheme).toBeTruthy()
    await saveAndPublish({ ...layout, themeId: otherTheme as PageLayout['themeId'] })
    const markup = await renderPublic()
    expect(markup).toContain('DRAFT-ONLY-TEXT')

    // Placements + records through one service instance…
    const first = await createPayloadSurfaceService(payload)
    const placement = await first.place({
      slot: 'public-theme',
      themeSlot: 'main',
      contributionId: 'example.health-check.public-banner',
      props: { title: 'Placed <script>alert(1)</script> title' },
      propsVersion: 1,
      status: 'published',
    })
    await first.putRecord({
      plugin: 'example.health-check',
      definition: 'health-note',
      key: 'pg-note',
      data: { note: 'persisted', count: 7 },
    })

    // …read back through a fresh one (the reload case).
    const second = await createPayloadSurfaceService(payload)
    const placements = await second.listPlacements()
    expect(placements.map((entry) => entry.id)).toContain(placement.id)
    const rendered = await second.renderSlot('public-theme', { mode: 'public', themeSlot: 'main' })
    const entry = rendered.entries.find((candidate) => candidate.placementId === placement.id)
    expect(entry?.state).toBe('rendered')
    // Stored v1 props migrated (title → text) and escaped on render.
    expect(entry?.html).toContain('Placed &lt;script&gt;alert(1)&lt;/script&gt; title')
    expect(entry?.html).not.toContain('<script>alert(1)</script>')

    const record = await second.getRecord('example.health-check', 'health-note', null, 'pg-note')
    expect(record?.data).toEqual({ note: 'persisted', count: 7 })
    expect(record?.revision).toBe(1)
    // Cross-site reads hide existence.
    expect(
      await second.getRecord('example.health-check', 'health-note', siteId, 'pg-note'),
    ).toBeNull()

    await second.removePlacement(placement.id)
    await second.removeRecord('example.health-check', 'health-note', null, 'pg-note')
  })

  it('uninstall omits the contribution publicly but preserves the block, its props and revisions; reinstall restores it', async () => {
    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    await lifecycle.hydrate()
    await lifecycle.uninstall('example.health-check', { confirmDelete: false, exported: false })
    await lifecycle.flushPersistence()

    const markup = await renderPublic()
    expect(markup).not.toContain('DRAFT-ONLY-TEXT')

    // The host's layout data is untouched by the plugin's departure:
    // block, unknown props and revision all preserved.
    const doc = await reloadDoc()
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0].component).toBe('extension.contribution')
    const values = JSON.parse(doc.blocks[0].props.valuesJson)
    expect(values).toEqual({ text: 'DRAFT-ONLY-TEXT', futureProp: 'kept' })
    expect(doc.revision).toBe(layout.revision)

    // Editing unrelated content while the plugin is gone works.
    await payload.update({
      collection: 'page-layouts',
      id: layoutDocId,
      data: { name: 'A07 home (renamed while uninstalled)' },
      overrideAccess: true,
    } as never)

    const lifecycleBack = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    await lifecycleBack.hydrate()
    lifecycleBack.install('example.health-check')
    await lifecycleBack.enable('example.health-check')
    await lifecycleBack.flushPersistence()

    const restored = await renderPublic()
    expect(restored).toContain('DRAFT-ONLY-TEXT')
  })
})
