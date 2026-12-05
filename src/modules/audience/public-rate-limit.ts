import { audienceDigest } from './contracts'

const buckets = new Map<string, { count: number; resetAt: number }>()
/** Process-local, bounded abuse control. It retains only a keyed digest for one short window. */
export function takeAudiencePublicRequest(
  ip: string,
  operation: string,
  now = Date.now(),
  limit = 8,
) {
  const key = audienceDigest(`${process.env.PAYLOAD_SECRET ?? 'local'}:${operation}:${ip}`)
  const current = buckets.get(key)
  if (!current || current.resetAt <= now) {
    if (buckets.size > 10_000) buckets.clear()
    buckets.set(key, { count: 1, resetAt: now + 60_000 })
    return true
  }
  if (current.count >= limit) return false
  current.count += 1
  return true
}

/**
 * RC4-07 (closes the audience half of RC4-01 finding Y-1): the client
 * key for the public limiters above. The first x-forwarded-for entry
 * is client-controlled whenever the request did not pass through the
 * installation's declared trusted proxy, so keying a limiter on it
 * lets one sender rotate fake IPs to dodge throttling — or burn a
 * victim's quota by naming their address.
 *
 * The key follows the installation's own proxy posture (the same
 * contract operations/https-diagnosis enforces, documented in
 * docs/operations/reverse-proxy.md):
 * - PROXY_MODE=trusted: the proxy overwrites x-forwarded-for from
 *   connection facts and TRUSTED_PROXY_HOPS is the exact controlled
 *   hop count, so the client is the entry that many hops from the
 *   end of the chain. Entries further left arrived from beyond the
 *   controlled proxy and are never trusted.
 * - Any other posture (direct mode, the default): no forwarded
 *   header is trustworthy at this layer, so every caller shares the
 *   single 'unknown' bucket per operation. That fails closed — a
 *   stricter shared limit — rather than keying on a spoofable value.
 *   Installations that need per-client limits declare their proxy.
 */
export function audienceClientKey(
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.PROXY_MODE !== 'trusted') return 'unknown'
  const parsedHops = Number.parseInt(env.TRUSTED_PROXY_HOPS ?? '1', 10)
  const hops = Number.isInteger(parsedHops) ? Math.min(3, Math.max(1, parsedHops)) : 1
  const chain = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (chain.length < hops) return 'unknown'
  return chain[chain.length - hops]
}
