import type { Payload } from 'payload'
import { consumeApiRateLimit } from '../integrations/rate-limit'
import { checkOperatorRecordAccess } from '../operations/operator-grants'
import { resolveSiteSettings } from '../core/site-settings'
import { rc411Origin } from './config'

export const isRecordId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)

export async function readSmallJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body)
    throw new Error('Expected JSON.')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) {
        await reader.cancel()
        throw new Error('Request too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected object.')
  return data
}

export function walletRateLimit(scope: string, write: boolean): boolean {
  return consumeApiRateLimit('rc411:' + scope, write).allowed
}

export const recordId = (value: unknown): string =>
  typeof value === 'string' ? value : String((value as { id?: unknown } | null)?.id ?? '')

export async function siteIssuer(payload: Payload, site: string): Promise<string | null> {
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const configured = settings.canonicalOriginsBySite[site]
  if (!configured) {
    const active = await payload.find({
      collection: 'sites',
      where: { lifecycle: { equals: 'active' } },
      limit: 2,
      overrideAccess: true,
    })
    if (active.docs.length !== 1 || active.docs[0]?.id !== site) return null
  }
  const issuer = new URL(configured || settings.canonicalOrigin || rc411Origin())
  return issuer.protocol === 'https:' ||
    (issuer.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname))
    ? issuer.origin
    : null
}

/** Mutating hard-to-recall exports are restricted to admins/owners with site access. */
export async function exportOperator(payload: Payload, request: Request, contentId: string) {
  const { user } = await payload.auth({ headers: request.headers })
  if (
    !user ||
    !['owner', 'administrator'].includes(String(user.role)) ||
    !(await checkOperatorRecordAccess(payload, user, 'content', contentId))
  )
    return null
  const content = await payload.findByID({
    collection: 'content',
    id: contentId,
    depth: 0,
    overrideAccess: true,
  })
  const site = recordId(content.site)
  const issuer = await siteIssuer(payload, site)
  if (!issuer || request.headers.get('origin') !== issuer) return null
  return { site, issuer, actor: String(user.id) }
}
