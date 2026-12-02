/* eslint-disable @typescript-eslint/no-explicit-any */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { installStarter } from '../../src/modules/starters/service'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import { getRecipeRun } from '../../src/modules/operations/recipe-execution'
import { loadPublishedArticleByPath } from '../../src/modules/editorial/persistence'
import { hydratePublicLayoutRecord } from '../../src/modules/presentation/public-queries'
import { PublicLayout } from '../../src/modules/public/PublicLayout'
import { canRenderPublic } from '../../src/modules/public/contracts'
import { mediaStorage } from '../../src/modules/media/storage'
import { loadConfig } from '../../src/modules/core/config'

/**
 * RC4-04 slice S5 — area #11 (Starter-Site Generator) deciding journey,
 * the E3 shape the existing starter-experiences suite does not cover:
 *
 * 1. Fresh install → browsable starter: the homepage is rendered through
 *    the public machinery (published-presentation hydration + the
 *    PublicLayout component the frontend route renders) and an article
 *    and a page are read back through loadPublishedArticleByPath, the
 *    public resolver the frontend [...path] route uses — rendered /
 *    resolved output, not row existence.
 * 2. Abort: installing onto a non-empty site is refused by the product's
 *    own guard, mid-provision inside the install transaction. The
 *    refusal must leave zero rows from the aborted run, no staged media
 *    files in storage, and a failed recipe-run journal entry.
 * 3. Idempotency: re-running a completed install returns the prior
 *    outcome with stable row counts.
 */

let payload: Payload
const suffix = randomUUID().slice(0, 8)
const starter = starterDefinitions['publication-community']

const makeFreshSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `RC404 S5 ${label} ${suffix}`,
      slug: `rc404-s5-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  return String(site.id)
}

const countFor = async (collection: string, siteId: string) =>
  (
    await payload.count({
      collection,
      where: { site: { equals: siteId } },
      overrideAccess: true,
    } as never)
  ).totalDocs

const rowCounts = async (siteId: string) => ({
  content: await countFor('content', siteId),
  layouts: await countFor('page-layouts', siteId),
  media: await countFor('media-assets', siteId),
})

const stripHtml = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

beforeAll(async () => {
  payload = await getPayload({ config })
}, 60_000)

afterAll(async () => {
  await payload?.db?.destroy?.()
})

describe('RC4-04 #11 starter deciding journey', () => {
  let siteId: string
  let firstSummary: string

  it('installs a starter onto a fresh site', async () => {
    siteId = await makeFreshSite('fresh')
    const result = await installStarter(payload, {
      siteId,
      starterId: 'publication-community',
    })
    expect(result.success).toBe(true)
    expect(result.siteId).toBe(siteId)
    expect(result.nextSteps?.homeLayoutId).toBeTruthy()
    expect(result.nextSteps?.firstArticleId).toBeTruthy()
    firstSummary = result.summary

    const counts = await rowCounts(siteId)
    expect(counts.content).toBe(starter.pages.length + starter.articles.length)
    expect(counts.media).toBe(starter.media.length)
    expect(counts.layouts).toBeGreaterThanOrEqual(
      starter.templates.length + starter.patterns.length + starter.globals.length,
    )
    const run = await getRecipeRun(payload, siteId, starter.id, starter.version)
    expect(run?.status).toBe('completed')
  }, 180_000)

  it('renders the installed homepage through the public path, non-blank', async () => {
    const layouts = await payload.find({
      collection: 'page-layouts',
      where: { and: [{ site: { equals: siteId } }, { path: { equals: '/' } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const home = layouts.docs[0] as unknown as Record<string, any>
    expect(home).toBeTruthy()
    // The frontend route renders a layout only when it passes the public
    // render gate, then hydrates its published presentation snapshot.
    expect(canRenderPublic(home as never)).toBe(true)
    const hydrated = await hydratePublicLayoutRecord(payload, home)
    const html = renderToStaticMarkup(createElement(PublicLayout, { record: hydrated, path: '/' }))
    const text = stripHtml(html)
    expect(text.length).toBeGreaterThan(200)
    expect(text).toContain('The Vanguard Chronicle')
    expect(text).toContain('Independent dispatches, investigative inquiry')
    expect(text).toContain('Recent Dispatches')
    // The article-list block hydrates through the public query machinery:
    // a starter article title must appear in the rendered homepage.
    expect(text).toContain(starter.articles[0].title)
  }, 120_000)

  it('reads a starter article and page back through the public resolver', async () => {
    const article = starter.articles[0]
    const publishedArticle = await loadPublishedArticleByPath(payload, {
      siteId,
      path: article.canonicalPath,
    })
    expect(publishedArticle.title).toBe(article.title)
    expect(publishedArticle.bodyText.trim().length).toBeGreaterThan(100)
    expect(publishedArticle.bodyText).toContain(article.body.slice(0, 60).trim().slice(0, 40))

    const page = starter.pages.find((entry) => entry.status === 'published') ?? starter.pages[0]
    const publishedPage = await loadPublishedArticleByPath(payload, {
      siteId,
      path: page.canonicalPath,
    })
    expect(publishedPage.title).toBe(page.title)
    expect(publishedPage.bodyText.trim().length).toBeGreaterThan(0)
  }, 120_000)

  it('is idempotent: re-running a completed install returns the prior outcome, rows stable', async () => {
    const before = await rowCounts(siteId)
    const again = await installStarter(payload, {
      siteId,
      starterId: 'publication-community',
    })
    expect(again.success).toBe(true)
    expect(again.summary).toBe(firstSummary)
    expect(await rowCounts(siteId)).toEqual(before)
  }, 180_000)

  it('aborted install on a non-empty site leaves no partial data, no staged files, failed journal', async () => {
    const abortSiteId = await makeFreshSite('abort')
    // Pre-existing layout: the product's own empty-site guard refuses the
    // install inside the provisioning transaction.
    await payload.create({
      collection: 'page-layouts',
      data: {
        site: abortSiteId,
        name: 'Pre-existing layout',
        path: '/pre-existing',
        themeId: 'neutral-starter',
        layoutVersion: 1,
        status: 'draft',
        visibility: 'public',
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [],
      },
      overrideAccess: true,
    } as never)
    const before = await rowCounts(abortSiteId)
    expect(before).toEqual({ content: 0, layouts: 1, media: 0 })

    await expect(
      installStarter(payload, { siteId: abortSiteId, starterId: 'publication-community' }),
    ).rejects.toThrow(/Install a starter on an empty site/)

    // Zero rows from the aborted run remain; the pre-existing row is intact.
    expect(await rowCounts(abortSiteId)).toEqual(before)
    const starterRows = await payload.find({
      collection: 'content',
      where: { site: { equals: abortSiteId } },
      limit: 1,
      overrideAccess: true,
    } as never)
    expect(starterRows.docs).toHaveLength(0)

    // No staged media files remain in storage for this site.
    const storage = mediaStorage(loadConfig())
    for (const media of starter.media) {
      const bytes = await readFile(path.join(process.cwd(), 'public', media.localAssetPath))
      const key = `starters/${abortSiteId}/${createHash('sha256').update(bytes).digest('hex')}/${media.originalFilename}`
      expect(await storage.get(key), key).toBeUndefined()
    }

    // The recipe-run journal records the failed run, with its staged
    // media keys still on record for reconciliation.
    const run = await getRecipeRun(payload, abortSiteId, starter.id, starter.version)
    expect(run?.status).toBe('failed')
    expect(run?.mediaKeys).toHaveLength(starter.media.length)
  }, 180_000)
})
