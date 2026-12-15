import { youtubeConfiguration } from '../creator-studio/youtube-metadata'
import type { Lookup } from '../core/external-boundary'
import type { SocialNetwork } from './contracts'
import { socialFetch } from './dispatch-boundary'

/**
 * CSI-03: credential verification for social account connections.
 *
 * Before CSI-03, the accounts route marked every non-Bluesky
 * connection `healthy` on the caller's say-so — credentials were
 * encrypted and stored, never proven. Health is now an earned state:
 * a connection is `healthy` only after the provider's own identity
 * endpoint has accepted the credential and returned the account it
 * belongs to. Every other outcome is recorded honestly:
 *
 *   verified       the provider confirmed the credential and identity
 *   rejected       the provider refused the credential (401/403)
 *   unverifiable   no verification route exists for this network, or
 *                  the provider could not be reached / answered with
 *                  an error that says nothing about the credential
 *   not-configured the credential fields this network requires are
 *                  absent, so there was nothing to verify
 *
 * All requests go through `socialFetch` (the SSRF/DNS-pinned dispatch
 * boundary the production executor uses), never a raw fetch — several
 * Layer-A adapters still fetch raw, and verification must not copy
 * that posture. Verification routes are identity reads only; nothing
 * here publishes, and no result from this module is a delivery
 * receipt.
 *
 * Which Bluesky implementation production uses: the executor resolves
 * Bluesky through the inline adapter in `provider-runtime.ts`, not
 * the `adapters/bluesky.ts` class (the class's `createSession` was
 * what the accounts route previously borrowed for its Bluesky check).
 * The Bluesky verification below therefore mirrors the runtime
 * adapter's own session call over the same boundary.
 */

export type CredentialVerificationOutcome =
  | 'verified'
  | 'rejected'
  | 'unverifiable'
  | 'not-configured'

export type CredentialVerification = {
  outcome: CredentialVerificationOutcome
  /** The identity route used, for the capability record; null when the network has none. */
  route: string | null
  /** Why verification did not succeed. Never contains credential material. */
  reason?: string
  providerAccountId?: string
  providerHandle?: string
}

export type CredentialVerificationDeps = {
  resolve?: Lookup
  fetcher?: typeof fetch
}

type Credentials = Record<string, string> | null | undefined

const str = (creds: Credentials, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = creds?.[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

const notConfigured = (route: string | null, reason: string): CredentialVerification => ({
  outcome: 'not-configured',
  route,
  reason,
})

const unverifiable = (route: string | null, reason: string): CredentialVerification => ({
  outcome: 'unverifiable',
  route,
  reason,
})

const rejected = (route: string, status: number): CredentialVerification => ({
  outcome: 'rejected',
  route,
  reason: `The provider rejected these credentials (HTTP ${status}). Reconnect this account.`,
})

type Identity = { id?: string; handle?: string }

/**
 * Shared shape for the bearer-token identity reads most providers
 * expose: one GET, the credential in the Authorization header, the
 * account identity in the JSON body.
 */
const bearerIdentity = async <T>(
  deps: CredentialVerificationDeps,
  route: string,
  url: string,
  authorization: string,
  extract: (body: T) => Identity | null,
): Promise<CredentialVerification> => {
  let response: Response
  try {
    response = await socialFetch(
      url,
      {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
        headers: { authorization, accept: 'application/json' },
      },
      deps,
    )
  } catch {
    return unverifiable(route, 'The provider could not be reached to verify these credentials.')
  }
  if (response.status === 401 || response.status === 403) return rejected(route, response.status)
  if (!response.ok)
    return unverifiable(
      route,
      `The provider answered verification with HTTP ${response.status}; the credential was neither confirmed nor refused.`,
    )
  const body = (await response.json().catch(() => null)) as T | null
  const identity = body ? extract(body) : null
  if (!identity?.id && !identity?.handle)
    return unverifiable(route, 'The provider response did not identify an account.')
  return {
    outcome: 'verified',
    route,
    providerAccountId: identity.id,
    providerHandle: identity.handle,
  }
}

const verifyBluesky = async (
  creds: Credentials,
  deps: CredentialVerificationDeps,
): Promise<CredentialVerification> => {
  const route = 'POST /xrpc/com.atproto.server.createSession'
  const identifier = str(creds, 'identifier', 'handle')
  const password = str(creds, 'appPassword', 'password')
  if (!identifier || !password)
    return notConfigured(route, 'Bluesky requires an account identifier and an app password.')
  const service = (str(creds, 'service') ?? 'https://bsky.social').replace(/\/$/, '')
  let response: Response
  try {
    response = await socialFetch(
      `${service}/xrpc/com.atproto.server.createSession`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ identifier, password }),
      },
      deps,
    )
  } catch {
    return unverifiable(
      route,
      'The Bluesky service could not be reached to verify these credentials.',
    )
  }
  if (response.status === 401 || response.status === 403) return rejected(route, response.status)
  if (!response.ok)
    return unverifiable(
      route,
      `Bluesky answered verification with HTTP ${response.status}; the credential was neither confirmed nor refused.`,
    )
  const body = (await response.json().catch(() => null)) as {
    did?: string
    handle?: string
  } | null
  if (!body?.did)
    return unverifiable(route, 'Bluesky returned a session without an account identity.')
  return { outcome: 'verified', route, providerAccountId: body.did, providerHandle: body.handle }
}

const mastodonInstance = (creds: Credentials): string =>
  (str(creds, 'instanceUrl', 'instance', 'serverUrl', 'url') ?? 'https://mastodon.social').replace(
    /\/+$/,
    '',
  )

const verifyMastodon = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /api/v1/accounts/verify_credentials'
  const token = str(creds, 'token', 'accessToken')
  if (!token) return Promise.resolve(notConfigured(route, 'Mastodon requires an access token.'))
  return bearerIdentity(
    deps,
    route,
    `${mastodonInstance(creds)}/api/v1/accounts/verify_credentials`,
    `Bearer ${token}`,
    (body: { id?: string; acct?: string; username?: string }) => ({
      id: body.id,
      handle: body.acct ?? body.username,
    }),
  )
}

const verifyDiscord = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /api/v10/users/@me'
  const token = str(creds, 'botToken', 'token')
  if (!token) return Promise.resolve(notConfigured(route, 'Discord requires a bot token.'))
  return bearerIdentity(
    deps,
    route,
    'https://discord.com/api/v10/users/@me',
    `Bot ${token}`,
    (body: { id?: string; username?: string }) => ({ id: body.id, handle: body.username }),
  )
}

const verifyTelegram = async (
  creds: Credentials,
  deps: CredentialVerificationDeps,
): Promise<CredentialVerification> => {
  const route = 'GET /bot<token>/getMe'
  const token = str(creds, 'botToken', 'token', 'appPassword')
  if (!token) return notConfigured(route, 'Telegram requires a bot token.')
  let response: Response
  try {
    // The token travels in the request path by Telegram's API design;
    // it is never copied into a result, reason or log line.
    response = await socialFetch(
      `https://api.telegram.org/bot${token}/getMe`,
      {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
        headers: { accept: 'application/json' },
      },
      deps,
    )
  } catch {
    return unverifiable(route, 'Telegram could not be reached to verify this bot token.')
  }
  if (response.status === 401 || response.status === 403 || response.status === 404)
    return rejected(route, response.status)
  if (!response.ok)
    return unverifiable(
      route,
      `Telegram answered verification with HTTP ${response.status}; the credential was neither confirmed nor refused.`,
    )
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean
    result?: { id?: number | string; username?: string }
  } | null
  if (!body?.ok || body.result?.id === undefined)
    return unverifiable(route, 'Telegram did not confirm a bot identity for this token.')
  return {
    outcome: 'verified',
    route,
    providerAccountId: String(body.result.id),
    providerHandle: body.result.username,
  }
}

const verifyPinterest = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /v5/user_account'
  const token = str(creds, 'accessToken', 'token')
  if (!token) return Promise.resolve(notConfigured(route, 'Pinterest requires an access token.'))
  return bearerIdentity(
    deps,
    route,
    'https://api.pinterest.com/v5/user_account',
    `Bearer ${token}`,
    (body: { id?: string; username?: string }) => ({ id: body.id, handle: body.username }),
  )
}

const verifyFacebook = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /v20.0/me'
  const token = str(creds, 'pageToken', 'accessToken', 'token')
  if (!token)
    return Promise.resolve(notConfigured(route, 'Facebook requires a page or user access token.'))
  return bearerIdentity(
    deps,
    route,
    'https://graph.facebook.com/v20.0/me?fields=id,name',
    `Bearer ${token}`,
    (body: { id?: string; name?: string }) => ({ id: body.id, handle: body.name }),
  )
}

const verifyInstagram = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const token = str(creds, 'accessToken', 'token')
  const igUserId = str(creds, 'igUserId')
  if (!token)
    return Promise.resolve(notConfigured('GET /v20.0/me', 'Instagram requires an access token.'))
  // The publishing adapter addresses the Instagram account directly;
  // verifying that exact account is the strongest check the Graph API
  // offers for this credential. Without a stored IG user id, fall back
  // to the token's own /me identity.
  const route = igUserId ? 'GET /v20.0/{ig-user-id}' : 'GET /v20.0/me'
  const url = igUserId
    ? `https://graph.facebook.com/v20.0/${encodeURIComponent(igUserId)}?fields=id,username`
    : 'https://graph.facebook.com/v20.0/me?fields=id,username'
  return bearerIdentity(
    deps,
    route,
    url,
    `Bearer ${token}`,
    (body: { id?: string; username?: string }) => ({ id: body.id, handle: body.username }),
  )
}

const verifyThreads = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /v1.0/me'
  const token = str(creds, 'accessToken', 'token')
  if (!token) return Promise.resolve(notConfigured(route, 'Threads requires an access token.'))
  return bearerIdentity(
    deps,
    route,
    'https://graph.threads.net/v1.0/me?fields=id,username',
    `Bearer ${token}`,
    (body: { id?: string; username?: string }) => ({ id: body.id, handle: body.username }),
  )
}

const verifyLinkedIn = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /v2/userinfo'
  const token = str(creds, 'accessToken', 'token')
  if (!token) return Promise.resolve(notConfigured(route, 'LinkedIn requires an access token.'))
  return bearerIdentity(
    deps,
    route,
    'https://api.linkedin.com/v2/userinfo',
    `Bearer ${token}`,
    (body: { sub?: string; name?: string }) => ({ id: body.sub, handle: body.name }),
  )
}

const verifyX = (creds: Credentials, deps: CredentialVerificationDeps) => {
  const route = 'GET /2/users/me'
  const token = str(creds, 'accessToken', 'token')
  if (!token) return Promise.resolve(notConfigured(route, 'X requires an access token.'))
  return bearerIdentity(
    deps,
    route,
    'https://api.twitter.com/2/users/me',
    `Bearer ${token}`,
    (body: { data?: { id?: string; username?: string } }) => ({
      id: body.data?.id,
      handle: body.data?.username,
    }),
  )
}

const verifyTikTok = async (
  creds: Credentials,
  deps: CredentialVerificationDeps,
): Promise<CredentialVerification> => {
  const route = 'GET /v2/user/info/'
  const token = str(creds, 'accessToken', 'token')
  if (!token) return notConfigured(route, 'TikTok requires an access token.')
  let response: Response
  try {
    response = await socialFetch(
      'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',
      {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      },
      deps,
    )
  } catch {
    return unverifiable(route, 'TikTok could not be reached to verify these credentials.')
  }
  if (response.status === 401 || response.status === 403) return rejected(route, response.status)
  if (!response.ok)
    return unverifiable(
      route,
      `TikTok answered verification with HTTP ${response.status}; the credential was neither confirmed nor refused.`,
    )
  const body = (await response.json().catch(() => null)) as {
    data?: { user?: { open_id?: string; username?: string; display_name?: string } }
    error?: { code?: string; message?: string }
  } | null
  // TikTok reports token failures in the body of an HTTP 200 response.
  const errorCode = body?.error?.code
  if (errorCode && errorCode !== 'ok') {
    if (/invalid|expired|unauthor|revoked/i.test(errorCode)) return rejected(route, 401)
    return unverifiable(route, `TikTok could not verify this credential (${errorCode}).`)
  }
  const user = body?.data?.user
  if (!user?.open_id) return unverifiable(route, 'The TikTok response did not identify an account.')
  return {
    outcome: 'verified',
    route,
    providerAccountId: user.open_id,
    providerHandle: user.username ?? user.display_name,
  }
}

const verifyYouTube = async (
  creds: Credentials,
  deps: CredentialVerificationDeps,
): Promise<CredentialVerification> => {
  const route = 'POST /token (refresh) + GET /youtube/v3/channels?mine=true'
  const refreshToken = str(creds, 'refreshToken')
  if (!refreshToken)
    return notConfigured(
      route,
      'YouTube connections verify through the stored OAuth refresh token; none was supplied. Use the YouTube connect flow.',
    )
  const config = youtubeConfiguration()
  if (!config)
    return unverifiable(
      route,
      'This installation has no Google OAuth configuration, so YouTube credentials cannot be verified here.',
    )
  let grant: Response
  try {
    grant = await socialFetch(
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }).toString(),
      },
      deps,
    )
  } catch {
    return unverifiable(route, 'Google could not be reached to verify these credentials.')
  }
  if (!grant.ok) {
    const body = (await grant.json().catch(() => null)) as { error?: string } | null
    if (body?.error === 'invalid_grant') return rejected(route, grant.status)
    return unverifiable(
      route,
      `Google answered the token refresh with HTTP ${grant.status}; the credential was neither confirmed nor refused.`,
    )
  }
  const grantBody = (await grant.json().catch(() => null)) as { access_token?: string } | null
  if (!grantBody?.access_token)
    return unverifiable(route, 'Google returned no access token for these credentials.')
  return bearerIdentity(
    deps,
    route,
    'https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true',
    `Bearer ${grantBody.access_token}`,
    (body: { items?: Array<{ id?: string; snippet?: { title?: string } }> }) => ({
      id: body.items?.[0]?.id,
      handle: body.items?.[0]?.snippet?.title,
    }),
  )
}

/**
 * Verifies stored social credentials against the provider's identity
 * endpoint. Never throws: every failure mode is one of the recorded
 * outcomes above.
 */
export async function verifySocialCredentials(
  network: SocialNetwork,
  credentials: Credentials,
  deps: CredentialVerificationDeps = {},
): Promise<CredentialVerification> {
  switch (network) {
    case 'bluesky':
      return verifyBluesky(credentials, deps)
    case 'mastodon':
      return verifyMastodon(credentials, deps)
    case 'discord':
      return verifyDiscord(credentials, deps)
    case 'telegram':
      return verifyTelegram(credentials, deps)
    case 'pinterest':
      return verifyPinterest(credentials, deps)
    case 'facebook':
      return verifyFacebook(credentials, deps)
    case 'instagram':
      return verifyInstagram(credentials, deps)
    case 'threads':
      return verifyThreads(credentials, deps)
    case 'linkedin':
      return verifyLinkedIn(credentials, deps)
    case 'x':
      return verifyX(credentials, deps)
    case 'tiktok':
      return verifyTikTok(credentials, deps)
    case 'youtube':
      return verifyYouTube(credentials, deps)
    case 'activitypub':
      return unverifiable(
        null,
        'ActivityPub accounts are local actors identified by this installation’s own keys; there is no remote provider credential to verify.',
      )
    case 'manual':
      return notConfigured(null, 'Manual destinations carry no provider credentials to verify.')
    default:
      return unverifiable(null, `No credential verification route is defined for ${network}.`)
  }
}

/** Maps a verification outcome onto the stored credential health. */
export const credentialHealthForVerification = (
  verification: CredentialVerification,
): 'healthy' | 'revoked' | 'unverified' | 'not-configured' => {
  switch (verification.outcome) {
    case 'verified':
      return 'healthy'
    case 'rejected':
      return 'revoked'
    case 'unverifiable':
      return 'unverified'
    case 'not-configured':
      return 'not-configured'
  }
}
