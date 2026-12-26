/**
 * A directory listing is a reference, never an installable package or entitlement.
 * No external connection, download, executable payload, or persistent registry.
 */
export const MAX_THEME_REFERENCE_BYTES = 1024 * 1024
export const MAX_THEME_REFERENCE_ROWS = 100
export const MAX_THEME_REFERENCE_QUERY = 100
export const MAX_THEME_REFERENCE_RESULTS = 30

export type ThemeReference = {
  provider: 'wordpress.org'
  provenance: 'unverified-local-directory-json'
  slug: string
  title: string
  versionClaim: string | null
  authorClaim: string | null
  licenseClaim: string | null
  pageUrl: string
  preview: 'local-placeholder'
  compatibility: 'unknown'
  rights: 'not-verified'
  entitlement: 'not-verified'
  acquisition: 'reference-only'
}

export type ThemeReferenceResult = {
  references: ThemeReference[]
  matched: number
  inspected: number
  omitted: number
  liveDiscovery: 'disabled'
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function textClaim(value: unknown, max: number): string | null {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[<>\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
    return null
  return value.trim() || null
}

/** Inspect a bounded, user-supplied query_themes response. The upstream
 * fields (including purported license, download_link and screenshot_url)
 * are untrusted; only plain text claims and a canonical directory link survive. */
export function inspectThemeReferences(source: string, query: string): ThemeReferenceResult {
  if (Buffer.byteLength(source, 'utf8') > MAX_THEME_REFERENCE_BYTES)
    throw new Error('Directory JSON exceeds 1 MiB.')
  if (query.length > MAX_THEME_REFERENCE_QUERY || /[\u0000-\u001f\u007f]/u.test(query))
    throw new Error('Search must be at most 100 plain-text characters.')
  const document = record(JSON.parse(source))
  if (
    !document ||
    !Array.isArray(document.themes) ||
    document.themes.length > MAX_THEME_REFERENCE_ROWS
  )
    throw new Error('Choose a WordPress directory JSON object with at most 100 themes.')
  const found = new Map<string, ThemeReference>()
  let omitted = 0
  for (const value of document.themes) {
    const row = record(value)
    const slug = row?.slug
    const title = textClaim(row?.name, 160)
    if (
      typeof slug !== 'string' ||
      slug.length > 80 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      !title ||
      found.has(slug)
    ) {
      omitted++
      continue
    }
    found.set(slug, {
      provider: 'wordpress.org',
      provenance: 'unverified-local-directory-json',
      slug,
      title,
      versionClaim: textClaim(row?.version, 40),
      authorClaim: textClaim(row?.author, 120) ?? textClaim(record(row?.author)?.display_name, 120),
      licenseClaim: textClaim(row?.license, 120),
      pageUrl: `https://wordpress.org/themes/${slug}/`,
      preview: 'local-placeholder',
      compatibility: 'unknown',
      rights: 'not-verified',
      entitlement: 'not-verified',
      acquisition: 'reference-only',
    })
  }
  const term = query.trim().toLowerCase()
  const matches = [...found.values()].filter((row) =>
    [row.title, row.slug, row.authorClaim].some((field) => field?.toLowerCase().includes(term)),
  )
  return {
    references: matches.slice(0, MAX_THEME_REFERENCE_RESULTS),
    matched: matches.length,
    inspected: document.themes.length,
    omitted,
    liveDiscovery: 'disabled',
  }
}
