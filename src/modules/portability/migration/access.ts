import type { Payload } from 'payload'
import { canMigrateLegacySite } from '../legacy-migration/access'

/**
 * CSI-05A route authorization: the Migration Center is a staff
 * surface gated by the same operator-grant check as the legacy
 * migration surface (canMigrateLegacySite) — a migration can create
 * content, authors and contacts on a site, so site-scoped grant
 * authority is required for every project on that site.
 */
export const isMigrationStaff = (user: { role?: unknown } | null | undefined): boolean =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function canUseMigrationCenter(
  payload: Payload,
  user: { id?: unknown; role?: unknown; member?: unknown } | null | undefined,
  siteId: string,
): Promise<boolean> {
  if (!isMigrationStaff(user ?? undefined)) return false
  return canMigrateLegacySite(payload, user, siteId)
}
