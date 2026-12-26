/** Owner-authored link handoff. It is never fetched, preloaded, or embedded.
 * Keep ordinary directional text useful when no external destination is set.
 */
export function publicDirectionsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\u007f\\]/.test(value))
    return null
  try {
    const url = new URL(value)
    // Only a normal HTTPS destination, no credentials or local-address shortcuts.
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.includes('.') ||
      /^(?:\d+\.|localhost\.|.*\.local$)/i.test(url.hostname)
    )
      return null
    return url.href
  } catch {
    return null
  }
}
