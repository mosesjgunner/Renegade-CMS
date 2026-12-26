import { readBoundedText } from '../../core/external-boundary'

// Legacy UI permits 10 MiB source and 25 MiB local media represented as
// Buffer JSON (up to 4 characters/byte plus JSON overhead). Bound the wire
// body without reducing the existing WXR/media allowance.
export async function readLegacyRequest<T>(request: Request, inspectOnly = false): Promise<T> {
  const limit = (inspectOnly ? 64 : 160) * 1024 * 1024
  if (Number(request.headers.get('content-length') || 0) > limit)
    throw new Error('Migration request exceeds its size limit.')
  const text = await readBoundedText(request, limit)
  if (!text) throw new Error('Migration request is required.')
  const data: unknown = JSON.parse(text)
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Invalid migration request.')
  return data as T
}
