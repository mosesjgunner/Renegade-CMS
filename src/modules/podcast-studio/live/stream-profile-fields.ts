/** Browser-safe field checks shared with the canonical stream profile parser. */
export type StreamProfileField = 'sourceUrl' | 'bitrateKbps' | 'title'

export function streamProfileFieldErrors(
  sourceUrl: string,
  bitrateKbps: number,
  title: string,
): Partial<Record<StreamProfileField, string>> {
  const errors: Partial<Record<StreamProfileField, string>> = {}
  if (!sourceUrl.trim()) {
    errors.sourceUrl = 'Enter the streaming server URL, including its mount path.'
  } else {
    try {
      const url = new URL(sourceUrl.trim())
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        errors.sourceUrl = 'Use an http(s) streaming server URL.'
      else if (url.username || url.password)
        errors.sourceUrl =
          'The URL must not embed credentials. Use the separate Source password field.'
      else if (!url.pathname || url.pathname === '/')
        errors.sourceUrl = 'Add a mount path, for example https://stream.example/show-live.'
    } catch {
      errors.sourceUrl = 'Enter a valid URL, for example https://stream.example/show-live.'
    }
  }
  if (!Number.isFinite(bitrateKbps) || bitrateKbps < 16 || bitrateKbps > 320)
    errors.bitrateKbps = 'Choose a bitrate between 16 and 320 kbps.'
  if (!title.trim()) errors.title = 'Enter the title listeners see for this stream.'
  return errors
}
