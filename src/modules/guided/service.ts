/**
 * SITE-02 PX-14 — guided facts gatherer (server side).
 *
 * Assembles the GuidedSiteFacts the pure checklist / suggestions /
 * handoff builders consume, from the same records the guided-setup
 * route already reads (starter status, starter examples) plus one
 * layouts read and one form-definitions read per site. Facts are
 * observed state only — nothing here writes, installs, or publishes.
 */
import type { Payload } from 'payload'

import { starterDefinitions } from '../starters/definitions'
import type { StarterInstallStatus } from '../starters/contracts'
import { buildSetupChecklist, type GuidedSiteFacts } from './checklist'
import { buildModuleSuggestions } from './suggestions'
import { buildHandoffKit, type HandoffKit } from './handoff'
import type { ChecklistItem } from './checklist'
import type { ModuleSuggestion } from './suggestions'

type SiteRecord = {
  id: string
  name: string
  visibility: 'public' | 'coming-soon' | 'private'
}

type ExamplesSummary = {
  removableCount: number
  protectedCount: number
} | null

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function gatherGuidedSiteFacts(
  payload: Payload,
  args: {
    site: SiteRecord
    publicOrigin: string
    starterStatus: StarterInstallStatus | null
    examples: ExamplesSummary
  },
): Promise<GuidedSiteFacts> {
  const { site } = args
  const siteId = site.id
  const layoutsResult = await (payload as any)
    .find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => ({ docs: [] }))
  const layouts = (layoutsResult.docs ?? []) as any[]

  const formsResult = await (payload as any)
    .find({
      collection: 'form-definitions',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => ({ docs: [] }))
  const forms = (formsResult.docs ?? []) as any[]

  const home = layouts.find((layout) => layout.path === '/' && layout.surface !== 'template')
  const starterId = args.starterStatus?.installed ? (args.starterStatus.starterId ?? null) : null
  const starter = starterId ? starterDefinitions[starterId] : undefined

  return {
    siteId,
    siteName: site.name,
    visibility: site.visibility,
    publicOrigin: args.publicOrigin,
    starterInstalled: Boolean(args.starterStatus?.installed),
    starterId,
    starterDefaultName: starter?.siteSettings.siteName ?? null,
    pagesCount: args.starterStatus?.stats.pagesCount ?? 0,
    articlesCount: args.starterStatus?.stats.articlesCount ?? 0,
    layoutsCount: layouts.length,
    publishedLayoutsCount: layouts.filter((layout) => layout.status === 'published').length,
    hasPublishedHome: Boolean(
      home && (home.status === 'published' || typeof home.publishedRevision === 'number'),
    ),
    homeLayoutId: home ? String(home.id) : null,
    hasContactPath: layouts.some(
      (layout) =>
        typeof layout.path === 'string' &&
        layout.path.startsWith('/contact') &&
        (layout.status === 'published' || typeof layout.publishedRevision === 'number'),
    ),
    hasPublicForm: forms.some((form) => (form.visibility ?? 'public') === 'public'),
    examplesRemovable: args.examples?.removableCount ?? 0,
    examplesProtectedEdited: args.examples?.protectedCount ?? 0,
  }
}

export type SiteGuidance = {
  checklist: ChecklistItem[]
  suggestions: ModuleSuggestion[]
  handoff: HandoffKit | null
}

/**
 * The full per-site guidance bundle for the guided-setup surface.
 * The handoff kit is assembled for owner/administrator roles only;
 * the route additionally withholds it from staff responses.
 */
export function buildSiteGuidance(args: {
  facts: GuidedSiteFacts
  role: 'owner' | 'administrator' | 'staff'
  ownerEmail: string
  generatedAt: string
}): SiteGuidance {
  const { facts } = args
  const starterName = facts.starterId ? (starterDefinitions[facts.starterId]?.name ?? null) : null
  return {
    checklist: buildSetupChecklist(facts, args.role),
    suggestions: buildModuleSuggestions(facts),
    handoff:
      args.role === 'owner' || args.role === 'administrator'
        ? buildHandoffKit({
            siteName: facts.siteName,
            publicUrl: facts.publicOrigin ? `${facts.publicOrigin.replace(/\/$/, '')}/` : '/',
            ownerEmail: args.ownerEmail,
            starterName,
            pagesCount: facts.pagesCount,
            articlesCount: facts.articlesCount,
            generatedAt: args.generatedAt,
          })
        : null,
  }
}
