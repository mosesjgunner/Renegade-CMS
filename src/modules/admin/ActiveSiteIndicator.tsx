/**
 * Shared active-site indicator (UXI-07): every operator surface names
 * the site it acts on, by its friendly name — never by slug or ID.
 * Presentational only (no hooks), so server layouts and client pages
 * render the same component.
 */
/**
 * Visible failure state for active-site resolution (UX2F-001): when
 * the shell cannot establish which site the operator is acting on, it
 * says so in plain language instead of silently rendering nothing.
 * The shell itself still renders — this notice never replaces the
 * page, it warns that site context is missing.
 */
export function ActiveSiteResolutionNotice() {
  return (
    <p
      role="alert"
      className="inline-flex items-center gap-2 rounded-full border border-amber-400 bg-amber-50 px-3 py-1 text-xs text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100"
    >
      <span aria-hidden="true">⚠</span>
      <span>
        <strong>Active site unavailable.</strong> We could not load the site this workspace acts on,
        so site-specific actions may not work correctly. Reload the page; if this keeps happening,
        contact support.
      </span>
    </p>
  )
}

export function ActiveSiteIndicator({
  siteName,
  visibility,
}: {
  siteName: string
  visibility?: 'public' | 'coming-soon' | 'private'
}) {
  return (
    <p className="inline-flex items-center gap-2 rounded-full border border-stone-300 dark:border-stone-700 px-3 py-1 text-xs text-stone-700 dark:text-stone-200">
      <span aria-hidden="true">●</span>
      <span>
        Site: <strong>{siteName}</strong>
      </span>
      {visibility && visibility !== 'public' ? (
        <span className="text-stone-500 dark:text-stone-400">
          (
          {visibility === 'coming-soon'
            ? 'coming soon — visitors see a holding page'
            : 'private — visitors see a holding page'}
          )
        </span>
      ) : null}
    </p>
  )
}
