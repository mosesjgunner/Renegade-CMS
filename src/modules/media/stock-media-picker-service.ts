import type { Payload, TypedUser } from 'payload'
import type { Pool } from 'pg'

import { assertTeamPermission } from '../collaboration/service'
import type { Lookup } from '../core/external-boundary'
import {
  extensionCredentialBoundary,
  isConnectionId,
} from '../extensions/provider-connection-admin'
import { PostgresProviderConnectionStore } from '../extensions/provider-connection-store'
import { resolveOperatorGrantContext } from '../operations/operator-grants'
import { isRegisteredCollection } from '../public/registered-collections'
import {
  PostgresStockSearchCache,
  StockSearchError,
  type StockSearchInput,
} from './stock-media-search'
import { resolveStockSelection, searchStockPicker } from './stock-media-selection'

type Permission = 'content.read' | 'content.edit'
const denied = () => new StockSearchError('Stock-media access denied.', 403)

/** Trusted, fixture-injected application service for the existing signed picker.
 * No route registration, default external transport, or acquisition path.
 * Editors can use a verified site's connection but cannot manage its key.
 * Callers must supply the actual authenticated user, never client identity data. */
export function createStockMediaPickerService(
  payload: Payload,
  user: TypedUser | null | undefined,
  siteId: string,
  transport: { keySecret: string; fetcher: typeof fetch; resolve: Lookup },
) {
  const actorId = String(user?.id ?? '')
  if (!actorId || !isConnectionId(siteId) || !user) throw denied()
  if (
    !isRegisteredCollection(payload, 'media-assets') ||
    !isRegisteredCollection(payload, 'media-jobs')
  )
    throw new StockSearchError('Media Studio is not enabled on this install.', 503)
  const vault = extensionCredentialBoundary()
  if (!vault.configured || transport.keySecret.length < 32)
    throw new StockSearchError('Stock-media connection storage unavailable.', 503)

  async function authorize(requestedSite: string, permission: Permission) {
    if (requestedSite !== siteId || !user) throw denied()
    const grant = await resolveOperatorGrantContext(payload, user)
    if (!grant.authorized || (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)))
      throw denied()
    // An owner scoped to a site still needs that site's content permission;
    // an operator grant alone is not a privilege escalation.
    if (!grant.isGlobalOwner) {
      if (!grant.user.member) throw denied()
      try {
        await assertTeamPermission(
          payload as never,
          grant.user.member,
          { kind: 'site', siteId },
          permission,
        )
      } catch {
        throw denied()
      }
    }
    const site = await payload.count({
      collection: 'sites',
      where: { id: { equals: siteId } },
      overrideAccess: false,
      user,
      disableErrors: true,
    })
    if (site.totalDocs !== 1) throw denied()
  }

  const pool = (payload.db as typeof payload.db & { pool: Pool }).pool
  const context = { actorId, siteId, secret: transport.keySecret }
  const deps = (permission: Permission) => {
    const store = new PostgresProviderConnectionStore(pool, vault.cipher, {
      siteId,
      actorId,
      authorize: async (requestedSite, access) => {
        if (access !== 'read') throw denied()
        await authorize(requestedSite, permission)
      },
    })
    return {
      cache: new PostgresStockSearchCache(pool),
      authorize: (requestedSite: string) => authorize(requestedSite, permission),
      findConnection: (requestedSite: string, connectionId: string) =>
        store.findConnection(requestedSite, connectionId),
      credentials: store,
      keySecret: transport.keySecret,
      fetcher: transport.fetcher,
      resolve: transport.resolve,
    }
  }

  return {
    search: (input: Omit<StockSearchInput, 'siteId'>) =>
      searchStockPicker({ ...input, siteId }, context, deps('content.read')),
    /** Server-side only. An acquisition route must never return this candidate. */
    resolveForImport: (selection: unknown) =>
      resolveStockSelection(selection, context, deps('content.edit')),
  }
}
