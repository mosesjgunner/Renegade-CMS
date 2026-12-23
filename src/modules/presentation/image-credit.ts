export type ImportedImageCredit = {
  title: string
  creator: string
  sourceUrl?: string
  license: string
  licenseUrl?: string
  altText?: string
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export function creditLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
      return url.href
  } catch {
    // Legacy records may have missing or non-URL credit data.
  }
  return undefined
}

/** Call only with the asset returned by the canonical public media resolver. */
export function importedImageCredit(
  media: Record<string, unknown>,
  siteId: string,
): ImportedImageCredit | undefined {
  const site = typeof media.site === 'string' ? media.site : (media.site as { id?: string })?.id
  if (site !== siteId || media.kind !== 'image') return undefined
  if (media.source !== 'Openverse' && media.source !== 'Wikimedia Commons') return undefined
  const license = text(media.license)
  if (!license) return undefined
  return {
    title: text(media.title),
    creator: text(media.creatorCredit),
    sourceUrl: creditLink(media.rightsSourceUrl),
    license,
    licenseUrl: creditLink(media.licenseUrl),
    altText: text(media.altText) || undefined,
  }
}
