/**
 * SITE-02 PX-14 — "grow your site" module suggestions.
 *
 * The module-discovery journey (CX-00 Step 12 fold): suggestions are
 * derived from what the site actually has — a live form suggests
 * analytics, published writing suggests the newsletter and the social
 * scheduler (the funnel's hook tool), a store suggests analytics —
 * over the real OPTIONAL_MODULES manifest.
 *
 * Honesty rules:
 * - A suggestion never claims a module is on or off. Enablement state
 *   lives in the Capability Center; every suggestion links there and
 *   says so.
 * - No prices, no checkout, no forced upgrade. The plan note states
 *   plainly that which modules a site may choose depends on its plan
 *   (the $8 Pages taste is a fixed menu; choosing modules is the
 *   Cloud/VPS step) — as information, not as a sales gate.
 * - Suggestions appear only once a starter is installed; before that
 *   the checklist is the guide.
 */
import { OPTIONAL_MODULES, type ModuleId } from '../module-registry'
import type { GuidedSiteFacts } from './checklist'

export type ModuleSuggestion = Readonly<{
  moduleId: ModuleId
  title: string
  summary: string
  reason: string
  href: '/admin/capabilities'
  availabilityNote: string
}>

export const SUGGESTION_AVAILABILITY_NOTE =
  'The Capability Center shows whether this installation has it on. Which modules a site may choose depends on its plan — a fixed-menu plan keeps the menu fixed, and choosing your own modules is part of moving to a server of your own. Nothing here starts a charge or a checkout.'

const MAX_SUGGESTIONS = 4

export function buildModuleSuggestions(facts: GuidedSiteFacts): ModuleSuggestion[] {
  if (!facts.starterInstalled) return []
  const wanted: Array<{ moduleId: ModuleId; reason: string }> = []

  if (facts.hasPublicForm || facts.hasContactPath) {
    wanted.push({
      moduleId: 'analytics',
      reason:
        'Visitors can already reach you through this site — analytics shows where they come from and what they read, counted from your own records.',
    })
  } else {
    wanted.push({
      moduleId: 'forms',
      reason:
        'Your site has no public form yet. Forms give visitors a way to contact you, sign up, or ask for a quote — submissions land in your own admin.',
    })
  }
  if (facts.articlesCount > 0) {
    wanted.push({
      moduleId: 'newsletter',
      reason:
        'You are publishing — a newsletter turns readers into subscribers you can reach directly, without renting an audience from a platform.',
    })
    wanted.push({
      moduleId: 'social',
      reason:
        'Schedule your posts to your social accounts from the same place you publish, instead of pasting links into five apps.',
    })
  }
  if (facts.starterId === 'publication-community') {
    wanted.push({
      moduleId: 'community',
      reason:
        'Your starter is built around discussion — the community module powers member profiles and forum spaces on your own site.',
    })
  }
  if (facts.starterId === 'campaign-commerce') {
    wanted.push({
      moduleId: 'crm',
      reason:
        'Supporters and customers are already arriving — a simple contact record keeps every relationship in one place you own.',
    })
  }

  const manifest = new Map(OPTIONAL_MODULES.map((entry) => [entry.id, entry]))
  const seen = new Set<ModuleId>()
  const suggestions: ModuleSuggestion[] = []
  for (const { moduleId, reason } of wanted) {
    if (seen.has(moduleId)) continue
    seen.add(moduleId)
    const entry = manifest.get(moduleId)
    if (!entry) continue
    suggestions.push({
      moduleId,
      title: entry.title,
      summary: entry.summary,
      reason,
      href: '/admin/capabilities',
      availabilityNote: SUGGESTION_AVAILABILITY_NOTE,
    })
    if (suggestions.length >= MAX_SUGGESTIONS) break
  }
  return suggestions
}
