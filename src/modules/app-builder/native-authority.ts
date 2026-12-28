import { type Payload } from 'payload'
import { z } from 'zod'
import { resolveSiteSettings } from '../core/site-settings'
import { loadConfig } from '../core/config'
import { parseEnabledModules } from '../module-registry'
import {
  currentMemberSession,
  memberMayAuthenticate,
  readMemberSession,
  type IdentityStore,
} from '../identity/member-identity'
import { findSiteStanding } from '../community/site-standing'
import { requireAdminSession } from '../operations/passkey-auth'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { exactNativeOrigin } from './native-access'
import { readAppSettings, type AppSettingsPool } from './settings'
import type { ActorBinding } from './native-grants'
import type { AppSpec } from './contracts'

export const appNativePool = (payload: Payload) =>
  (payload.db as unknown as { pool: AppSettingsPool }).pool
const uuid = z.string().uuid()
const relationalId = (v: unknown) =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String(v.id) : ''

/** Do not use the general public-site fallback: credentials require unique, currently
 * DNS-verified origin and active site, with no access to nonpublic reader sites. */
export async function resolveNativeApp(
  payload: Payload,
  host: string | null,
  audience: unknown,
  appId: unknown,
): Promise<AppSpec | null> {
  if (
    !parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder') ||
    (audience !== 'reader' && audience !== 'staff') ||
    !uuid.safeParse(appId).success
  )
    return null
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const match = exactNativeOrigin(settings.canonicalOriginsBySite, host)
  if (!match) return null
  const site = await payload
    .findByID({ collection: 'sites', id: match.siteId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (
    !site ||
    site.lifecycle !== 'active' ||
    (audience === 'reader' && site.visibility && site.visibility !== 'public')
  )
    return null
  const view = await readAppSettings(
    appNativePool(payload),
    {
      siteId: match.siteId,
      actorId: 'native-public-discovery',
      canRead: true,
      canWrite: false,
      enabled: true,
      canonicalOrigin: match.origin,
    },
    audience,
  )
  return view.domainStatus === 'verified' &&
    view.spec?.origin === match.origin &&
    view.appId === appId
    ? view.spec
    : null
}

/** Recheck canonical revocable web session plus live site standing on every native
 * operation. Mobile never receives the browser cookie or a machine credential. */
export async function checkNativeActor(
  payload: Payload,
  spec: AppSpec,
  binding: ActorBinding,
  now = new Date(),
): Promise<boolean> {
  if (
    binding.audience !== spec.audience ||
    !uuid.safeParse(binding.actorId).success ||
    !uuid.safeParse(binding.sessionId).success
  )
    return false
  if (binding.audience === 'reader') {
    const store = payload as unknown as IdentityStore
    const session = await store
      .findByID({ collection: 'member-sessions', id: binding.sessionId, overrideAccess: true })
      .catch(() => null)
    if (
      !session ||
      session.revokedAt ||
      !(new Date(String(session.expiresAt)) > now) ||
      relationalId(session.member) !== binding.actorId
    )
      return false
    const member = await store
      .findByID({ collection: 'members', id: binding.actorId, overrideAccess: true })
      .catch(() => null)
    return Boolean(
      member &&
        memberMayAuthenticate(member) &&
        (await findSiteStanding(payload, spec.siteId, binding.actorId)),
    )
  }
  const session = await appNativePool(payload).query<{ id: string }>(
    'SELECT id FROM admin_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>$3',
    [binding.sessionId, binding.actorId, now],
  )
  if (!session.rows[0]) return false
  const user = await payload
    .findByID({ collection: 'users', id: binding.actorId, depth: 0, overrideAccess: true })
    .catch(() => null)
  return Boolean(user && (await checkOperatorSiteAccess(payload, user, spec.siteId)))
}

/** Browser login is resolved by the existing identity engines, never client claims. */
export async function nativeBrowserActor(
  payload: Payload,
  spec: AppSpec,
  headers: Headers,
): Promise<ActorBinding | null> {
  let binding: ActorBinding
  if (spec.audience === 'reader') {
    const session = await currentMemberSession(
      payload as unknown as IdentityStore,
      readMemberSession(headers),
      new Date(),
      { touchSession: false },
    ).catch(() => null)
    if (!session) return null
    binding = { actorId: session.memberId, sessionId: session.sessionId, audience: 'reader' }
  } else {
    const session = await requireAdminSession(payload, loadConfig().payloadSecret, headers).catch(
      () => null,
    )
    if (!session) return null
    binding = { actorId: session.id, sessionId: session.sessionId, audience: 'staff' }
  }
  return (await checkNativeActor(payload, spec, binding)) ? binding : null
}
