/**
 * ACQ-01C — the link-in-bio hub service (charter §6.1/§6.4).
 *
 * The hub lives on the customer’s own domain (the public `/links`
 * route), carries no forced Renegade branding, and maps each tile to
 * a SPECIFIC source or landing page — not only the generic homepage.
 * Tiles are first-class rows with schedule/expiry windows and an
 * optional campaign mapping; this module owns the serving decision:
 * which hub (published + public, on this site, at this path) and
 * which of its tiles are visible at a moment in time.
 *
 * Honesty rules:
 * - a draft or private hub is indistinguishable from no hub (the
 *   route answers 404 — a draft’s existence is not public data);
 * - a tile outside its window is not rendered, and an internal tile
 *   whose stored target no longer validates as a safe same-site path
 *   is dropped, never repaired into a different destination;
 * - external tiles are curated outbound links rendered as plain
 *   links by the route — they never pass through the tracked
 *   redirect service, so the hub claims no measurement it does not
 *   have. For bio-only attribution the hub identifies the tile and
 *   its campaign mapping, never an exact original impression.
 */
import type { Payload } from 'payload'

import { isSafeSameSitePath } from '../public/redirect-manager'

export type HubTileRow = {
  id: string
  label: string
  kind: string
  targetPath?: string | null
  externalUrl?: string | null
  campaignId?: string | null
  pinned?: boolean | null
  sortOrder?: number | null
  startsAt?: string | null
  expiresAt?: string | null
}

export type VisibleTile = {
  id: string
  label: string
  kind: 'page' | 'source' | 'external' | 'cta'
  href: string
  external: boolean
  pinned: boolean
  campaignId: string | null
}

const relId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: unknown } | null | undefined)?.id ?? '')

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * The tiles visible at a moment, in render order: pinned first
 * (sort order among themselves), then the rest by sort order. A tile
 * is visible only inside its window and only with a usable target —
 * a safe same-site path for internal kinds, an http(s) URL for
 * external tiles.
 */
export function visibleHubTiles(tiles: readonly HubTileRow[], now: Date): VisibleTile[] {
  const at = now.getTime()
  const visible: VisibleTile[] = []
  for (const tile of tiles) {
    if (tile.startsAt && Date.parse(tile.startsAt) > at) continue
    if (tile.expiresAt && Date.parse(tile.expiresAt) <= at) continue
    if (tile.kind === 'external') {
      if (!isHttpUrl(tile.externalUrl)) continue
      visible.push({
        id: tile.id,
        label: tile.label,
        kind: 'external',
        href: tile.externalUrl as string,
        external: true,
        pinned: tile.pinned === true,
        campaignId: tile.campaignId ?? null,
      })
      continue
    }
    if (!isSafeSameSitePath(tile.targetPath)) continue
    const kind = tile.kind === 'source' || tile.kind === 'cta' ? tile.kind : 'page'
    visible.push({
      id: tile.id,
      label: tile.label,
      kind,
      href: tile.targetPath,
      external: false,
      pinned: tile.pinned === true,
      campaignId: tile.campaignId ?? null,
    })
  }
  const order = (a: VisibleTile, b: VisibleTile, rows: Map<string, HubTileRow>) =>
    (rows.get(a.id)?.sortOrder ?? 0) - (rows.get(b.id)?.sortOrder ?? 0)
  const rows = new Map(tiles.map((tile) => [tile.id, tile]))
  return [
    ...visible.filter((tile) => tile.pinned).sort((a, b) => order(a, b, rows)),
    ...visible.filter((tile) => !tile.pinned).sort((a, b) => order(a, b, rows)),
  ]
}

export type LoadedHub = {
  id: string
  title: string
  headerText: string | null
  primary: { label: string; href: string } | null
  locale: string | null
  seoNoIndex: boolean
  tiles: VisibleTile[]
}

/**
 * Load the servable hub for a site at a path. Returns null when no
 * published, public hub exists there — the caller answers 404, so a
 * draft hub’s existence is never leaked.
 */
export async function loadPublishedHub(
  payload: Payload,
  input: { siteId: string; path?: string; now?: Date },
): Promise<LoadedHub | null> {
  const now = input.now ?? new Date()
  const path = input.path ?? '/links'
  const found = await payload.find({
    collection: 'link-hubs',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { path: { equals: path } },
        { status: { equals: 'published' } },
        { visibility: { equals: 'public' } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const hub = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (!hub) return null
  const tileResult = await payload.find({
    collection: 'link-hub-tiles',
    where: { and: [{ site: { equals: input.siteId } }, { hub: { equals: String(hub.id) } }] },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  const rows: HubTileRow[] = tileResult.docs.map((doc) => {
    const tile = doc as unknown as Record<string, unknown>
    return {
      id: String(tile.id),
      label: String(tile.label ?? ''),
      kind: String(tile.kind ?? 'page'),
      targetPath: (tile.targetPath as string | null) ?? null,
      externalUrl: (tile.externalUrl as string | null) ?? null,
      campaignId: tile.campaign ? relId(tile.campaign) || null : null,
      pinned: tile.pinned === true,
      sortOrder: typeof tile.sortOrder === 'number' ? tile.sortOrder : 0,
      startsAt: (tile.startsAt as string | null) ?? null,
      expiresAt: (tile.expiresAt as string | null) ?? null,
    }
  })
  const primaryLabel = (hub.primaryLabel as string | null) ?? null
  const primaryTargetPath = (hub.primaryTargetPath as string | null) ?? null
  return {
    id: String(hub.id),
    title: String(hub.title ?? ''),
    headerText: (hub.headerText as string | null) ?? null,
    primary:
      primaryLabel && isSafeSameSitePath(primaryTargetPath)
        ? { label: primaryLabel, href: primaryTargetPath }
        : null,
    locale: (hub.locale as string | null) ?? null,
    seoNoIndex: hub.seoNoIndex === true,
    tiles: visibleHubTiles(rows, now),
  }
}
