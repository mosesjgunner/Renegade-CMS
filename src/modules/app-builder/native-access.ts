import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import { domainProofHost } from './settings'

/** The request authority must come from the deployment's trusted ingress Host,
 * never URL query parameters or untrusted X-Forwarded-Host. No default-site
 * fallback is appropriate for native credentials. */
export function exactNativeOrigin(
  origins: Readonly<Record<string, string>>,
  requestHost: string | null,
): { siteId: string; origin: string } | null {
  if (!requestHost || requestHost !== requestHost.toLowerCase()) return null
  const matches = Object.entries(origins).filter(([, origin]) => {
    const host = domainProofHost(origin)
    return host !== null && host === requestHost
  })
  if (matches.length !== 1) return null
  const [siteId, origin] = matches[0]
  return { siteId, origin }
}

export function nativeReturnUri(spec: AppSpec, platform: 'android' | 'ios'): string {
  const packageId = platform === 'android' ? spec.androidId : spec.iosId
  return packageId ? `${packageId}:/oauth2redirect` : ''
}

const challengeShape = /^[A-Za-z0-9_-]{43}$/
const stateShape = /^[A-Za-z0-9_-]{43,128}$/
const verifierShape = /^[A-Za-z0-9._~-]{43,128}$/
const authorizeSchema = z.strictObject({
  platform: z.enum(['android', 'ios']),
  returnUri: z.string().max(220),
  state: z.string().regex(stateShape),
  challenge: z.string().regex(challengeShape),
  method: z.literal('S256'),
})

/** Validation only; this does not establish actor consent or issue a grant. */
export function validNativeAuthorize(spec: AppSpec, input: unknown): boolean {
  const parsed = authorizeSchema.safeParse(input)
  return (
    parsed.success &&
    Boolean(parsed.data.returnUri) &&
    parsed.data.returnUri === nativeReturnUri(spec, parsed.data.platform)
  )
}

export function verifyNativePkce(verifier: string, challenge: string): boolean {
  if (!verifierShape.test(verifier) || !challengeShape.test(challenge)) return false
  const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url')
  return timingSafeEqual(Buffer.from(computed, 'ascii'), Buffer.from(challenge, 'ascii'))
}
