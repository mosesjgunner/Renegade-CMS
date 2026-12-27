import type { Payload, TypedUser } from 'payload'
import type { Pool } from 'pg'

import { assertTeamPermission } from '../collaboration/service'
import { resolveOperatorGrantContext } from '../operations/operator-grants'
import { EncryptedCredentialBoundary } from './connection-runtime'
import { PostgresProviderConnectionStore } from './provider-connection-store'

export const isConnectionId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/** Disabled unless an independently provisioned installation key exists.
 * No fallback to PAYLOAD_SECRET, AI keys, or generated ephemeral keys. */
export function extensionCredentialBoundary(env: Record<string, string | undefined> = process.env) {
  const encoded = env.EXTENSION_CREDENTIAL_KEY_BASE64URL
  const key =
    encoded && /^[A-Za-z0-9_-]{43}$/.test(encoded) ? Buffer.from(encoded, 'base64url') : null
  const configured = !!key && key.length === 32 && key.toString('base64url') === encoded
  return {
    configured,
    // Listing/disconnect do not need to decrypt. The empty ring refuses encryption.
    cipher: new EncryptedCredentialBoundary({
      activeKeyId: 'v1',
      keys: configured && encoded ? { v1: encoded } : {},
    }),
  }
}

type User = TypedUser | null | undefined
export class StockConnectionDenied extends Error {}

export async function authorizeProviderSite(
  payload: Payload,
  user: User,
  siteId: string,
  access: 'read' | 'manage',
) {
  const grant = await resolveOperatorGrantContext(payload, user)
  if (
    !user ||
    !isConnectionId(siteId) ||
    !grant.authorized ||
    (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId))
  )
    throw new StockConnectionDenied()
  const installationOwner =
    grant.isGlobalOwner &&
    String(user?.role) === 'owner' &&
    (!grant.user.member || (user as { isGlobalOwner?: boolean })?.isGlobalOwner === true)
  if (access === 'manage' && !installationOwner) {
    // A platform administrator's contributor grant on another site is NOT
    // management authority there. Require active site team-management authority.
    if (!['owner', 'administrator'].includes(String(user?.role)) || !grant.user.member)
      throw new StockConnectionDenied()
    try {
      await assertTeamPermission(
        payload as never,
        grant.user.member,
        { kind: 'site', siteId },
        'team.manage',
      )
    } catch {
      throw new StockConnectionDenied()
    }
  }
  const site = await payload.count({
    collection: 'sites',
    where: { id: { equals: siteId } },
    // Respect the canonical Sites collection's access rules as well as the
    // explicit operator grant and management checks above.
    overrideAccess: false,
    user,
    disableErrors: true,
  })
  if (site.totalDocs !== 1) throw new StockConnectionDenied()
}

export async function stockConnectionAdmin(payload: Payload, user: User, siteId: string) {
  await authorizeProviderSite(payload, user, siteId, 'read')
  const { configured, cipher } = extensionCredentialBoundary()
  let canManage = false
  try {
    await authorizeProviderSite(payload, user, siteId, 'manage')
    canManage = true
  } catch (error) {
    if (!(error instanceof StockConnectionDenied)) throw error
  }
  return {
    encryptionConfigured: configured,
    canManage,
    store: new PostgresProviderConnectionStore(
      (payload.db as typeof payload.db & { pool: Pool }).pool,
      cipher,
      {
        siteId,
        actorId: String(user?.id ?? ''),
        authorize: (id, access) => authorizeProviderSite(payload, user, id, access),
      },
    ),
  }
}
