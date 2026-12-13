import { describe, expect, it } from 'vitest'

import {
  buildActivateConfirmation,
  buildImportConfirmation,
  buildRollbackConfirmation,
  redirectPlanProblems,
} from '../../src/modules/admin/migration-confirmations'
import type { MigrationReport } from '../../src/modules/portability/legacy-migration/types'

/**
 * UX2-11 / UXF-012 regression.
 *
 * Before: the migration activate/rollback/import confirmations were
 * generic — no site name, no item counts from the run, no collision
 * or unsupported notes, and activation never stated that redirects
 * go public. (The Volume I form of this defect was native confirm();
 * the remaining form on this baseline was ConfirmDestructive dialogs
 * fed partial, partly hard-coded copy — the import dialog named no
 * site at all and the redirects card hard-coded "0 Loops,
 * 0 Collisions".)
 *
 * After: every confirmation is built from the run's own report by
 * the builders in migration-confirmations.ts and fed to the shared
 * ConfirmDestructive component. Distinctive fixture numbers below
 * prove the copy is plumbed from the report, not hard-coded: change
 * a fixture count and the matching expectation must change with it.
 */
const report: MigrationReport = {
  runId: 'run-ux211',
  stage: 'verified',
  siteId: 'site-42',
  targetSiteName: 'Tribune Archive',
  proposedSiteSlug: 'tribune-archive',
  targetSiteMode: 'new-isolated-site',
  options: { targetSiteMode: 'new-isolated-site', newSiteName: 'Tribune Archive' },
  sourceSummary: {
    posts: 5,
    pages: 2,
    authors: 1,
    categories: 3,
    tags: 4,
    menus: 1,
    media: 3,
    unsupported: 2,
  },
  reconciliation: {
    created: {
      content: 7,
      authors: 1,
      categories: 3,
      tags: 4,
      media: 3,
      redirects: 4,
      layouts: 6,
      templates: 2,
      patterns: 1,
      globals: 2,
    },
    skipped: 5,
    failed: 0,
  },
  checksums: { sourceWxr: 'abc', media: {}, report: 'def' },
  redirectPlan: [
    {
      sourceUrl: 'https://old/a',
      legacyPath: '/a',
      canonicalPath: '/a',
      status: 'needs-redirect',
      statusCode: 301,
    },
    {
      sourceUrl: 'https://old/b',
      legacyPath: '/b',
      canonicalPath: '/b',
      status: 'collision',
      statusCode: 301,
    },
    {
      sourceUrl: 'https://old/c',
      legacyPath: '/c',
      canonicalPath: '/c',
      status: 'loop',
      statusCode: 308,
    },
    {
      sourceUrl: 'https://old/d',
      legacyPath: '/d',
      canonicalPath: '/d',
      status: 'compatible-direct',
      statusCode: 301,
    },
  ],
  sideBySide: [],
  quarantine: [
    {
      id: 'q1',
      runId: 'run-ux211',
      siteId: 'site-42',
      sourceId: 's1',
      itemType: 'plugin',
      title: 'Plugin',
      kind: 'php-code',
      name: 'legacy-plugin',
      rawSource: '',
      location: 'wp-content',
      reason: 'unsupported',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'q2',
      runId: 'run-ux211',
      siteId: 'site-42',
      sourceId: 's2',
      itemType: 'script',
      title: 'Script',
      kind: 'script',
      name: 'legacy-script',
      rawSource: '',
      location: 'header',
      reason: 'unsupported',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  warnings: [],
  errors: [],
  acceptanceChecklist: {
    contentCountsMatch: true,
    mediaChecksumsVerified: true,
    urlsAndRedirectsLoopFree: false,
    renderedTemplatesValid: true,
    themeSafeNoArbitraryExec: true,
    unsupportedQuarantined: true,
    idempotencyVerified: true,
  },
  resumableCheckpoint: { completedSourceIds: [] },
  createdEntityIds: {
    siteId: 'site-42',
    contentIds: [],
    authorIds: [],
    categoryIds: [],
    tagIds: [],
    mediaIds: [],
    redirectIds: [],
    layoutIds: [],
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

describe('UX2-11 migration confirmations are fed the run’s own data', () => {
  it('redirect plan problems are counted from the plan, not hard-coded', () => {
    expect(redirectPlanProblems(report)).toEqual({ collisions: 1, loops: 1 })
    expect(redirectPlanProblems({ ...report, redirectPlan: [] })).toEqual({
      collisions: 0,
      loops: 0,
    })
  })

  it('import confirmation names the proposed site and everything that will transfer', () => {
    const copy = buildImportConfirmation(report)
    expect(copy.scope).toContain('Tribune Archive')
    expect(copy.consequence).toContain('7 content items')
    expect(copy.consequence).toContain('3 media items')
    expect(copy.consequence).toContain('6 layouts')
    expect(copy.consequence).toContain('4 redirects')
    expect(copy.consequence).toContain('7 taxonomy terms')
    // Site transfer is not whole-installation recovery (UX-13).
    expect(copy.consequence).toContain('site transfer, not a whole-installation restore')
    // A dry run stays a dry run.
    expect(copy.consequence).toContain('dry run itself wrote nothing')
    // Unsupported + collision notes come from the engine's report.
    expect(copy.consequence).toContain('2 unsupported source items')
    expect(copy.consequence).toContain('quarantined')
    expect(copy.consequence).toContain('1 redirect collision')
    expect(copy.consequence).toContain('1 redirect loop')
    expect(copy.consequence).toContain('5 existing records skipped')
  })

  it('activation confirmation states the site, the counts, and that redirects go public', () => {
    const copy = buildActivateConfirmation(report, 'Tribune Archive (site site-42)')
    expect(copy.scope).toContain('Tribune Archive')
    expect(copy.consequence).toContain('makes this migration public')
    expect(copy.consequence).toContain('6 imported layouts')
    expect(copy.consequence).toContain('4 redirects created by this run go public')
    expect(copy.consequence).toContain('7 content items')
    expect(copy.consequence).toContain('3 media items')
    expect(copy.consequence).toContain('not a whole-installation restore')
    expect(copy.consequence).toContain('2 unsupported source items')
  })

  it('rollback confirmation states its limits truthfully — this run only, no undo', () => {
    const copy = buildRollbackConfirmation(report, 'Tribune Archive (site site-42)')
    expect(copy.scope).toContain('Tribune Archive')
    expect(copy.consequence).toContain('7 content items')
    expect(copy.consequence).toContain('3 media items')
    expect(copy.consequence).toContain('6 layouts')
    expect(copy.consequence).toContain('4 redirects')
    expect(copy.consequence).toContain('site created by this run is also removed')
    expect(copy.consequence).toContain('There is no automatic undo')
    expect(copy.consequence).not.toContain('whole-installation')
  })

  it('rollback on an existing site does not claim the site itself is deleted', () => {
    const existing: MigrationReport = {
      ...report,
      createdEntityIds: { ...report.createdEntityIds, siteId: undefined },
    }
    const copy = buildRollbackConfirmation(existing, 'Existing Site (site site-9)')
    expect(copy.consequence).toContain('existing destination site itself is not deleted')
  })
})
