import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'

import { readThemeState, themePool, type ThemeState } from '../../presentation/lifecycle'
import type { WordpressThemeConversion } from './wordpress-theme'

/**
 * Apply / rollback seam for WordPress theme conversions (RC4-04 S4).
 *
 * What is wired:
 * - Converted layouts are staged as draft `page-layouts` records
 *   (templates as template-surface layouts, header/footer parts as
 *   global-surface layouts in their declared slot), each carrying a
 *   `wordpress-theme-conversion` revision-history entry with the
 *   staging id. Staging refuses to overwrite any existing layout path
 *   on the site.
 * - The converted token draft, token notes, unsupported list and
 *   not-converted list are staged on a manifest layout record, along
 *   with a snapshot of the site's prior presentation theme state.
 *
 * What is deliberately NOT wired:
 * - The token draft is not activated (or even drafted) in
 *   `presentation_theme_state`: the theme lifecycle only drafts
 *   installed theme packages (id + version + digest + renderer), and a
 *   converted WordPress theme is not an installed package. Staging
 *   therefore never touches the site's active theme; rollback restores
 *   the prior state by removing the staged layouts and verifying the
 *   theme state still equals the staged snapshot.
 */
export type WordpressThemeStaging = {
  stagingId: string
  siteId: string
  layoutIds: string[]
  manifestLayoutId: string
  priorThemeState: ThemeState
}

export type WordpressThemeRollback = {
  stagingId: string
  removedLayoutIds: string[]
  priorThemeState: ThemeState | null
  themeState: ThemeState
  /** True when the site's theme state equals the staged prior snapshot. */
  themeStateRestored: boolean
}

const STAGING_ACTION = 'wordpress-theme-conversion'

/** Key-order-insensitive stringify: theme state round-trips through
    jsonb columns, which do not preserve object key order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

type LayoutRecord = Record<string, unknown> & { id: string }

async function siteLayouts(payload: Payload, siteId: string): Promise<LayoutRecord[]> {
  const found = await payload.find({
    collection: 'page-layouts',
    where: { site: { equals: siteId } },
    limit: 1000,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs as unknown as LayoutRecord[]
}

function stagingEntry(record: LayoutRecord, stagingId?: string) {
  const history = Array.isArray(record.revisionHistory) ? record.revisionHistory : []
  for (const entry of history as Array<Record<string, unknown>>) {
    if (entry?.action !== STAGING_ACTION) continue
    if (stagingId && entry.stagingId !== stagingId) continue
    return entry
  }
  return null
}

export async function stageWordpressThemeConversion(
  payload: Payload,
  args: {
    siteId: string
    conversion: WordpressThemeConversion
    stagingId?: string
    themeId?: string
  },
): Promise<WordpressThemeStaging> {
  const stagingId = args.stagingId ?? `wp-theme-${randomUUID()}`
  const themeId = args.themeId ?? 'neutral-starter'
  const priorThemeState = await readThemeState(themePool(payload), args.siteId)

  const existing = await siteLayouts(payload, args.siteId)
  const existingPaths = new Set(existing.map((record) => String(record.path ?? '')))
  const firstPath = args.conversion.layouts[0]?.path ?? '/converted/wordpress-theme/layout'
  const prefix = firstPath.includes('/parts/')
    ? firstPath.split('/parts/')[0]
    : firstPath.slice(0, firstPath.lastIndexOf('/'))
  const manifestPath = `${prefix || '/converted/wordpress-theme'}/manifest`
  const targets = [...args.conversion.layouts.map((layout) => layout.path), manifestPath]
  const collisions = targets.filter((path) => existingPaths.has(path))
  if (collisions.length) {
    throw new Error(
      `WordPress theme staging refused: layout paths already exist on this site: ${collisions.join(', ')}. Roll back the earlier staging first.`,
    )
  }

  const created: string[] = []
  try {
    const manifest = (await payload.create({
      collection: 'page-layouts',
      overrideAccess: true,
      data: {
        site: args.siteId,
        name: 'WordPress theme conversion manifest',
        path: manifestPath,
        themeId,
        surface: 'pattern',
        slot: 'main',
        status: 'draft',
        layoutVersion: 1,
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [
          {
            revision: 1,
            blocks: [],
            unknownBlocks: [],
            action: STAGING_ACTION,
            role: 'manifest',
            stagingId,
            savedAt: new Date().toISOString(),
            tokens: args.conversion.tokens,
            tokenNotes: args.conversion.tokenNotes,
            unsupported: args.conversion.unsupported,
            notConverted: args.conversion.notConverted,
            coverage: args.conversion.coverage,
            priorThemeState,
          },
        ],
      },
    } as never)) as unknown as LayoutRecord
    created.push(String(manifest.id))

    for (const layout of args.conversion.layouts) {
      const record = (await payload.create({
        collection: 'page-layouts',
        overrideAccess: true,
        data: {
          site: args.siteId,
          name: `WordPress theme: ${layout.file}`,
          path: layout.path,
          themeId,
          surface: layout.surface,
          slot: layout.slot,
          status: 'draft',
          layoutVersion: 1,
          blocks: layout.blocks,
          unknownBlocks: [],
          revision: 1,
          revisionHistory: [
            {
              revision: 1,
              blocks: layout.blocks,
              unknownBlocks: [],
              action: STAGING_ACTION,
              role: 'layout',
              stagingId,
              sourceFile: layout.file,
              savedAt: new Date().toISOString(),
              report: layout.report,
            },
          ],
        },
      } as never)) as unknown as LayoutRecord
      created.push(String(record.id))
    }
  } catch (error) {
    /* A failed staging leaves nothing behind. */
    for (const id of created) {
      await payload
        .delete({ collection: 'page-layouts', id, overrideAccess: true })
        .catch(() => undefined)
    }
    throw error
  }

  return {
    stagingId,
    siteId: args.siteId,
    layoutIds: created,
    manifestLayoutId: created[0],
    priorThemeState,
  }
}

export async function rollbackWordpressThemeConversion(
  payload: Payload,
  args: { siteId: string; stagingId: string },
): Promise<WordpressThemeRollback> {
  const existing = await siteLayouts(payload, args.siteId)
  const staged = existing.filter((record) => stagingEntry(record, args.stagingId))
  let priorThemeState: ThemeState | null = null
  for (const record of staged) {
    const entry = stagingEntry(record, args.stagingId)
    if (entry?.role === 'manifest' && entry.priorThemeState) {
      priorThemeState = entry.priorThemeState as ThemeState
    }
  }
  const removedLayoutIds: string[] = []
  for (const record of staged) {
    await payload.delete({
      collection: 'page-layouts',
      id: String(record.id),
      overrideAccess: true,
    })
    removedLayoutIds.push(String(record.id))
  }
  const themeState = await readThemeState(themePool(payload), args.siteId)
  return {
    stagingId: args.stagingId,
    removedLayoutIds,
    priorThemeState,
    themeState,
    themeStateRestored:
      priorThemeState !== null && stableStringify(themeState) === stableStringify(priorThemeState),
  }
}
