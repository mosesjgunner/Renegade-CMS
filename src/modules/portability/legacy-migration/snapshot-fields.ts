export type Row = Record<string, unknown>
export const fail = (message: string): never => {
  throw new Error(message)
}
export const record = (v: unknown): Row => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('Expected a REST object.')
  return v as Row
}
export function boundedText(v: unknown, max: number, name: string): string {
  if (typeof v !== 'string' || v.length > max) return fail('Invalid ' + name + '.')
  return v
}
export function id(v: unknown): string {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) return fail('Invalid source ID.')
  return String(v)
}
export function optionalId(v: unknown): string | undefined {
  return v === undefined || v === 0 ? undefined : id(v)
}
export function slug(v: unknown): string {
  const s = boundedText(v, 160, 'source slug')
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return fail('Unsupported source slug.')
  return s
}
export const plain = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
export function publicUrl(v: unknown, origin?: string): URL {
  let url: URL
  try {
    url = new URL(boundedText(v, 2048, 'source URL'))
  } catch {
    return fail('Invalid source URL.')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (origin && url.origin !== origin) ||
    !url.hostname.includes('.') ||
    /^(?:\d+\.|localhost\.|.*\.local$)/i.test(url.hostname)
  )
    return fail('Source URL must be same-origin public HTTPS.')
  return url
}
export function cycleCheck(edges: Map<string, string | undefined>) {
  for (const key of edges.keys()) {
    const seen = new Set<string>()
    let cursor: string | undefined = key
    while (cursor) {
      if (seen.has(cursor)) return fail('Cyclic source hierarchy.')
      if (!edges.has(cursor)) return fail('Missing source parent.')
      seen.add(cursor)
      cursor = edges.get(cursor)
    }
  }
}
