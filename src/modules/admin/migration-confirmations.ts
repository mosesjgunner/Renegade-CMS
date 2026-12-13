import type { MigrationReport } from '../portability/legacy-migration/types'

/**
 * UX2-11 / UXF-012 — the data fed into the shared ConfirmDestructive
 * dialogs on the legacy migration surface.
 *
 * Every number and name here comes from the migration run's own
 * report (its reconciliation counts, redirect plan, quarantine list
 * and warnings) — nothing is hard-coded, and nothing claims more
 * than the engine does:
 *
 * - A site import transfers ONE site. It is not a whole-installation
 *   backup/restore (UX-13 keeps that distinction visible).
 * - A dry run wrote nothing; the import re-checks the destination.
 * - Redirects are created enabled at import; activation is what
 *   makes the migration public — the imported layouts are published
 *   and the run's redirects go public with it on the destination.
 * - Rollback removes only the records this run created. There is no
 *   automatic undo, and removal can fail if records are in use.
 */

export type MigrationConfirmationCopy = {
  scope: string
  consequence: string
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

/** Redirect-plan rows the engine flagged instead of planning cleanly. */
export function redirectPlanProblems(report: MigrationReport): {
  collisions: number
  loops: number
} {
  return {
    collisions: report.redirectPlan.filter((item) => item.status === 'collision').length,
    loops: report.redirectPlan.filter((item) => item.status === 'loop').length,
  }
}

function collisionNote(report: MigrationReport): string {
  const { collisions, loops } = redirectPlanProblems(report)
  const parts: string[] = []
  if (collisions > 0)
    parts.push(
      `${plural(collisions, 'redirect collision')} reported by the plan — those paths were not overwritten`,
    )
  if (loops > 0) parts.push(`${plural(loops, 'redirect loop')} reported by the plan`)
  return parts.length > 0 ? ` ${parts.join('; ')}.` : ''
}

function unsupportedNote(report: MigrationReport): string {
  const quarantined = report.quarantine.length
  const unsupported = report.sourceSummary.unsupported
  if (quarantined === 0 && unsupported === 0) return ''
  const count = Math.max(quarantined, unsupported)
  return ` ${plural(count, 'unsupported source item')} ${count === 1 ? 'was' : 'were'} quarantined and will not transfer.`
}

function skippedNote(report: MigrationReport): string {
  const { skipped, failed } = report.reconciliation
  const parts: string[] = []
  if (skipped > 0) parts.push(`${plural(skipped, 'existing record')} skipped as already present`)
  if (failed > 0) parts.push(`${plural(failed, 'record')} failed during the run`)
  return parts.length > 0 ? ` ${parts.join('; ')}.` : ''
}

/** Import (dry-run → execute) confirmation, fed the dry run's own plan. */
export function buildImportConfirmation(report: MigrationReport): MigrationConfirmationCopy {
  const created = report.reconciliation.created
  const proposed =
    report.options.newSiteName ??
    report.targetSiteName ??
    (report.proposedSiteSlug ? `the new site “${report.proposedSiteSlug}”` : undefined)
  return {
    scope: proposed ? `A new isolated Renegade site — ${proposed}` : 'A new isolated Renegade site',
    consequence:
      `This is a site transfer, not a whole-installation restore: only this one site moves. ` +
      `The dry run planned ${plural(created.content, 'content item')}, ${plural(created.media, 'media item')}, ` +
      `${plural(created.layouts, 'layout')} (${created.templates} templates, ${created.patterns} patterns, ${created.globals} globals), ` +
      `${plural(created.categories + created.tags, 'taxonomy term')} and ${plural(created.redirects, 'redirect')}. ` +
      `The dry run itself wrote nothing and did not verify media recovery; the import checks the current destination again. ` +
      `Import writes the content and creates the redirects enabled on the destination — keep traffic away while reviewing. ` +
      `Imported layouts still need separate activation before anything is public.` +
      unsupportedNote(report) +
      collisionNote(report) +
      skippedNote(report),
  }
}

/** Activation confirmation: states plainly that redirects go public. */
export function buildActivateConfirmation(
  report: MigrationReport,
  scope: string,
): MigrationConfirmationCopy {
  const created = report.reconciliation.created
  return {
    scope,
    consequence:
      `Activation makes this migration public on ${scope}: the ${plural(created.layouts, 'imported layout')} ` +
      `(${created.templates} templates, ${created.patterns} patterns) are published, and the ${plural(created.redirects, 'redirect')} ` +
      `created by this run go public with it — they were created enabled at import and serve on the destination once it is routed. ` +
      `The run transferred ${plural(created.content, 'content item')} and ${plural(created.media, 'media item')} into this site. ` +
      `This activates one migrated site; it is not a whole-installation restore. ` +
      `Check public routing on the destination before directing traffic.` +
      unsupportedNote(report) +
      collisionNote(report) +
      skippedNote(report),
  }
}

/** Rollback confirmation: only this run's records, no universal undo. */
export function buildRollbackConfirmation(
  report: MigrationReport,
  scope: string,
): MigrationConfirmationCopy {
  const created = report.reconciliation.created
  return {
    scope,
    consequence:
      `Removes this run’s ${plural(created.content, 'content item')}, ${plural(created.media, 'media item')}, ` +
      `${plural(created.layouts, 'layout')}, ${plural(created.redirects, 'redirect')} and related records. ` +
      (report.createdEntityIds.siteId
        ? 'The site created by this run is also removed.'
        : 'The existing destination site itself is not deleted.') +
      ` Records this run did not create are not touched, and quarantined source artifacts were never imported. ` +
      `Removal can fail if the records are still in use. There is no automatic undo.`,
  }
}
