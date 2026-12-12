/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-14 — acquisition and guided UX.
 *
 * The §8 PX-14 acceptance demonstrations as fixtures: ONE catalog
 * model drives preview and install (every entry resolves against the
 * real substrate; a full starter's module dependencies are derived
 * from its own data); the setup checklist is derived from observed
 * site facts with exactly one "next" step and role-appropriate
 * items; module suggestions follow site signals over the real
 * manifest and never claim enablement state or start a sale; the
 * handoff kit assembles from facts with no secret-shaped content;
 * the revision-history summarizer never emits stored block payloads;
 * the studio finder filters with honest counts; and guided mode's
 * field plan withholds the Interactions field while the adapter's
 * absence path preserves stored interactions (the PX-06 mechanism
 * guided mode relies on). The facts gatherer is proven against an
 * in-memory Payload stand-in; the same flow against a real database
 * lives in tests/integration/site02-px14-guided-ux.integration.test.ts.
 * Browser journeys are NOT RUN (no harness) per the RESULT.
 */
import { describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import {
  buildFullStarterEntries,
  buildRecipeEntries,
  groupCatalog,
  CATALOG_GROUPS,
} from '../../src/modules/guided/catalog'
import { buildSetupChecklist, type GuidedSiteFacts } from '../../src/modules/guided/checklist'
import {
  buildModuleSuggestions,
  SUGGESTION_AVAILABILITY_NOTE,
} from '../../src/modules/guided/suggestions'
import { buildHandoffKit } from '../../src/modules/guided/handoff'
import { summarizeRevisionHistory } from '../../src/modules/guided/history'
import { filterStudioLists } from '../../src/modules/guided/finder'
import { BUILDER_SHORTCUTS, NOVICE_TASKS, editorFieldPlan } from '../../src/modules/guided/guidance'
import { buildSiteGuidance, gatherGuidedSiteFacts } from '../../src/modules/guided/service'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import { guidedRecipes, starterRecipes } from '../../src/modules/public/page-builder'
import { puckVisualEditor } from '../../src/modules/presentation/puck-adapter'
import { OPTIONAL_MODULES } from '../../src/modules/module-registry'

const facts = (overrides: Partial<GuidedSiteFacts> = {}): GuidedSiteFacts => ({
  siteId: 'site-1',
  siteName: 'My Site',
  visibility: 'private',
  publicOrigin: 'https://example.org',
  starterInstalled: false,
  starterId: null,
  starterDefaultName: null,
  pagesCount: 0,
  articlesCount: 0,
  layoutsCount: 0,
  publishedLayoutsCount: 0,
  hasPublishedHome: false,
  homeLayoutId: null,
  hasContactPath: false,
  hasPublicForm: false,
  examplesRemovable: 0,
  examplesProtectedEdited: 0,
  ...overrides,
})

describe('PX-14 — catalog: one model for preview and install', () => {
  const fullEntries = buildFullStarterEntries(starterDefinitions)
  const recipeEntries = buildRecipeEntries(starterRecipes, guidedRecipes)
  const all = [...fullEntries, ...recipeEntries]

  it('covers the whole substrate: every full starter and every guided goal', () => {
    expect(fullEntries.map((entry) => entry.install)).toEqual(
      Object.keys(starterDefinitions).map((starterId) => ({
        type: 'full-starter',
        starterId,
      })),
    )
    expect(recipeEntries).toHaveLength(guidedRecipes.length)
  })

  it('resolves every entry against the real substrate (no invented starters or recipes)', () => {
    for (const entry of all) {
      if (entry.install.type === 'full-starter') {
        expect(starterDefinitions[entry.install.starterId]).toBeDefined()
        expect(entry.name).toBe(starterDefinitions[entry.install.starterId].name)
        expect(entry.themeId).toBe(starterDefinitions[entry.install.starterId].themeId)
      } else {
        const recipeId = entry.install.recipeId
        const recipe = starterRecipes.find((item) => item.id === recipeId)
        expect(recipe).toBeDefined()
        // The pairing is the guided pairing itself: preview and
        // install consume this one recipe id.
        expect(guidedRecipes).toContainEqual([entry.install.goal, recipeId])
      }
    }
  })

  it('derives module dependencies from what a starter contains', () => {
    const campaign = fullEntries.find((entry) => entry.key === 'starter:campaign-commerce')
    expect(campaign?.requiresModules).toContain('commerce')
    const publication = fullEntries.find((entry) => entry.key === 'starter:publication-community')
    expect(publication?.requiresModules).toEqual([])
  })

  it('groups entries under the use-case taxonomy with no orphan groups', () => {
    const grouped = groupCatalog(all)
    const groupedKeys = grouped.flatMap((bucket) => bucket.entries.map((entry) => entry.key))
    expect(groupedKeys.sort()).toEqual(all.map((entry) => entry.key).sort())
    for (const bucket of grouped) {
      expect(CATALOG_GROUPS.map((group) => group.id)).toContain(bucket.group.id)
      expect(bucket.entries.length).toBeGreaterThan(0)
      for (const entry of bucket.entries) expect(entry.group).toBe(bucket.group.id)
    }
  })
})

describe('PX-14 — setup checklist: derived, one next step, role-appropriate', () => {
  it('starts a fresh site at "choose a starter" and promotes exactly one next step', () => {
    const checklist = buildSetupChecklist(facts(), 'staff')
    const next = checklist.filter((item) => item.state === 'next')
    expect(next).toHaveLength(1)
    expect(next[0].id).toBe('choose-design')
    expect(checklist.find((item) => item.id === 'remove-examples')).toBeUndefined()
    expect(checklist.find((item) => item.id === 'handoff')).toBeUndefined()
  })

  it('marks observed work done and advances the next step as facts land', () => {
    const checklist = buildSetupChecklist(
      facts({
        starterInstalled: true,
        starterId: 'publication-community',
        starterDefaultName: 'The Vanguard Chronicle',
        siteName: 'The Vanguard Chronicle',
        layoutsCount: 9,
        hasPublishedHome: true,
        homeLayoutId: 'layout-home',
        examplesRemovable: 4,
      }),
      'owner',
    )
    const byId = new Map(checklist.map((item) => [item.id, item]))
    expect(byId.get('choose-design')?.state).toBe('done')
    expect(byId.get('publish-home')?.state).toBe('done')
    expect(byId.get('publish-home')?.href).toBe('/builder/layout-home')
    // Personalize comes before branding in checklist order and is
    // not yet observed (no edited examples, no own articles).
    expect(byId.get('personalize')?.state).toBe('next')
    // Branding is not done while the site still carries the starter's name.
    expect(byId.get('branding')?.state).toBe('todo')
    expect(byId.get('remove-examples')?.state).toBe('todo')
    expect(byId.get('contact')?.state).toBe('todo')
    expect(byId.get('visibility')?.state).toBe('todo')
    // The handoff item is a guide, never an observed checkmark.
    expect(byId.get('handoff')?.state).toBe('guided')
    expect(checklist.filter((item) => item.state === 'next')).toHaveLength(1)
  })

  it('reads a finished site as done, with contact observed from a public form', () => {
    const checklist = buildSetupChecklist(
      facts({
        starterInstalled: true,
        starterId: 'publication-community',
        starterDefaultName: 'The Vanguard Chronicle',
        siteName: 'Renamed Site',
        layoutsCount: 9,
        hasPublishedHome: true,
        hasPublicForm: true,
        examplesRemovable: 0,
        examplesProtectedEdited: 2,
        visibility: 'public',
      }),
      'staff',
    )
    for (const item of checklist) expect(item.state).toBe('done')
  })
})

describe('PX-14 — module suggestions: signal-driven, honest, no sale', () => {
  it('suggests nothing before a starter is installed', () => {
    expect(buildModuleSuggestions(facts())).toEqual([])
  })

  it('follows the site signals over the real manifest', () => {
    const suggestions = buildModuleSuggestions(
      facts({
        starterInstalled: true,
        starterId: 'publication-community',
        hasPublicForm: true,
        articlesCount: 3,
      }),
    )
    const ids = suggestions.map((suggestion) => suggestion.moduleId)
    expect(ids).toContain('analytics')
    expect(ids).toContain('newsletter')
    expect(ids).toContain('social')
    expect(suggestions.length).toBeLessThanOrEqual(4)
    const manifest = new Map(OPTIONAL_MODULES.map((entry) => [entry.id, entry]))
    for (const suggestion of suggestions) {
      expect(manifest.get(suggestion.moduleId)?.title).toBe(suggestion.title)
      expect(suggestion.href).toBe('/admin/capabilities')
      expect(suggestion.availabilityNote).toBe(SUGGESTION_AVAILABILITY_NOTE)
    }
  })

  it('suggests forms first when the site has no way to be reached', () => {
    const suggestions = buildModuleSuggestions(facts({ starterInstalled: true }))
    expect(suggestions[0]?.moduleId).toBe('forms')
  })
})

describe('PX-14 — handoff kit: assembled from facts, no secrets', () => {
  const kit = buildHandoffKit({
    siteName: 'Renamed Site',
    publicUrl: 'https://example.org/',
    ownerEmail: 'owner@example.org',
    starterName: 'The Vanguard Chronicle',
    pagesCount: 4,
    articlesCount: 7,
    generatedAt: '2026-12-11T12:00:00.000Z',
  })

  it('carries the ownership facts and only routes that exist', () => {
    expect(kit.ownerEmail).toBe('owner@example.org')
    expect(kit.summary.join('\n')).toContain('https://example.org/')
    for (const destination of kit.destinations) expect(destination.href.startsWith('/')).toBe(true)
    expect(kit.exportPath.href).toBe('/studio/portability')
    expect(kit.credentialsNote).toContain('no secrets')
  })

  it('contains no credential-shaped values anywhere in the kit', () => {
    const serialized = JSON.stringify(kit)
    expect(serialized).not.toMatch(/api[-_ ]?key|bearer\s|sk-[a-z0-9]|password\s*[:=]/i)
  })
})

describe('PX-14 — revision history summaries: browsable, payload-free', () => {
  it('summarizes newest-first with current/published flags and no block content', () => {
    const entries = summarizeRevisionHistory({
      currentRevision: 3,
      publishedRevision: 2,
      revisionHistory: [
        {
          revision: 1,
          action: 'created',
          savedAt: '2026-12-01T00:00:00.000Z',
          blocks: [{ id: 'secret-block-id' }],
        },
        { revision: 2, action: 'saved', savedAt: '2026-12-02T00:00:00.000Z', blocks: [{}, {}] },
        { revision: 3, action: 'saved', savedAt: '2026-12-03T00:00:00.000Z', blocks: [{}] },
      ],
    })
    expect(entries.map((entry) => entry.revision)).toEqual([3, 2, 1])
    expect(entries[0]).toMatchObject({ isCurrent: true, isPublished: false, blockCount: 1 })
    expect(entries[1]).toMatchObject({ isCurrent: false, isPublished: true, blockCount: 2 })
    expect(JSON.stringify(entries)).not.toContain('secret-block-id')
    expect(JSON.stringify(entries)).not.toContain('blocks')
  })

  it('survives malformed history without inventing entries', () => {
    expect(summarizeRevisionHistory({ revisionHistory: null, currentRevision: 1 })).toEqual([])
    expect(
      summarizeRevisionHistory({
        revisionHistory: [{ revision: 'x' }, null, { revision: 2, blocks: 'nope' }],
        currentRevision: 2,
      }),
    ).toEqual([
      {
        revision: 2,
        action: 'saved',
        savedAt: null,
        blockCount: 0,
        isCurrent: true,
        isPublished: false,
      },
    ])
  })
})

describe('PX-14 — studio finder and guidance mode', () => {
  it('filters every list by name/path/category/slot with honest counts', () => {
    const lists = {
      pages: [
        { name: 'Home', path: '/' },
        { name: 'About', path: '/about' },
      ],
      templates: [{ name: 'Article', path: '', category: 'Editorial' }],
      globals: [{ name: 'Header', slot: 'header' }],
      patterns: [{ name: 'Hero', category: 'Intro' }],
    }
    const all = filterStudioLists(lists, '')
    expect(all.counts.pages).toEqual({ shown: 2, total: 2 })
    const found = filterStudioLists(lists, 'head')
    expect(found.globals).toHaveLength(1)
    expect(found.counts.globals).toEqual({ shown: 1, total: 1 })
    expect(found.pages).toHaveLength(0)
    const byPath = filterStudioLists(lists, '/ABO')
    expect(byPath.pages.map((page) => page.path)).toEqual(['/about'])
  })

  it('guided mode withholds only the Interactions field; the task guide covers the six CX-01 tasks', () => {
    expect(editorFieldPlan('guided')).toEqual({ style: true, interactions: false })
    expect(editorFieldPlan('advanced')).toEqual({ style: true, interactions: true })
    expect(NOVICE_TASKS.map((task) => task.id)).toEqual([
      'replace-hero',
      'change-colors',
      'add-section',
      'reorder-blocks',
      'fix-mobile-spacing',
      'restore-deletion',
    ])
    expect(BUILDER_SHORTCUTS.length).toBeGreaterThan(0)
  })

  it('guided mode cannot delete stored interactions (the adapter absence path preserves them)', () => {
    const interactions = [{ trigger: 'click', action: 'toggle', target: 'self' }]
    const document = {
      version: 1 as const,
      siteId: 'site-a',
      theme: { id: 'neutral-starter', version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout' as const,
      slots: {
        main: [
          {
            id: 'hero-1',
            component: 'publisher.hero',
            componentVersion: '1.0.0',
            props: { title: 'Hello' },
            interactions,
          },
        ],
      },
    }
    const editor = puckVisualEditor.toEditor(document as never)
    const content = editor.content as Array<{ props: Record<string, unknown> }>
    // Guided mode: the Interactions field is never rendered, so the
    // pseudo-prop never enters the editor data at all.
    delete content[0].props.__interactions
    const restored = puckVisualEditor.fromEditor(document as never, editor)
    expect(restored.slots.main?.[0].interactions).toEqual(interactions)
  })
})

describe('PX-14 — facts gatherer and guidance bundle (in-memory Payload)', () => {
  const makePayload = () => {
    const layouts = [
      {
        id: 'l-home',
        site: 'site-1',
        path: '/',
        surface: 'page',
        status: 'published',
        publishedRevision: 2,
      },
      { id: 'l-about', site: 'site-1', path: '/about', surface: 'page', status: 'draft' },
      { id: 'l-other', site: 'site-2', path: '/', surface: 'page', status: 'published' },
    ]
    const forms = [{ id: 'f-1', site: 'site-1', visibility: 'public' }]
    return {
      find: async ({ collection, where }: any) => {
        const siteId = where?.site?.equals
        const docs = (collection === 'page-layouts' ? layouts : forms).filter(
          (doc) => (doc as any).site === siteId,
        )
        return { docs }
      },
    } as unknown as Payload
  }

  it('observes home/contact/form state for the site and no other', async () => {
    const gathered = await gatherGuidedSiteFacts(makePayload(), {
      site: { id: 'site-1', name: 'My Site', visibility: 'private' },
      publicOrigin: 'https://example.org',
      starterStatus: {
        installed: true,
        starterId: 'publication-community',
        siteId: 'site-1',
        upgradable: false,
        stats: {
          pagesCount: 2,
          articlesCount: 1,
          templatesCount: 0,
          patternsCount: 0,
          globalsCount: 0,
          productsCount: 0,
          donationsCount: 0,
        },
      },
      examples: { removableCount: 3, protectedCount: 0 },
    })
    expect(gathered.hasPublishedHome).toBe(true)
    expect(gathered.homeLayoutId).toBe('l-home')
    expect(gathered.layoutsCount).toBe(2)
    expect(gathered.publishedLayoutsCount).toBe(1)
    expect(gathered.hasPublicForm).toBe(true)
    expect(gathered.starterDefaultName).toBe(
      starterDefinitions['publication-community'].siteSettings.siteName,
    )
  })

  it('withholds the handoff kit from staff and assembles it for the owner', async () => {
    const gathered = await gatherGuidedSiteFacts(makePayload(), {
      site: { id: 'site-1', name: 'My Site', visibility: 'private' },
      publicOrigin: 'https://example.org',
      starterStatus: null,
      examples: null,
    })
    const staffGuidance = buildSiteGuidance({
      facts: gathered,
      role: 'staff',
      ownerEmail: 'owner@example.org',
      generatedAt: '2026-12-11T12:00:00.000Z',
    })
    expect(staffGuidance.handoff).toBeNull()
    const ownerGuidance = buildSiteGuidance({
      facts: gathered,
      role: 'owner',
      ownerEmail: 'owner@example.org',
      generatedAt: '2026-12-11T12:00:00.000Z',
    })
    expect(ownerGuidance.handoff?.ownerEmail).toBe('owner@example.org')
    expect(ownerGuidance.checklist.find((item) => item.id === 'handoff')?.state).toBe('guided')
  })
})
