import { createHash } from 'node:crypto'

/**
 * Sorted-key canonical JSON + sha256, shared by evidence hashing
 * (commerce donation ingestion) and the HARD-06 agent idempotency
 * binding. One implementation: the string a hash was taken over must
 * be reproducible byte-for-byte by every seam that checks it.
 */
export function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const sha256Canonical = (value: unknown): string =>
  createHash('sha256').update(canonicalStringify(value)).digest('hex')
