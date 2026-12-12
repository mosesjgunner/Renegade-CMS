/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-14 — guided facts against a real database.
 *
 * A fresh site is provisioned with real records (a published home
 * layout carrying a three-entry revision history, a draft contact
 * layout, a public contact form), and the PX-14 facts gatherer +
 * guidance builders run against the real collections: the checklist
 * observes the published home and the contact path, the history
 * summarizer reads the layout's stored revisionHistory, and a second
 * empty site proves nothing leaks across sites. The guided-setup and
 * history HTTP routes wrap these same services; their auth gates
 * mirror the pre-existing rollback route's pattern.
 */
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { buildSiteGuidance, gatherGuidedSiteFacts } from '../../src/modules/guided/service'
import { summarizeRevisionHistory } from '../../src/modules/guided/history'

describe('SITE-02 PX-14 — guided facts and guidance (real collections)', () => {
  let payload: Payload
  const suffix = randomUUID().slice(0, 8)
  let siteId: string
  let emptySiteId: string
  let homeLayoutId: string

  const block = (id: string) => ({
    id,
    component: 'publisher.rich-content',
    componentVersion: 1,
    props: { title: 'Hello', body: 'Welcome to the site.', alignment: 'left', spacing: 'compact' },
  })

  beforeAll(async () => {
    payload = await getPayload({ config })
    const site = (await payload.create({
      collection: 'sites',
      data: {
        name: `PX-14 Guided ${suffix}`,
        slug: `px14-guided-${suffix}`,
        visibility: 'private',
      },
      overrideAccess: true,
    } as never)) as any
    siteId = String(site.id)
    const emptySite = (await payload.create({
      collection: 'sites',
      data: { name: `PX-14 Empty ${suffix}`, slug: `px14-empty-${suffix}`, visibility: 'private' },
      overrideAccess: true,
    } as never)) as any
    emptySiteId = String(emptySite.id)

    const home = (await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        name: 'Home',
        path: '/',
        themeId: 'neutral-starter',
        layoutVersion: 1,
        surface: 'page',
        slot: 'main',
        status: 'published',
        visibility: 'public',
        blocks: [block('home-hero')],
        unknownBlocks: [],
        revision: 3,
        publishedRevision: 2,
        revisionHistory: [
          {
            revision: 1,
            action: 'created',
            savedAt: '2026-12-10T10:00:00.000Z',
            blocks: [block('home-hero')],
          },
          {
            revision: 2,
            action: 'saved',
            savedAt: '2026-12-10T11:00:00.000Z',
            blocks: [block('home-hero'), block('home-extra')],
          },
          {
            revision: 3,
            action: 'saved',
            savedAt: '2026-12-10T12:00:00.000Z',
            blocks: [block('home-hero')],
          },
        ],
      },
      overrideAccess: true,
    } as never)) as any
    homeLayoutId = String(home.id)

    await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        name: 'Contact',
        path: '/contact',
        themeId: 'neutral-starter',
        layoutVersion: 1,
        surface: 'page',
        slot: 'main',
        status: 'draft',
        visibility: 'public',
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [
          { revision: 1, action: 'created', savedAt: '2026-12-10T10:00:00.000Z', blocks: [] },
        ],
      },
      overrideAccess: true,
    } as never)

    await payload.create({
      collection: 'form-definitions',
      data: {
        site: siteId,
        name: `PX-14 Contact ${suffix}`,
        template: 'contact',
        publicPath: `/forms/px14-contact-${suffix}`,
        visibility: 'public',
        settings: { allowedEmbedOrigins: ['http://localhost:3000'] },
        actions: [{ type: 'create-contact', emailField: 'email', nameField: 'name' }],
      },
      overrideAccess: true,
    } as never)
  })

  it('derives the checklist from the real records', async () => {
    const facts = await gatherGuidedSiteFacts(payload, {
      site: { id: siteId, name: `PX-14 Guided ${suffix}`, visibility: 'private' },
      publicOrigin: 'https://example.org',
      starterStatus: null,
      examples: null,
    })
    expect(facts.hasPublishedHome).toBe(true)
    expect(facts.homeLayoutId).toBe(homeLayoutId)
    expect(facts.hasPublicForm).toBe(true)
    // The contact layout is a draft: the path alone does not count.
    expect(facts.hasContactPath).toBe(false)
    expect(facts.layoutsCount).toBe(2)
    expect(facts.publishedLayoutsCount).toBe(1)

    const guidance = buildSiteGuidance({
      facts,
      role: 'owner',
      ownerEmail: 'owner@example.org',
      generatedAt: '2026-12-11T12:00:00.000Z',
    })
    const byId = new Map(guidance.checklist.map((item) => [item.id, item]))
    expect(byId.get('publish-home')?.state).toBe('done')
    // Contact is observed through the public form even though the
    // contact page is still a draft.
    expect(byId.get('contact')?.state).toBe('done')
    expect(byId.get('visibility')?.state).not.toBe('done')
    expect(guidance.handoff?.siteName).toContain('PX-14 Guided')
  })

  it('summarizes the stored revision history of the real home layout', async () => {
    const doc = (await payload.findByID({
      collection: 'page-layouts',
      id: homeLayoutId,
      depth: 0,
      overrideAccess: true,
    })) as any
    const entries = summarizeRevisionHistory({
      revisionHistory: doc.revisionHistory,
      currentRevision: doc.revision,
      publishedRevision: doc.publishedRevision,
    })
    expect(entries.map((entry) => entry.revision)).toEqual([3, 2, 1])
    // The create hook normalized publishedRevision to the current
    // revision (publishing a layout publishes its current revision),
    // so revision 3 reads as both current and published.
    expect(entries[0]).toMatchObject({ isCurrent: true, isPublished: true, blockCount: 1 })
    expect(entries[1]).toMatchObject({ isCurrent: false, isPublished: false, blockCount: 2 })
    expect(JSON.stringify(entries)).not.toContain('home-hero')
  })

  it('keeps the empty site empty (no cross-site fact leakage)', async () => {
    const facts = await gatherGuidedSiteFacts(payload, {
      site: { id: emptySiteId, name: `PX-14 Empty ${suffix}`, visibility: 'private' },
      publicOrigin: '',
      starterStatus: null,
      examples: null,
    })
    expect(facts.layoutsCount).toBe(0)
    expect(facts.hasPublishedHome).toBe(false)
    expect(facts.hasPublicForm).toBe(false)
    const guidance = buildSiteGuidance({
      facts,
      role: 'staff',
      ownerEmail: 'owner@example.org',
      generatedAt: '2026-12-11T12:00:00.000Z',
    })
    expect(guidance.checklist.find((item) => item.state === 'next')?.id).toBe('choose-design')
    expect(guidance.handoff).toBeNull()
  })
})
