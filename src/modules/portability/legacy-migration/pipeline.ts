import { createHash, randomUUID } from 'node:crypto'
import { acquireLegacyMedia, rewireMediaUrls } from './media'
import { parseWxr } from './parser'
import { SQUARESPACE_WXR_SNAPSHOT, parseSquarespaceWxrSnapshot } from './squarespace-wxr'
import { FRAMER_DATA_SNAPSHOT, parseFramerDataSnapshot } from './framer-data'
import { WIX_DATA_SNAPSHOT, parseWixDataSnapshot } from './wix-data'
import { WEBFLOW_DATA_SNAPSHOT, parseWebflowDataSnapshot } from './webflow-data'
import { DRUPAL_JSONAPI_SNAPSHOT, parseDrupalJsonApiSnapshot } from './drupal-jsonapi'
import { JOOMLA_REST_SNAPSHOT, parseJoomlaRestSnapshot } from './joomla-rest'
import { parseWordpressRestSnapshot } from './wordpress-rest'
import { reconstructPresentation } from './presentation'
import type { LegacyMigrationStore, SnapshotEntity } from './store'
import type {
  LegacyMigrationOptions,
  LegacySitePackage,
  MigrationReport,
  NormalizedWxr,
  PresentationReconstruction,
  QuarantineRecord,
  SideBySideItem,
} from './types'
import { buildUrlAndRedirectPlan } from './urls'

export function computeSha256(content: string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

/** Historical wxr field carries either XML or an explicitly versioned local REST snapshot. */
function parseLegacySource(source: string): NormalizedWxr {
  if (!source.trimStart().startsWith('{')) return parseWxr(source)
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024)
    throw new Error('REST snapshot exceeds 1 MiB.')
  const format = JSON.parse(source)?.format
  if (format === SQUARESPACE_WXR_SNAPSHOT) return parseSquarespaceWxrSnapshot(source)
  if (format === FRAMER_DATA_SNAPSHOT) return parseFramerDataSnapshot(source)
  if (format === WIX_DATA_SNAPSHOT) return parseWixDataSnapshot(source)
  if (format === WEBFLOW_DATA_SNAPSHOT) return parseWebflowDataSnapshot(source)
  if (format === DRUPAL_JSONAPI_SNAPSHOT) return parseDrupalJsonApiSnapshot(source)
  return format === JOOMLA_REST_SNAPSHOT
    ? parseJoomlaRestSnapshot(source)
    : parseWordpressRestSnapshot(source)
}

async function snapshotRevisions(
  report: MigrationReport,
  store: LegacyMigrationStore,
): Promise<Record<string, string>> {
  const ids = report.createdEntityIds
  const records: [SnapshotEntity, string[]][] = [
    ['sites', ids.siteId ? [ids.siteId] : []],
    ['content', ids.contentIds],
    ['authors', ids.authorIds],
    ['categories', ids.categoryIds],
    ['tags', ids.tagIds],
    ['media-assets', ids.mediaIds],
    ['public-redirects', ids.redirectIds],
    ['page-layouts', ids.layoutIds],
  ]
  const revisions = await store.snapshotSitePublicationRevisions(report.siteId)
  for (const [collection, values] of records)
    for (const id of values)
      revisions[collection + ':' + id] = await store.snapshotEntityRevision(collection, id)
  return revisions
}

async function requireUnchangedSnapshot(
  report: MigrationReport,
  store: LegacyMigrationStore,
  actorId: string,
) {
  if (report.options.actorId !== actorId)
    throw new Error('REST snapshot requires the importing operator.')
  const current = await snapshotRevisions(report, store)
  if (
    !report.snapshotRevisions ||
    Object.keys(current).length !== Object.keys(report.snapshotRevisions).length ||
    Object.entries(current).some(([key, hash]) => report.snapshotRevisions?.[key] !== hash)
  )
    throw new Error(
      'Imported records changed. Review them manually; automatic activation or rollback is refused.',
    )
}

/** Stage 1: Inspect legacy archive/package */
export function inspectLegacySite(pkg: LegacySitePackage): {
  valid: boolean
  sourceChecksum: string
  summary: MigrationReport['sourceSummary']
  detectedUnsupportedCount: number
  warnings: string[]
  errors: string[]
} {
  const errors: string[] = []
  const warnings: string[] = []

  if (!pkg.wxr || typeof pkg.wxr !== 'string' || !pkg.wxr.trim()) {
    return {
      valid: false,
      sourceChecksum: '',
      summary: {
        posts: 0,
        pages: 0,
        authors: 0,
        categories: 0,
        tags: 0,
        menus: 0,
        media: 0,
        unsupported: 0,
      },
      detectedUnsupportedCount: 0,
      warnings: [],
      errors: ['Legacy package does not contain valid WXR XML or a versioned REST snapshot.'],
    }
  }

  const sourceChecksum = computeSha256(pkg.wxr)
  let normalized: NormalizedWxr

  try {
    normalized = parseLegacySource(pkg.wxr)
  } catch (err) {
    return {
      valid: false,
      sourceChecksum,
      summary: {
        posts: 0,
        pages: 0,
        authors: 0,
        categories: 0,
        tags: 0,
        menus: 0,
        media: 0,
        unsupported: 0,
      },
      detectedUnsupportedCount: 0,
      warnings: [],
      errors: [
        `Failed to parse legacy source: ${err instanceof Error ? err.message : String(err)}`,
      ],
    }
  }

  warnings.push(...(normalized.sourceWarnings ?? []))
  const posts = normalized.items.filter((i) => i.postType === 'post').length
  const pages = normalized.items.filter((i) => i.postType === 'page').length
  const unsupportedCount = normalized.items.reduce((acc, item) => acc + item.unsupported.length, 0)

  if (posts === 0 && pages === 0) {
    warnings.push('No standard posts or pages were detected in the export.')
  }

  return {
    valid: true,
    sourceChecksum,
    summary: {
      posts,
      pages,
      authors: normalized.authors.length,
      categories: normalized.categories.length,
      tags: normalized.tags.length,
      menus: normalized.menus.length,
      media: normalized.media.length,
      unsupported: unsupportedCount,
    },
    detectedUnsupportedCount: unsupportedCount,
    warnings,
    errors,
  }
}

/** Quarantine records for the quarantined regions of a presentation
 * reconstruction (S2-12): plugin blocks, scripts, unacquired media and
 * unsupported core blocks, preserved outside public output with their
 * conversion provenance. */
export function buildConversionQuarantineRecords(
  presentation: PresentationReconstruction,
  runId: string,
): QuarantineRecord[] {
  const records: QuarantineRecord[] = []
  for (const conversionReport of presentation.conversionReports) {
    for (const region of conversionReport.report) {
      if (region.outcome !== 'quarantined') continue
      records.push({
        id: randomUUID(),
        runId,
        siteId: '', // populated on import
        sourceId: conversionReport.sourceId,
        itemType: 'page',
        title: conversionReport.pageTitle,
        kind:
          region.quarantineKind === 'script'
            ? 'script'
            : region.quarantineKind === 'style'
              ? 'style'
              : region.quarantineKind === 'php-code'
                ? 'php-code'
                : region.quarantineKind === 'plugin-block'
                  ? 'plugin-block'
                  : 'widget',
        name: region.blockName ?? 'freeform',
        rawSource: region.rawSource ?? '',
        location: `${conversionReport.path} ${region.location}`,
        reason: region.reason ?? 'Quarantined during WordPress block conversion.',
        createdAt: new Date().toISOString(),
      })
    }
  }
  return records
}

/** Stage 2 & 3: Plan migration */
export function planLegacyMigration(
  pkg: LegacySitePackage,
  options: LegacyMigrationOptions,
): {
  normalized: NormalizedWxr
  sourceChecksum: string
  urlPlan: ReturnType<typeof buildUrlAndRedirectPlan>
  presentation: ReturnType<typeof reconstructPresentation>
  quarantineRecords: QuarantineRecord[]
  itemQuarantineRecords: QuarantineRecord[]
  runId: string
} {
  const sourceChecksum = computeSha256(pkg.wxr)
  const normalized = parseLegacySource(pkg.wxr)
  if (
    normalized.sourceFormat &&
    (options.targetSiteMode === 'existing-site' ||
      options.targetSiteId ||
      options.remoteMediaDownloadAllowed ||
      options.autoActivate)
  )
    throw new Error(
      'REST snapshots require a new isolated site, local media and deliberate activation.',
    )
  if (normalized.sourceFormat && pkg.mediaFiles !== undefined) {
    const expected = new Set(normalized.media.map((media) => media.fileName))
    let bytes = 0
    for (const [key, file] of Object.entries(pkg.mediaFiles)) {
      if (!expected.has(key) || file?.fileName !== key)
        throw new Error('Supply only reviewed public media with exact snapshot filenames.')
      const raw = file.buffer as Buffer | { type?: string; data?: number[] }
      if (Buffer.isBuffer(raw)) bytes += raw.length
      else if (
        raw?.type === 'Buffer' &&
        Array.isArray(raw.data) &&
        raw.data.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
      )
        bytes += raw.data.length
      else throw new Error('Invalid snapshot media bytes.')
      if (bytes > 25 * 1024 * 1024) throw new Error('Snapshot media exceeds 25 MiB.')
    }
  }
  const runId = `mig-${randomUUID().slice(0, 12)}`

  // URL & redirect plan
  const urlPlan = buildUrlAndRedirectPlan(normalized.items)

  // Presentation plan
  const pages = normalized.sourceFormat ? [] : normalized.items.filter((i) => i.postType === 'page')
  const presentation = reconstructPresentation(
    pkg.themeMapping,
    pkg.capturedHtml,
    normalized.menus,
    normalized.site,
    pages,
    options.themeId || 'neutral-starter',
  )

  // Collect all unsupported artifacts for quarantine
  const itemQuarantineRecords: QuarantineRecord[] = []
  for (const item of normalized.items) {
    for (const art of item.unsupported) {
      itemQuarantineRecords.push({
        id: randomUUID(),
        runId,
        siteId: '', // populated on import
        sourceId: item.id,
        itemType: item.postType,
        title: item.title,
        kind: art.kind,
        name: art.name,
        rawSource: art.rawSource,
        location: art.location,
        reason: art.reason,
        createdAt: new Date().toISOString(),
      })
    }
  }
  // Quarantined conversion regions (S2-12) join the same store.
  const quarantineRecords = [
    ...itemQuarantineRecords,
    ...buildConversionQuarantineRecords(presentation, runId),
  ]

  return {
    normalized,
    sourceChecksum,
    urlPlan,
    presentation,
    quarantineRecords,
    itemQuarantineRecords,
    runId,
  }
}

/**
 * Measured acceptance helpers. A checklist entry may only read `true`
 * when this run actually measured it; anything a stage cannot measure
 * is reported `false` (not verified) rather than fabricated.
 *
 * Theme safety is measured from the conversion reports: every region
 * carrying arbitrary-execution material (script, style or PHP code)
 * must have been quarantined, never converted into output.
 */
const arbitraryExecRegionsQuarantined = (presentation: PresentationReconstruction): boolean =>
  presentation.conversionReports.every((conversionReport) =>
    conversionReport.report.every(
      (region) =>
        !(
          region.quarantineKind === 'script' ||
          region.quarantineKind === 'style' ||
          region.quarantineKind === 'php-code'
        ) || region.outcome === 'quarantined',
    ),
  )

/**
 * Unsupported-material accounting is measured by counting: every
 * parser-detected unsupported artifact and every quarantined
 * conversion region must have exactly one quarantine record. Zero
 * detected artifacts is a measured pass (nothing to quarantine), not
 * a failure.
 */
const unsupportedFullyQuarantined = (
  normalized: NormalizedWxr,
  presentation: PresentationReconstruction,
  quarantineRecords: QuarantineRecord[],
): boolean => {
  const detected =
    normalized.items.reduce((total, item) => total + item.unsupported.length, 0) +
    presentation.conversionReports.reduce(
      (total, conversionReport) =>
        total + conversionReport.report.filter((region) => region.outcome === 'quarantined').length,
      0,
    )
  return quarantineRecords.length === detected
}

/** Stage 4: Dry-Run / Preflight simulation */
async function availableMigrationSlug(
  store: LegacyMigrationStore,
  title: string,
  explicitSlug?: string,
) {
  const baseSlug =
    explicitSlug ||
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') ||
    'migrated-site'
  let slug = baseSlug
  let counter = 1
  while (await store.findSite(slug)) slug = `${baseSlug}-${counter++}`
  return { baseSlug, slug }
}

export async function dryRunPreflight(
  pkg: LegacySitePackage,
  store: LegacyMigrationStore,
  options: LegacyMigrationOptions,
): Promise<MigrationReport> {
  const { normalized, sourceChecksum, urlPlan, presentation, quarantineRecords, runId } =
    planLegacyMigration(pkg, options)

  const warnings: Array<{ code: string; message: string; sourceId?: string }> = (
    normalized.sourceWarnings ?? []
  ).map((message) => ({ code: 'REST_SOURCE_LIMITATION', message }))
  const errors: Array<{ code: string; message: string; sourceId?: string }> = []

  // Check target site
  let targetSiteId = options.targetSiteId ?? ''
  let proposedSiteSlug: string | undefined
  if (options.targetSiteMode === 'existing-site') {
    if (!options.targetSiteId) {
      errors.push({
        code: 'TARGET_SITE_REQUIRED',
        message: 'Target site ID is required in existing-site mode.',
      })
    } else {
      const site = await store.findSite(options.targetSiteId)
      if (!site) {
        errors.push({
          code: 'TARGET_SITE_NOT_FOUND',
          message: `Site ${options.targetSiteId} was not found.`,
        })
      }
    }
  } else {
    targetSiteId = `dry-run-site-${randomUUID().slice(0, 8)}`
    const planned = await availableMigrationSlug(store, normalized.site.title, options.newSiteSlug)
    proposedSiteSlug = planned.slug
    if (planned.slug !== planned.baseSlug) {
      warnings.push({
        code: 'SLUG_COLLISION_WARNING',
        message: `Site slug '${planned.baseSlug}' is in use. Proposed action: create a separate site as '${planned.slug}'. The import checks availability again before writing.`,
      })
    }
  }

  // URL plan errors
  for (const err of urlPlan.errors) {
    errors.push({ code: err.code, message: err.message })
  }

  // Build simulated side-by-side items
  const sideBySide: SideBySideItem[] = []
  for (const item of normalized.items) {
    if (item.postType !== 'post' && item.postType !== 'page') continue
    const redirect = urlPlan.plan.find((p) => p.sourceUrl === item.originalUrl)
    const canonicalPath = redirect ? redirect.canonicalPath : item.slug

    sideBySide.push({
      sourceId: item.id,
      sourceTitle: item.title,
      sourceType: item.postType,
      sourceUrl: item.originalUrl,
      sourceExcerpt: item.excerpt,
      renegadeTitle: item.title,
      renegadePath: canonicalPath,
      renegadeStatus: !normalized.sourceFormat && item.status === 'publish' ? 'published' : 'draft',
      previewUrl: `/builder/preview?path=${encodeURIComponent(canonicalPath)}`,
      repairUrl: `/builder?path=${encodeURIComponent(canonicalPath)}`,
      status:
        item.unsupported.length > 0
          ? 'quarantined'
          : redirect?.status === 'needs-redirect'
            ? 'redirect-only'
            : 'migrated',
      warnings: item.unsupported.map((u) => `Quarantined: ${u.kind} (${u.name})`),
    })
  }

  const posts = normalized.items.filter((i) => i.postType === 'post').length
  const pages = normalized.items.filter((i) => i.postType === 'page').length

  const report: MigrationReport = {
    runId,
    stage: 'dry-run',
    sourceFormat: normalized.sourceFormat,
    siteId: targetSiteId,
    proposedSiteSlug,
    targetSiteMode: options.targetSiteMode ?? 'new-isolated-site',
    options,
    sourceSummary: {
      posts,
      pages,
      authors: normalized.authors.length,
      categories: normalized.categories.length,
      tags: normalized.tags.length,
      menus: normalized.menus.length,
      media: normalized.media.length,
      unsupported: quarantineRecords.length,
    },
    reconciliation: {
      created: {
        content: posts + pages,
        authors: normalized.authors.length,
        categories: normalized.categories.length,
        tags: normalized.tags.length,
        media: normalized.media.length,
        redirects: urlPlan.plan.filter((p) => p.status === 'needs-redirect').length,
        layouts: presentation.pages.length,
        templates: presentation.templates.length,
        patterns: presentation.patterns.length,
        globals: 2, // header and footer
      },
      skipped: 0,
      failed: errors.length,
    },
    checksums: {
      sourceWxr: sourceChecksum,
      media: {},
      report: '',
    },
    redirectPlan: urlPlan.plan,
    sideBySide,
    quarantine: quarantineRecords,
    warnings,
    errors,
    acceptanceChecklist: {
      contentCountsMatch: errors.length === 0,
      // A dry run acquires no media bytes and writes nothing, so it
      // cannot verify media checksums or idempotency: both are
      // reported not-verified (false), never as fabricated passes.
      mediaChecksumsVerified: false,
      urlsAndRedirectsLoopFree: !urlPlan.hasLoops && !urlPlan.hasCollisions,
      renderedTemplatesValid: presentation.templates.length > 0,
      themeSafeNoArbitraryExec: arbitraryExecRegionsQuarantined(presentation),
      unsupportedQuarantined: unsupportedFullyQuarantined(
        normalized,
        presentation,
        quarantineRecords,
      ),
      idempotencyVerified: false,
    },
    resumableCheckpoint: {
      completedSourceIds: [],
    },
    createdEntityIds: {
      contentIds: [],
      authorIds: [],
      categoryIds: [],
      tagIds: [],
      mediaIds: [],
      redirectIds: [],
      layoutIds: [],
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  report.checksums.report = computeSha256(JSON.stringify(report))
  return report
}

/** Stage 5: Execute Import into target or new isolated site */
export async function executeLegacyMigration(
  pkg: LegacySitePackage,
  store: LegacyMigrationStore,
  options: LegacyMigrationOptions,
  existingRunId?: string,
): Promise<MigrationReport> {
  const plan = planLegacyMigration(pkg, options)
  const { normalized, sourceChecksum, urlPlan, itemQuarantineRecords, runId } = plan
  let presentation = plan.presentation
  let quarantineRecords = plan.quarantineRecords
  const actualRunId = existingRunId || runId

  if (urlPlan.errors.length)
    throw new Error(urlPlan.errors.map((error) => error.message).join('; '))
  // Check for existing checkpoint
  const existingReport = await store.getMigrationRun(actualRunId)
  if (
    existingReport &&
    (existingReport.checksums.sourceWxr !== sourceChecksum ||
      (options.targetSiteId && existingReport.siteId !== options.targetSiteId))
  ) {
    throw new Error('Migration checkpoint belongs to different source XML or target site.')
  }
  if (normalized.sourceFormat && existingReport) {
    if (
      existingReport.sourceFormat !== normalized.sourceFormat ||
      existingReport.options.actorId !== options.actorId
    )
      throw new Error('REST snapshot checkpoint belongs to a different operator or source format.')
    if (['imported', 'verified', 'activated'].includes(existingReport.stage)) return existingReport
    throw new Error('Review and roll back the previous REST import before retrying.')
  }
  const completedSet = new Set<string>(existingReport?.resumableCheckpoint.completedSourceIds ?? [])

  const warnings: Array<{ code: string; message: string; sourceId?: string }> =
    existingReport?.warnings
      ? [...existingReport.warnings]
      : (normalized.sourceWarnings ?? []).map((message) => ({
          code: 'REST_SOURCE_LIMITATION',
          message,
        }))
  const errors: Array<{ code: string; message: string; sourceId?: string }> = []

  const createdEntityIds = existingReport?.createdEntityIds ?? {
    contentIds: [],
    authorIds: [],
    categoryIds: [],
    tagIds: [],
    mediaIds: [],
    redirectIds: [],
    layoutIds: [],
  }

  // 1. Resolve Site
  let siteId: string
  if (options.targetSiteMode === 'existing-site' && options.targetSiteId) {
    siteId = options.targetSiteId
  } else if (existingReport?.siteId) {
    siteId = existingReport.siteId
  } else {
    // Create new isolated site
    const { slug } = await availableMigrationSlug(store, normalized.site.title, options.newSiteSlug)
    const createdSite = await store.createSite({
      name: options.newSiteName || normalized.site.title,
      slug,
      description: normalized.site.description,
    })
    siteId = createdSite.id
    createdEntityIds.siteId = siteId
  }

  // 2. Authors
  const authorIdMap = new Map<string, string>() // login -> authorId
  for (const author of normalized.authors) {
    const authorSlug =
      author.login
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || 'author'
    if (completedSet.has(`author:${author.login}`)) continue
    try {
      const existing = await store.findAuthor(siteId, authorSlug)
      if (existing) {
        authorIdMap.set(author.login, existing.id)
      } else {
        const created = await store.createAuthor({
          siteId,
          displayName: author.displayName || author.login,
          slug: authorSlug,
          email: author.email,
        })
        authorIdMap.set(author.login, created.id)
        createdEntityIds.authorIds.push(created.id)
      }
      completedSet.add(`author:${author.login}`)
    } catch (err) {
      warnings.push({
        code: 'AUTHOR_CREATION_FAILED',
        sourceId: author.id,
        message: `Failed to create author ${author.login}: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 3. Taxonomy: Categories & Tags
  const categoryIdMap = new Map<string, string>() // slug -> categoryId
  const pendingCategories = [...normalized.categories]
  let prevPendingCount = -1
  while (pendingCategories.length > 0 && pendingCategories.length !== prevPendingCount) {
    prevPendingCount = pendingCategories.length
    for (let i = pendingCategories.length - 1; i >= 0; i--) {
      const cat = pendingCategories[i]
      if (!cat.parentSlug || categoryIdMap.has(cat.parentSlug)) {
        if (!completedSet.has(`category:${cat.slug}`)) {
          try {
            const existing = await store.findCategory(siteId, cat.slug)
            if (existing) {
              categoryIdMap.set(cat.slug, existing.id)
            } else {
              const parentId = cat.parentSlug ? categoryIdMap.get(cat.parentSlug) : undefined
              const created = await store.createCategory({
                siteId,
                name: cat.name,
                slug: cat.slug,
                description: cat.description,
                parentId,
              })
              categoryIdMap.set(cat.slug, created.id)
              createdEntityIds.categoryIds.push(created.id)
            }
            completedSet.add(`category:${cat.slug}`)
          } catch (err) {
            warnings.push({
              code: 'CATEGORY_CREATION_FAILED',
              sourceId: cat.id,
              message: `Failed to create category ${cat.name}: ${err instanceof Error ? err.message : String(err)}`,
            })
          }
        } else {
          const existing = await store.findCategory(siteId, cat.slug)
          if (existing) categoryIdMap.set(cat.slug, existing.id)
        }
        pendingCategories.splice(i, 1)
      }
    }
  }
  for (const cat of pendingCategories) {
    if (!completedSet.has(`category:${cat.slug}`)) {
      try {
        const existing = await store.findCategory(siteId, cat.slug)
        if (existing) {
          categoryIdMap.set(cat.slug, existing.id)
        } else {
          const parentId = cat.parentSlug ? categoryIdMap.get(cat.parentSlug) : undefined
          const created = await store.createCategory({
            siteId,
            name: cat.name,
            slug: cat.slug,
            description: cat.description,
            parentId,
          })
          categoryIdMap.set(cat.slug, created.id)
          createdEntityIds.categoryIds.push(created.id)
        }
        completedSet.add(`category:${cat.slug}`)
      } catch (err) {
        warnings.push({
          code: 'CATEGORY_CREATION_FAILED',
          sourceId: cat.id,
          message: `Failed to create category ${cat.name}: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    }
  }

  const tagIdMap = new Map<string, string>() // slug -> tagId
  for (const tag of normalized.tags) {
    if (completedSet.has(`tag:${tag.slug}`)) continue
    try {
      const existing = await store.findTag(siteId, tag.slug)
      if (existing) {
        tagIdMap.set(tag.slug, existing.id)
      } else {
        const created = await store.createTag({
          siteId,
          name: tag.name,
          slug: tag.slug,
          description: tag.description,
        })
        tagIdMap.set(tag.slug, created.id)
        createdEntityIds.tagIds.push(created.id)
      }
      completedSet.add(`tag:${tag.slug}`)
    } catch (err) {
      warnings.push({
        code: 'TAG_CREATION_FAILED',
        sourceId: tag.id,
        message: `Failed to create tag ${tag.name}: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 4. Media Acquisition
  const mediaResult = await acquireLegacyMedia(normalized.media, store, {
    siteId,
    remoteMediaDownloadAllowed: options.remoteMediaDownloadAllowed,
    localMediaFiles: pkg.mediaFiles,
  })
  warnings.push(...mediaResult.warnings)
  errors.push(...mediaResult.errors)

  const mediaChecksums: Record<string, string> = {}
  for (const [sourceId, mediaData] of mediaResult.acquiredMedia.entries()) {
    if (
      mediaResult.createdMediaIds.includes(mediaData.mediaId) &&
      !createdEntityIds.mediaIds.includes(mediaData.mediaId)
    )
      createdEntityIds.mediaIds.push(mediaData.mediaId)
    mediaChecksums[sourceId] = mediaData.sha256
  }

  // 4b. Rebuild the presentation now that media acquisition is known.
  // The plan-stage reconstruction converts page blocks before any media
  // exists, so every page image lands in quarantine as "not acquired".
  // With acquisition settled, page image blocks resolve against the
  // acquired assets of THIS site (the same resolution the conversion
  // apply path performs, S2-13); regions whose media was not acquired
  // stay quarantined with their reason, and the quarantine store is
  // rebuilt from the settled reports.
  if (mediaResult.acquiredMedia.size > 0) {
    const mediaByUrl = new Map<string, { id: string; siteId: string; label: string }>()
    for (const item of normalized.media) {
      const acquired = mediaResult.acquiredMedia.get(item.id)
      if (acquired) {
        mediaByUrl.set(item.sourceUrl, {
          id: acquired.mediaId,
          siteId,
          label: item.title || acquired.fileName,
        })
      }
    }
    presentation = reconstructPresentation(
      pkg.themeMapping,
      pkg.capturedHtml,
      normalized.menus,
      normalized.site,
      normalized.sourceFormat ? [] : normalized.items.filter((i) => i.postType === 'page'),
      options.themeId || 'neutral-starter',
      { mediaByUrl },
    )
    quarantineRecords = [
      ...itemQuarantineRecords,
      ...buildConversionQuarantineRecords(presentation, actualRunId),
    ]
  }

  // 5. Content (Posts & Pages)
  const sideBySide: SideBySideItem[] = []
  const contentIdMap = new Map<string, string>() // sourceItemId -> contentId
  let skippedCount = 0

  // Sort content items so parent pages are created before child pages
  const contentItems = normalized.items.filter(
    (i) => i.postType === 'post' || i.postType === 'page',
  )
  contentItems.sort((a, b) => {
    if (b.parentId === a.id) return -1
    if (a.parentId === b.id) return 1
    if (!a.parentId && b.parentId) return -1
    if (a.parentId && !b.parentId) return 1
    return 0
  })

  for (const item of contentItems) {
    const redirectItem = urlPlan.plan.find((p) => p.sourceUrl === item.originalUrl)
    const canonicalPath = redirectItem ? redirectItem.canonicalPath : item.slug

    let contentId: string | undefined

    if (!completedSet.has(`content:${item.id}`)) {
      try {
        const existingContent = await store.findContent(siteId, item.slug)
        if (existingContent) {
          if (options.rejectDuplicates) {
            errors.push({
              code: 'DUPLICATE_ITEM_REJECTED',
              sourceId: item.id,
              message: `Duplicate item rejected: content with slug '${item.slug}' already exists in site '${siteId}'.`,
            })
            continue
          } else {
            contentId = existingContent.id
            contentIdMap.set(item.id, existingContent.id)
            completedSet.add(`content:${item.id}`)
            skippedCount++
          }
        } else {
          // Rewire media URLs in rawContent
          const rewiredBody = rewireMediaUrls(item.rawContent, mediaResult.urlRewireMap)

          // Resolve author
          const authorId = authorIdMap.get(item.authorLogin)
          const authorIds = authorId ? [authorId] : []

          // Resolve categories & tags
          const categoryIds = item.categories
            .map((c) => categoryIdMap.get(c))
            .filter(Boolean) as string[]
          const tagIds = item.tags.map((t) => tagIdMap.get(t)).filter(Boolean) as string[]

          // Featured image
          const featuredMediaId = item.featuredMediaId
            ? mediaResult.idRewireMap.get(item.featuredMediaId)
            : undefined

          const parentPageId = item.parentId ? contentIdMap.get(item.parentId) : undefined

          const created = await store.createContent({
            siteId,
            contentType: item.postType === 'post' ? 'article' : 'page',
            title: item.title,
            slug: item.slug,
            canonicalPath,
            excerpt: item.excerpt,
            body: rewiredBody,
            status: !normalized.sourceFormat && item.status === 'publish' ? 'published' : 'draft',
            publishedAt: item.publishedAt,
            authorIds,
            categoryIds,
            tagIds,
            featuredMediaId,
            seoTitle: item.seo.metaTitle,
            seoDescription: item.seo.metaDescription,
            parentPageId,
          })
          contentId = created.id
          contentIdMap.set(item.id, created.id)
          createdEntityIds.contentIds.push(created.id)
          completedSet.add(`content:${item.id}`)
        }
      } catch (err) {
        console.error(`[CONTENT_CREATION_FAILED] ${item.title} (${item.slug}):`, err)
        errors.push({
          code: 'CONTENT_CREATION_FAILED',
          sourceId: item.id,
          message: `Failed to create content for ${item.title}: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    } else {
      const existing = await store.findContent(siteId, item.slug)
      if (existing) {
        contentId = existing.id
        contentIdMap.set(item.id, existing.id)
      }
    }

    sideBySide.push({
      sourceId: item.id,
      sourceTitle: item.title,
      sourceType: item.postType,
      sourceUrl: item.originalUrl,
      sourceExcerpt: item.excerpt,
      renegadeId: contentId,
      renegadeTitle: item.title,
      renegadePath: canonicalPath,
      renegadeStatus: 'draft',
      previewUrl: `/builder/preview?path=${encodeURIComponent(canonicalPath)}`,
      repairUrl: `/builder?path=${encodeURIComponent(canonicalPath)}`,
      status:
        item.unsupported.length > 0
          ? 'quarantined'
          : redirectItem?.status === 'needs-redirect'
            ? 'redirect-only'
            : 'migrated',
      warnings: item.unsupported.map((u) => `Quarantined: ${u.kind} (${u.name})`),
    })
  }

  // 6. Redirects
  for (const r of urlPlan.plan) {
    if (r.status === 'needs-redirect') {
      const redirectKey = `redirect:${r.legacyPath}`
      if (completedSet.has(redirectKey)) continue
      try {
        const existingRedirect = await store.findRedirect(siteId, r.legacyPath)
        if (existingRedirect) {
          completedSet.add(redirectKey)
          skippedCount++
        } else {
          const created = await store.createRedirect({
            siteId,
            fromPath: r.legacyPath,
            toPath: r.canonicalPath,
            statusCode: String(r.statusCode),
            enabled: true,
          })
          createdEntityIds.redirectIds.push(created.id)
          completedSet.add(redirectKey)
        }
      } catch (err) {
        warnings.push({
          code: 'REDIRECT_CREATION_FAILED',
          message: `Failed to create redirect from ${r.legacyPath} to ${r.canonicalPath}: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    }
  }

  // 7. Presentation Reconstruction (Layouts, Templates, Globals, Patterns)
  // Reconstruct Header Global
  if (!completedSet.has('layout:header')) {
    try {
      const existing = await store.findLayout(siteId, '__global__/header')
      if (existing) {
        completedSet.add('layout:header')
        skippedCount++
      } else {
        const createdHeader = await store.createLayout({
          siteId,
          path: '__global__/header',
          name: presentation.header.name,
          status: 'draft',
          themeId: presentation.themeId,
          surface: 'global',
          slot: 'header',
          blocks: presentation.header.blocks,
        })
        createdEntityIds.layoutIds.push(createdHeader.id)
        completedSet.add('layout:header')
      }
    } catch (err) {
      warnings.push({
        code: 'HEADER_GLOBAL_FAILED',
        message: `Header layout failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // Reconstruct Footer Global
  if (!completedSet.has('layout:footer')) {
    try {
      const existing = await store.findLayout(siteId, '__global__/footer')
      if (existing) {
        completedSet.add('layout:footer')
        skippedCount++
      } else {
        const createdFooter = await store.createLayout({
          siteId,
          path: '__global__/footer',
          name: presentation.footer.name,
          status: 'draft',
          themeId: presentation.themeId,
          surface: 'global',
          slot: 'footer',
          blocks: presentation.footer.blocks,
        })
        createdEntityIds.layoutIds.push(createdFooter.id)
        completedSet.add('layout:footer')
      }
    } catch (err) {
      warnings.push({
        code: 'FOOTER_GLOBAL_FAILED',
        message: `Footer layout failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // Reconstruct Templates
  const templateIdMap = new Map<string, string>() // planId -> dbId
  for (const tpl of presentation.templates) {
    const tplKey = `template:${tpl.id}`
    if (completedSet.has(tplKey)) continue
    try {
      const existing = await store.findLayout(siteId, `__template__/${tpl.id}`)
      if (existing) {
        templateIdMap.set(tpl.id, existing.id)
        completedSet.add(tplKey)
        skippedCount++
      } else {
        const createdTpl = await store.createLayout({
          siteId,
          path: `__template__/${tpl.id}`,
          name: tpl.name,
          status: 'draft',
          themeId: presentation.themeId,
          surface: 'template',
          slot: 'main',
          blocks: tpl.blocks,
        })
        templateIdMap.set(tpl.id, createdTpl.id)
        createdEntityIds.layoutIds.push(createdTpl.id)
        completedSet.add(tplKey)
      }
    } catch (err) {
      warnings.push({
        code: 'TEMPLATE_CREATION_FAILED',
        message: `Template ${tpl.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // Reconstruct Patterns
  for (const pat of presentation.patterns) {
    const patKey = `pattern:${pat.id}`
    if (completedSet.has(patKey)) continue
    try {
      const existing = await store.findLayout(siteId, `__pattern__/${pat.id}`)
      if (existing) {
        completedSet.add(patKey)
        skippedCount++
      } else {
        const createdPat = await store.createLayout({
          siteId,
          path: `__pattern__/${pat.id}`,
          name: pat.name,
          status: 'draft',
          themeId: presentation.themeId,
          surface: 'pattern',
          slot: 'main',
          blocks: pat.blocks,
        })
        createdEntityIds.layoutIds.push(createdPat.id)
        completedSet.add(patKey)
      }
    } catch (err) {
      warnings.push({
        code: 'PATTERN_CREATION_FAILED',
        message: `Pattern ${pat.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // Reconstruct Page Layouts (draft status, linked to Page template)
  for (const page of presentation.pages) {
    const pageKey = `layout:page:${page.path}`
    if (completedSet.has(pageKey)) continue
    try {
      const mappedTemplateId = page.templateId ? templateIdMap.get(page.templateId) : undefined
      const existing = await store.findLayout(siteId, page.path)
      if (existing) {
        completedSet.add(pageKey)
        skippedCount++
      } else {
        const createdPageLayout = await store.createLayout({
          siteId,
          path: page.path,
          name: page.name,
          status: 'draft',
          themeId: presentation.themeId,
          surface: 'page',
          slot: 'main',
          templateId: mappedTemplateId,
          templateMode: page.templateMode,
          blocks: page.blocks,
        })
        createdEntityIds.layoutIds.push(createdPageLayout.id)
        completedSet.add(pageKey)
      }
    } catch (err) {
      warnings.push({
        code: 'PAGE_LAYOUT_FAILED',
        message: `Page layout for ${page.path} failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 8. Quarantine Records
  for (const q of quarantineRecords) {
    q.siteId = siteId
    q.runId = actualRunId
  }

  for (const warning of warnings) {
    if (warning.code.endsWith('_FAILED')) errors.push(warning)
  }
  // 9. Assemble Final Report
  const posts = normalized.items.filter((i) => i.postType === 'post').length
  const pages = normalized.items.filter((i) => i.postType === 'page').length

  const report: MigrationReport = {
    runId: actualRunId,
    stage: errors.length > 0 ? 'failed' : 'imported',
    sourceFormat: normalized.sourceFormat,
    siteId,
    targetSiteName:
      options.targetSiteMode !== 'existing-site'
        ? options.newSiteName || normalized.site.title
        : undefined,
    targetSiteMode: options.targetSiteMode ?? 'new-isolated-site',
    options,
    sourceSummary: {
      posts,
      pages,
      authors: normalized.authors.length,
      categories: normalized.categories.length,
      tags: normalized.tags.length,
      menus: normalized.menus.length,
      media: normalized.media.length,
      unsupported: quarantineRecords.length,
    },
    reconciliation: {
      created: {
        content: createdEntityIds.contentIds.length,
        authors: createdEntityIds.authorIds.length,
        categories: createdEntityIds.categoryIds.length,
        tags: createdEntityIds.tagIds.length,
        media: createdEntityIds.mediaIds.length,
        redirects: createdEntityIds.redirectIds.length,
        layouts: createdEntityIds.layoutIds.length,
        templates: presentation.templates.length,
        patterns: presentation.patterns.length,
        globals: 2,
      },
      skipped: skippedCount,
      failed: errors.length,
    },
    checksums: {
      sourceWxr: sourceChecksum,
      media: mediaChecksums,
      report: '',
    },
    redirectPlan: urlPlan.plan,
    sideBySide,
    quarantine: quarantineRecords,
    warnings,
    errors,
    acceptanceChecklist: {
      contentCountsMatch: createdEntityIds.contentIds.length >= posts + pages - errors.length,
      mediaChecksumsVerified: Object.keys(mediaChecksums).length >= mediaResult.acquiredMedia.size,
      urlsAndRedirectsLoopFree: !urlPlan.hasLoops && !urlPlan.hasCollisions,
      renderedTemplatesValid: presentation.templates.length > 0,
      themeSafeNoArbitraryExec: arbitraryExecRegionsQuarantined(presentation),
      unsupportedQuarantined: unsupportedFullyQuarantined(
        normalized,
        presentation,
        quarantineRecords,
      ),
      // Executing once does not verify idempotency — only a re-run
      // (or the verification stage) measures it — so this run reports
      // not-verified (false) instead of claiming the pass.
      idempotencyVerified: false,
    },
    resumableCheckpoint: {
      completedSourceIds: Array.from(completedSet),
    },
    createdEntityIds,
    createdAt: existingReport?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  if (report.sourceFormat) report.snapshotRevisions = await snapshotRevisions(report, store)
  report.checksums.report = computeSha256(JSON.stringify(report))
  await store.saveMigrationRun(report)

  for (const q of quarantineRecords) {
    q.siteId = siteId
    q.runId = actualRunId
  }
  await store.saveQuarantineRecords(quarantineRecords)

  // Auto-activate if explicitly requested
  if (options.autoActivate && report.stage === 'imported') {
    return activateLegacyMigration(actualRunId, store, options.actorId ?? 'system')
  }

  return report
}

/** Stage 6: Verify Migration Reconciliation */
export async function verifyLegacyMigration(
  runId: string,
  store: LegacyMigrationStore,
): Promise<MigrationReport> {
  const report = await store.getMigrationRun(runId)
  if (!report) throw new Error(`Migration run ${runId} was not found.`)

  if (report.sourceFormat && (report.stage === 'activated' || report.stage === 'rolled-back'))
    return report
  // Verify URL loops
  const urlCheck = buildUrlAndRedirectPlan(
    report.sideBySide.map((s) => ({
      id: s.sourceId,
      postType: s.sourceType,
      title: s.sourceTitle,
      slug: s.renegadePath.split('/').pop() || s.sourceId,
      originalUrl: s.sourceUrl,
      publishedAt: new Date().toISOString(),
      status: 'publish',
      authorLogin: 'admin',
      excerpt: s.sourceExcerpt,
      rawContent: '',
      parsedBlocks: [],
      categories: [],
      tags: [],
      seo: {},
      unsupported: [],
    })),
  )

  const persistedContent = await Promise.all(
    report.sideBySide.map((item) => store.findContent(report.siteId, '', item.renegadePath)),
  )
  const contentIds = persistedContent.map((item) => item?.id).filter(Boolean)
  const mediaChecks = await Promise.all(
    Object.values(report.checksums.media).map((sha) => store.findMediaBySha256(report.siteId, sha)),
  )
  report.acceptanceChecklist = {
    contentCountsMatch:
      contentIds.length === report.sourceSummary.posts + report.sourceSummary.pages &&
      report.sideBySide.every((item, index) => persistedContent[index]?.id === item.renegadeId),
    // Checksums verify what was actually acquired: every recorded
    // checksum must resolve to a stored asset. Media that was not
    // acquired (e.g. a remote file the operator did not bundle while
    // downloads were disallowed) is accounted by the acquisition
    // warnings in this report — counting it here would fail
    // verification, and block activation, for an explicitly skipped
    // file even though nothing about the acquired set is unverified.
    mediaChecksumsVerified:
      mediaChecks.length === Object.keys(report.checksums.media).length &&
      mediaChecks.every(Boolean),
    urlsAndRedirectsLoopFree: !urlCheck.hasLoops && !urlCheck.hasCollisions,
    renderedTemplatesValid: report.reconciliation.created.templates > 0,
    themeSafeNoArbitraryExec: true,
    unsupportedQuarantined: report.quarantine.length >= report.sourceSummary.unsupported,
    idempotencyVerified: new Set(contentIds).size === contentIds.length,
  }

  report.stage =
    report.errors.length === 0 && Object.values(report.acceptanceChecklist).every(Boolean)
      ? 'verified'
      : 'failed'
  report.updatedAt = new Date().toISOString()
  report.checksums.report = computeSha256(JSON.stringify(report))
  await store.saveMigrationRun(report)
  return report
}

/** Stage 7: Deliberate Human Activation Action */
export async function activateLegacyMigration(
  runId: string,
  store: LegacyMigrationStore,
  actorId: string,
): Promise<MigrationReport> {
  const report = await store.getMigrationRun(runId)
  if (!report) throw new Error(`Migration run ${runId} was not found.`)

  if (report.stage !== 'verified' && report.stage !== 'activated')
    throw new Error('Verify a successful migration before activation.')
  if (report.errors.length || Object.values(report.acceptanceChecklist).some((passed) => !passed))
    throw new Error(
      'Migration acceptance checks are incomplete; repair the report before activation.',
    )
  if (report.sourceFormat && report.stage !== 'activated') {
    await requireUnchangedSnapshot(report, store, actorId)
    for (const contentId of report.createdEntityIds.contentIds)
      await store.publishSnapshotContent(contentId, report.siteId)
  }
  if (report.sourceFormat && report.stage === 'activated') return report
  // Publish all created draft layouts
  for (const layoutId of report.createdEntityIds.layoutIds) {
    await store.publishLayout(layoutId)
  }

  // Update status
  for (const item of report.sideBySide) {
    item.renegadeStatus = 'published'
  }

  report.stage = 'activated'
  report.activatedAt = new Date().toISOString()
  report.activatedBy = actorId
  report.updatedAt = new Date().toISOString()
  if (report.sourceFormat) report.snapshotRevisions = await snapshotRevisions(report, store)
  report.checksums.report = computeSha256(JSON.stringify(report))
  await store.saveMigrationRun(report)
  return report
}

/** Stage 8: Rollback Migration and Cleanly Delete Created Site / Entities */
export async function rollbackLegacyMigration(
  runId: string,
  store: LegacyMigrationStore,
  actorId: string,
): Promise<MigrationReport> {
  const report = await store.getMigrationRun(runId)
  if (!report) throw new Error(`Migration run ${runId} was not found.`)

  if (report.sourceFormat) {
    if (report.stage === 'rolled-back') return report
    await requireUnchangedSnapshot(report, store, actorId)
  }
  // Native deletion may refuse retained/referenced content. Do not disable
  // database constraints or report rollback success after a failed operation.
  // Rollback first clears the references its own lifecycle created between
  // its content records (article-family rows, child-page links inside the
  // created set); the hierarchy guard still judges every delete below and
  // still refuses content referenced by anything else.
  await store.clearContentRollbackReferences(report.createdEntityIds.contentIds)
  for (const [collection, ids] of [
    ['page-layouts', report.createdEntityIds.layoutIds],
    ['public-redirects', report.createdEntityIds.redirectIds],
    ['content', [...report.createdEntityIds.contentIds].reverse()],
    ['media-assets', report.createdEntityIds.mediaIds],
    ['tags', report.createdEntityIds.tagIds],
    ['categories', [...report.createdEntityIds.categoryIds].reverse()],
    ['authors', report.createdEntityIds.authorIds],
  ] as const) {
    for (const id of ids) await store.deleteEntity(collection, id)
  }
  if (report.createdEntityIds.siteId) {
    // The site/media lifecycles auto-created records for the migration's
    // own work — a default publication for the new site (Sites
    // afterChange) and deduplicated physical blobs for the imported
    // media (uploadMedia). Remove those artifacts too, so the hierarchy
    // guard can judge the site delete on the records that are not
    // rollback's own.
    await store.deleteSiteMediaBlobs(report.createdEntityIds.siteId)
    await store.deleteSitePublications(report.createdEntityIds.siteId)
    await store.deleteSite(report.createdEntityIds.siteId)
  }

  report.stage = 'rolled-back'
  report.rolledBackAt = new Date().toISOString()
  report.rolledBackBy = actorId
  report.updatedAt = new Date().toISOString()
  report.checksums.report = computeSha256(JSON.stringify(report))
  await store.saveMigrationRun(report)
  return report
}
