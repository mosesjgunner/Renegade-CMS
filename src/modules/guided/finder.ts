/**
 * SITE-02 PX-14 — studio finder filter (CX-01/CX-06 fold).
 *
 * BuilderShell's studio tabs list pages, templates, globals, and
 * patterns for a site; at catalog scale a list you cannot search is a
 * list you scroll. This pure filter matches a query against the
 * human fields each row carries (name, path, category, slot) —
 * case-insensitive substring — and returns the filtered lists plus
 * per-list counts so the UI can say "3 of 12 pages" honestly.
 */

export type StudioRow = Readonly<{
  name?: string
  path?: string
  category?: string
  slot?: string
}>

export type StudioLists<
  Page extends StudioRow,
  Template extends StudioRow,
  Global extends StudioRow,
  Pattern extends StudioRow,
> = Readonly<{
  pages: readonly Page[]
  templates: readonly Template[]
  globals: readonly Global[]
  patterns: readonly Pattern[]
}>

export type FilteredStudioLists<
  Page extends StudioRow,
  Template extends StudioRow,
  Global extends StudioRow,
  Pattern extends StudioRow,
> = Readonly<{
  pages: readonly Page[]
  templates: readonly Template[]
  globals: readonly Global[]
  patterns: readonly Pattern[]
  counts: Readonly<{
    pages: Readonly<{ shown: number; total: number }>
    templates: Readonly<{ shown: number; total: number }>
    globals: Readonly<{ shown: number; total: number }>
    patterns: Readonly<{ shown: number; total: number }>
  }>
}>

function rowMatches(row: StudioRow, needle: string): boolean {
  if (!needle) return true
  return [row.name, row.path, row.category, row.slot].some(
    (field) => typeof field === 'string' && field.toLowerCase().includes(needle),
  )
}

export function filterStudioLists<
  Page extends StudioRow,
  Template extends StudioRow,
  Global extends StudioRow,
  Pattern extends StudioRow,
>(
  lists: StudioLists<Page, Template, Global, Pattern>,
  query: string,
): FilteredStudioLists<Page, Template, Global, Pattern> {
  const needle = query.trim().toLowerCase()
  const pages = lists.pages.filter((row) => rowMatches(row, needle))
  const templates = lists.templates.filter((row) => rowMatches(row, needle))
  const globals = lists.globals.filter((row) => rowMatches(row, needle))
  const patterns = lists.patterns.filter((row) => rowMatches(row, needle))
  return {
    pages,
    templates,
    globals,
    patterns,
    counts: {
      pages: { shown: pages.length, total: lists.pages.length },
      templates: { shown: templates.length, total: lists.templates.length },
      globals: { shown: globals.length, total: lists.globals.length },
      patterns: { shown: patterns.length, total: lists.patterns.length },
    },
  }
}
