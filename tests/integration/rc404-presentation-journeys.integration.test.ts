/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-04 S3 — E3 deciding journeys for areas #7–#9.
 *
 * #7 Grammar & editorial intelligence: against the SHIPPED Harper
 *    engine and the real grammar service — check → suggestion →
 *    reject leaves text unchanged → accept applies it as a draft
 *    revision → undo (revision restore) brings the original back.
 *    Corpus numbers live in tests/unit/rc404-grammar-corpus.test.ts.
 * #8 Theme engine: install (discover) → draft with tokens →
 *    per-viewport responsive preview → activate → roll back to the
 *    prior theme with its exact prior state; unsafe theme packages
 *    (script asset, path traversal, undeclared file) are REJECTED.
 * #9 Visual page builder: build a page from blocks (nested columns
 *    + responsive visibility) → save → reload block-for-block →
 *    publish → public readback renders the blocks; an unsafe block
 *    payload is REJECTED at the collection gate; an anonymous
 *    (unauthorized) edit attempt is REJECTED.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import {
  acceptGrammarSuggestion,
  dismissGrammarSuggestion,
  listGrammarIssues,
  runGrammarCheck,
} from '../../src/modules/editorial/grammar'
import {
  createEditorialArticle,
  loadBundleByArticleId,
  restoreEditorialRevision,
} from '../../src/modules/editorial/persistence'
import {
  changeTheme,
  createThemePreview,
  readThemeState,
  resolveConfiguration,
  themePool,
  type ThemePool,
} from '../../src/modules/presentation/lifecycle'
import { discoverThemes, validatePackage } from '../../src/modules/presentation/packages'
import { PublicLayout } from '../../src/modules/public/PublicLayout'
import {
  publishLayout,
  renderLayout,
  validateLayout,
  type LayoutBlock,
  type PageLayout,
} from '../../src/modules/public/page-builder'
import { seed } from '../../src/scripts/seed'
import { buildRc2World, teardownRc2World, type Rc2World } from '../fixtures/rc2-world'

let payload: Payload
let pool: ThemePool
let world: Rc2World
const unique = randomUUID().slice(0, 8)
const themeSite = randomUUID()
const author = { id: 'rc404-s3-author', role: 'author' } as const

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value) return String((value as any).id)
  return String(value)
}
const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    depth: 0,
    limit: 1,
    overrideAccess: true,
  } as never)) as { docs: Record<string, any>[] }
  expect(result.docs[0]).toBeTruthy()
  return result.docs[0]
}

let site: Record<string, any>
let publication: Record<string, any>
let seededAuthor: Record<string, any>
let section: Record<string, any>
let category: Record<string, any>
let tag: Record<string, any>
let staffUser: Record<string, any>

beforeAll(async () => {
  payload = await getPayload({ config })
  pool = themePool(payload)
  await seed(payload)
  world = await buildRc2World(payload)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  publication = await findOne('publications', {
    slug: { equals: 'main' },
    site: { equals: site.id },
  })
  seededAuthor = await findOne('authors', { slug: { equals: 'river-morgan' } })
  section = await findOne('sections', { slug: { equals: 'notes' }, site: { equals: site.id } })
  category = await findOne('categories', {
    slug: { equals: 'field-reports' },
    site: { equals: site.id },
  })
  tag = await findOne('tags', { slug: { equals: 'demo' }, site: { equals: site.id } })
  staffUser = await findOne('users', { email: { equals: 'river@example.test' } })
  await pool.query(
    "INSERT INTO sites (id,name,slug,lifecycle) VALUES ($1::uuid,$1::text,$1::text,'active')",
    [themeSite],
  )
}, 180_000)

afterAll(async () => {
  if (pool) await pool.query('DELETE FROM sites WHERE id=$1', [themeSite])
  if (world) await teardownRc2World(payload, world)
  await payload?.db.destroy?.()
})

describe('RC4-04 #7 — grammar workflow proof (shipped Harper engine)', () => {
  it('suggest → reject leaves text unchanged; accept applies; undo restores the original', async () => {
    const created = await createEditorialArticle(payload, {
      siteId: site.id,
      publicationId: publication.id,
      title: `Grammar Journey ${unique}`,
      slug: `rc404-grammar-${unique}`,
      canonicalPath: `/articles/rc404-grammar-${unique}`,
      summary: 'Grammar journey summary.',
      authorIds: [seededAuthor.id],
      sectionIds: [section.id],
      categoryIds: [category.id],
      tagIds: [tag.id],
      actor: author,
      sourceMarkdown: [
        '# Grammar journey',
        '',
        'Teh editor reviewed the draft carefully.',
        '',
        'The the closing line stays.',
      ].join('\n'),
      now: new Date().toISOString(),
    } as never)
    const articleId = String((created as any).article.id)
    const originalRevisionId = idOf((created as any).article.currentRevision)
    const before = await loadBundleByArticleId(payload, articleId)
    const originalText = String((before.article as any).document.plainTextProjection)
    expect(originalText).toContain('Teh editor')

    const check = await runGrammarCheck(payload, { articleId, actor: author })
    expect(check.issues.length).toBeGreaterThanOrEqual(2)
    expect(check.issues.every((issue) => issue.suggestions[0]?.providerKey === 'harper')).toBe(true)

    // Reject: the decision is recorded and the text does not move.
    const repetition = check.issues.find((issue) => issue.lintKind === 'Repetition')
    expect(repetition).toBeTruthy()
    const dismissed = await dismissGrammarSuggestion(payload, {
      suggestionId: repetition!.suggestions[0].id,
      actor: author,
    })
    expect(dismissed.status).toBe('rejected')
    const afterReject = await loadBundleByArticleId(payload, articleId)
    expect(String((afterReject.article as any).document.plainTextProjection)).toBe(originalText)
    expect(idOf((afterReject.article as any).currentRevision)).toBe(originalRevisionId)

    // Accept: the replacement is spliced in as a new draft revision.
    const spelling = check.issues.find(
      (issue) => issue.lintKind === 'Typo' && issue.id !== repetition!.id,
    )
    expect(spelling).toBeTruthy()
    const accepted = await acceptGrammarSuggestion(payload, {
      suggestionId: spelling!.suggestions[0].id,
      actor: author,
      actorUserId: staffUser.id,
    })
    expect(accepted.suggestion.status).toBe('accepted')
    const afterAccept = await loadBundleByArticleId(payload, articleId)
    const acceptedText = String((afterAccept.article as any).document.plainTextProjection)
    expect(acceptedText).toContain('The editor reviewed the draft carefully.')
    expect(acceptedText).not.toContain('Teh editor')
    expect((afterAccept.article as any).latestPublishedRevision ?? null).toBeNull()
    const resolved = await listGrammarIssues(payload, { articleId, status: 'resolved' })
    expect(resolved.map((issue) => issue.id)).toContain(spelling!.id)

    // Undo: restoring the pre-accept revision brings the original back.
    await restoreEditorialRevision(payload, {
      articleId,
      actor: { id: String(staffUser.id), role: 'editor' },
      actorUserId: String(staffUser.id),
      revisionId: originalRevisionId,
      now: new Date().toISOString(),
    })
    const afterUndo = await loadBundleByArticleId(payload, articleId)
    expect(String((afterUndo.article as any).document.plainTextProjection)).toBe(originalText)
  }, 120_000)
})

describe('RC4-04 #8 — theme engine journey', () => {
  it('installs, drafts tokens, previews per viewport, activates, and rolls back to the prior state', async () => {
    const installed = await discoverThemes()
    const starter = installed.find(
      (item) => item.package?.id === 'neutral-starter' && item.package.version === '1.0.0',
    )
    expect(starter?.compatible).toBe(true)
    expect(starter?.digest).toBeTruthy()

    let state = await changeTheme(pool, {
      site: themeSite,
      actor: 'owner',
      revision: 0,
      action: 'draft',
      id: 'neutral-starter',
      version: '1.0.0',
      tokens: { 'color.canvas': '#ffffff' },
    })
    expect(state.draft?.tokens['color.canvas']).toBe('#ffffff')

    // Responsive preview: the preview token resolves the DRAFT
    // configuration for its owner only; the live site still resolves
    // the active (default-token) configuration.
    const previewToken = await createThemePreview(pool, themeSite, 'owner', state.revision)
    const previewed = await resolveConfiguration(pool, themeSite, {
      actor: 'owner',
      token: previewToken,
    })
    expect(previewed?.tokens['color.canvas']).toBe('#ffffff')
    expect((await resolveConfiguration(pool, themeSite))?.tokens['color.canvas']).toBeUndefined()
    expect(
      (await resolveConfiguration(pool, themeSite, { actor: 'intruder', token: previewToken }))
        ?.tokens['color.canvas'],
    ).toBeUndefined()

    // Per-viewport resolution under the previewed theme: a block
    // hidden on mobile renders on desktop, is CSS-hidden in the
    // single-stream public render, and nested children carry their
    // own viewport rule.
    const layout: PageLayout = {
      version: 1,
      id: 'rc404-theme-preview-layout',
      siteId: themeSite,
      path: '/rc404-theme-preview',
      status: 'draft',
      themeId: 'neutral-starter',
      revision: 1,
      blocks: [
        {
          id: 'promo',
          component: 'publisher.rich-content',
          componentVersion: 1,
          props: { title: 'Viewport Promo', body: 'Desktop and tablet only.' },
          visible: { mobile: false },
        },
        {
          id: 'cols',
          component: 'publisher.columns',
          componentVersion: 1,
          props: {
            title: 'Columns',
            balance: 'equal',
            column0: [
              {
                id: 'col-left',
                component: 'publisher.rich-content',
                componentVersion: 1,
                props: { title: 'Left', body: 'Left column body.' },
                visible: { tablet: false },
              },
            ],
            column1: [
              {
                id: 'col-right',
                component: 'publisher.rich-content',
                componentVersion: 1,
                props: { title: 'Right', body: 'Right column body.' },
              },
            ],
          },
        },
      ],
    }
    expect(validateLayout(layout).errors).toEqual([])
    const mobileHtml = renderToStaticMarkup(renderLayout(layout, 'mobile'))
    expect(mobileHtml).not.toContain('Viewport Promo')
    const desktopHtml = renderToStaticMarkup(renderLayout(layout, 'desktop'))
    expect(desktopHtml).toContain('Viewport Promo')
    const publicHtml = renderToStaticMarkup(renderLayout(layout, 'all'))
    expect(publicHtml).toContain('rg-hide-mobile')
    expect(publicHtml).toContain('rg-hide-tablet')
    expect(publicHtml).toContain('Left column body.')

    // Activate the draft, then move to a second theme.
    state = await changeTheme(pool, {
      site: themeSite,
      actor: 'owner',
      revision: state.revision,
      action: 'activate',
    })
    expect(state.active?.id).toBe('neutral-starter')
    expect(state.active?.tokens['color.canvas']).toBe('#ffffff')
    const priorActive = state.active
    state = await changeTheme(pool, {
      site: themeSite,
      actor: 'owner',
      revision: state.revision,
      action: 'draft',
      id: 'renegade-party',
      version: '1.0.0',
      tokens: { 'color.canvas': '#eeeeee' },
    })
    state = await changeTheme(pool, {
      site: themeSite,
      actor: 'owner',
      revision: state.revision,
      action: 'activate',
    })
    expect(state.active?.id).toBe('renegade-party')
    expect(state.active?.tokens['color.canvas']).toBe('#eeeeee')
    expect(state.previous).toEqual(priorActive)

    // Roll back: the prior theme returns with its exact prior state.
    state = await changeTheme(pool, {
      site: themeSite,
      actor: 'owner',
      revision: state.revision,
      action: 'rollback',
    })
    expect(state.active).toEqual(priorActive)
    expect((await resolveConfiguration(pool, themeSite))?.tokens['color.canvas']).toBe('#ffffff')
    const audit = await pool.query('SELECT action FROM presentation_theme_audit WHERE site_id=$1', [
      themeSite,
    ])
    expect(audit.rows.length).toBeGreaterThanOrEqual(5)
  }, 120_000)

  it('REJECTS unsafe theme packages: script asset, path traversal, undeclared file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rc404-themes-'))
    const base = {
      id: 'evil-theme',
      version: '1.0.0',
      label: 'Evil',
      renegade: '^1.0.0',
      renderer: 'neutral-starter',
      tokens: {},
      migrations: [],
    }
    // (a) A script asset in the manifest is refused by the validator.
    expect(() =>
      validatePackage({
        ...base,
        assets: [{ path: 'assets/payload.js', sha256: '0'.repeat(64) }],
      }),
    ).toThrow(/asset/i)
    // (b) A path-traversal asset is refused by the validator.
    expect(() =>
      validatePackage({
        ...base,
        assets: [{ path: '../secret.png', sha256: '0'.repeat(64) }],
      }),
    ).toThrow(/asset/i)
    // (c) On disk: a valid manifest plus an undeclared executable
    // file is refused by discovery — no package, not compatible.
    const dir = path.join(root, 'evil-theme-1.0.0')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'theme.json'), JSON.stringify({ ...base, assets: [] }))
    await writeFile(path.join(dir, 'payload.js'), 'process.exit(1)')
    const found = await discoverThemes(root)
    const evil = found.find((item) => item.directory === 'evil-theme-1.0.0')
    expect(evil).toBeTruthy()
    expect(evil?.package).toBeUndefined()
    expect(evil?.compatible).toBe(false)
    expect(evil?.error).toMatch(/undeclared|forbidden/i)
    // And it cannot be drafted/activated through the lifecycle.
    const current = await readThemeState(pool, themeSite)
    await expect(
      changeTheme(
        pool,
        {
          site: themeSite,
          actor: 'owner',
          revision: current.revision,
          action: 'draft',
          id: 'evil-theme',
          version: '1.0.0',
        },
        found,
      ),
    ).rejects.toThrow(/installed compatible/i)
    expect((await readThemeState(pool, themeSite)).revision).toBe(current.revision)
  }, 120_000)
})

describe('RC4-04 #9 — visual page builder journey', () => {
  const blocks: LayoutBlock[] = [
    {
      id: 'hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: { title: 'Journey Hero', body: 'Built from blocks in the journey test.' },
    },
    {
      id: 'cols',
      component: 'publisher.columns',
      componentVersion: 1,
      props: {
        title: 'Journey Columns',
        balance: 'wide-left',
        column0: [
          {
            id: 'col-left',
            component: 'publisher.rich-content',
            componentVersion: 1,
            props: { title: 'Left Story', body: 'Nested left body.' },
            visible: { mobile: false },
          },
        ],
        column1: [
          {
            id: 'col-right',
            component: 'publisher.rich-content',
            componentVersion: 1,
            props: { title: 'Right Story', body: 'Nested right body.' },
          },
        ],
      },
    },
  ]
  let layoutId = ''

  it('builds from blocks, saves, reloads block-for-block, publishes, and renders publicly', async () => {
    const created = (await payload.create({
      collection: 'page-layouts',
      overrideAccess: true,
      data: {
        site: site.id,
        path: `/rc404-builder-${unique}`,
        themeId: 'neutral-starter',
        retentionMode: 'permanent',
        retentionHold: 'none',
        layoutVersion: 1,
        status: 'draft',
        visibility: 'public',
        blocks,
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [],
      },
    } as never)) as unknown as Record<string, any>
    layoutId = String(created.id)
    try {
      const reloaded = (await payload.findByID({
        collection: 'page-layouts',
        id: layoutId,
        overrideAccess: true,
      } as never)) as unknown as Record<string, any>
      expect(reloaded.blocks).toEqual(blocks)
      expect(reloaded.status).toBe('draft')

      // A draft is invisible to anonymous readers.
      const anonymousDraft = await payload
        .findByID({ collection: 'page-layouts', id: layoutId, overrideAccess: false } as never)
        .catch(() => null)
      expect(anonymousDraft).toBeNull()

      const published = (await payload.update({
        collection: 'page-layouts',
        id: layoutId,
        overrideAccess: true,
        context: { publishPresentation: true },
        data: { status: 'published', publishedRevision: 1 },
      } as never)) as unknown as Record<string, any>
      expect(published.status).toBe('published')
      expect(published.publishedPresentation).toBeTruthy()

      // Public readback renders the blocks, including nested children.
      const html = renderToStaticMarkup(
        createElement(PublicLayout, { record: published, path: `/rc404-builder-${unique}` }),
      )
      expect(html).toContain('Journey Hero')
      expect(html).toContain('Built from blocks in the journey test.')
      expect(html).toContain('Nested left body.')
      expect(html).toContain('Nested right body.')

      // Anonymous readers get the published record but never the
      // staff-only block payloads.
      const anonymous = (await payload.findByID({
        collection: 'page-layouts',
        id: layoutId,
        overrideAccess: false,
      } as never)) as unknown as Record<string, any>
      expect(anonymous.blocks).toBeUndefined()
      expect(anonymous.publishedPresentation).toBeTruthy()
    } finally {
      await payload.delete({ collection: 'page-layouts', id: layoutId, overrideAccess: true })
    }
  }, 120_000)

  it('REJECTS an unsafe block payload (script injection in props) — not sanitized, refused', async () => {
    const unsafe: PageLayout = {
      version: 1,
      id: 'rc404-unsafe',
      siteId: String(site.id),
      path: '/rc404-unsafe',
      status: 'draft',
      themeId: 'neutral-starter',
      revision: 1,
      blocks: [
        {
          id: 'evil',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { title: 'Click me', body: '<script>alert(1)</script>' },
        },
      ],
    }
    const checked = validateLayout(unsafe)
    expect(checked.errors.join(' ')).toMatch(/unsafe/i)
    expect(() => publishLayout(unsafe, ['layout:publish'])).toThrow(/unsafe/i)
    // The collection gate refuses the write outright.
    await expect(
      payload.create({
        collection: 'page-layouts',
        overrideAccess: true,
        data: {
          site: site.id,
          path: `/rc404-unsafe-${unique}`,
          themeId: 'neutral-starter',
          retentionMode: 'permanent',
          retentionHold: 'none',
          layoutVersion: 1,
          status: 'draft',
          visibility: 'public',
          blocks: unsafe.blocks,
          unknownBlocks: [],
          revision: 1,
          revisionHistory: [],
        },
      } as never),
    ).rejects.toThrow(/unsafe|Invalid presentation/i)
  }, 120_000)

  it('REJECTS an unauthorized (anonymous) edit attempt on a published layout', async () => {
    const created = (await payload.create({
      collection: 'page-layouts',
      overrideAccess: true,
      data: {
        site: site.id,
        path: `/rc404-guard-${unique}`,
        themeId: 'neutral-starter',
        retentionMode: 'permanent',
        retentionHold: 'none',
        layoutVersion: 1,
        status: 'published',
        visibility: 'public',
        blocks,
        unknownBlocks: [],
        revision: 1,
        publishedRevision: 1,
        revisionHistory: [],
      },
    } as never)) as unknown as Record<string, any>
    try {
      await expect(
        payload.update({
          collection: 'page-layouts',
          id: String(created.id),
          overrideAccess: false,
          data: { blocks: [] },
        } as never),
      ).rejects.toThrow()
      const intact = (await payload.findByID({
        collection: 'page-layouts',
        id: String(created.id),
        overrideAccess: true,
      } as never)) as unknown as Record<string, any>
      expect(intact.blocks).toEqual(blocks)
    } finally {
      await payload.delete({
        collection: 'page-layouts',
        id: String(created.id),
        overrideAccess: true,
      })
    }
  }, 120_000)
})
