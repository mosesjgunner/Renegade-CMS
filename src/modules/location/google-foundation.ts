import type { ProviderContract } from '../extensions/contracts'
const fail = (message: string): never => {
  throw new Error(message)
}
function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return fail('Invalid location record.')
  return input as Record<string, unknown>
}
function boundedText(value: unknown, max: number, field: string): string {
  if (typeof value !== 'string' || value.length > max) return fail('Invalid ' + field + '.')
  return value
}

// These contracts declare only the actual read/display capability. Nothing here
// registers a live transport, fetches a URL, or marks a connection verified.
function contract(
  key: `location.${string}`,
  provides: ProviderContract['provides'],
  modes: string[],
  scopes: string[],
): ProviderContract {
  return {
    key,
    version: '1.0.0',
    family: 'provider',
    contractVersion: 1,
    group: 'Media',
    compatibleCore: '^0.5.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides,
    requires: [],
    permissions: ['connections.manage'],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: key, versions: [] },
    failureMode: 'disabled',
    dataOwner: 'renegade',
    exportOwner: 'renegade',
    retention: 'shared-policy-required',
    uninstall: 'retain',
    budget: {
      baseline: 'none',
      peak: 'one explicit bounded request',
      separateWorker: false,
      externalProvider: true,
      concurrency: 1,
      degradedMode: 'Owner-authored contact and directions remain available.',
    },
    authorization: { modes, minimumScopes: scopes },
    rateLimits: { retryAfterHeader: 'Retry-After', idempotency: 'none' },
    ownership: {
      canonicalData: 'renegade',
      remoteData: 'provider',
      portability:
        'Owner-authored facts only; no provider credential or restricted profile content.',
    },
    disconnect: { revokeRemote: false, preserveCanonicalData: true, callbackOwner: key },
  }
}
export const GOOGLE_MAP_EMBED_CONTRACT = contract(
  'location.google-embed',
  ['location.map.embed'],
  ['restricted-public-display-key'],
  ['maps.embed'],
)
// Google requires business.manage, which is NOT a read-only OAuth scope. Our
// adapter will only allow the GET/readMask operation below, never mutations.
export const GOOGLE_BUSINESS_PROFILE_CONTRACT = contract(
  'location.google-business-profile',
  ['location.profile.read'],
  ['oauth'],
  ['https://www.googleapis.com/auth/business.manage'],
)
export const PROFILE_READ_MASK = 'name,title,phoneNumbers,storefrontAddress,websiteUri,regularHours'

type Verification = {
  source: 'real-provider' | 'fixture'
  siteId: string
  connectionId: string
  revision: string
  observedAt: string
}
export type MapDisplayConfig = {
  siteId: string
  connectionId: string
  revision: string
  status: 'active' | 'disabled' | 'unconfigured' | 'disconnected' | 'degraded'
  credentialClass: 'restricted-public-display-key'
  publicKey: string
  restrictedOrigin: string
  restrictedApi: 'maps.embed'
  verification: Verification
}
export function verifiedMapDisplay(
  config: MapDisplayConfig,
  context: { siteId: string; origin: string; address: string; now: string; allowFixture?: boolean },
): { src: string; address: string; verification: 'real-provider' | 'fixture' } | null {
  const verification = config.verification
  const age = Date.parse(context.now) - Date.parse(verification.observedAt)
  if (
    config.status !== 'active' ||
    config.siteId !== context.siteId ||
    config.restrictedOrigin !== context.origin ||
    config.credentialClass !== 'restricted-public-display-key' ||
    config.restrictedApi !== 'maps.embed' ||
    !/^AIza[A-Za-z0-9_-]{30,50}$/.test(config.publicKey) ||
    verification.siteId !== config.siteId ||
    verification.connectionId !== config.connectionId ||
    verification.revision !== config.revision ||
    !Number.isFinite(age) ||
    age < 0 ||
    age > 24 * 3600_000 ||
    (verification.source !== 'real-provider' &&
      !(context.allowFixture === true && verification.source === 'fixture'))
  )
    return null
  let origin: URL
  try {
    origin = new URL(context.origin)
  } catch {
    return null
  }
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== context.origin ||
    origin.username ||
    origin.password
  )
    return null
  const address = context.address.trim()
  if (!address || address.length > 400 || /[\u0000-\u001f\u007f<>]/.test(address)) return null
  const src = new URL('https://www.google.com/maps/embed/v1/place')
  src.searchParams.set('key', config.publicKey)
  src.searchParams.set('q', address)
  return { src: src.href, address, verification: verification.source }
}

export type ProfileScope = {
  siteId: string
  connectionId: string
  revision: string
  accountName: string
  locationName: string
  ownerAuthorized: boolean
}
/** Reuse the SOI-04 social-accounts row; never create a second OAuth account.
 * The caller must have already checked the canonical site operator grant
 * and explicit read consent; the protected connectionReference is not read.
 */
export function profileScopeFromSocialAccount(
  account: {
    id: string
    site: string
    network: string
    externalAccountId: string
    credentialHealth: string
    lastVerifiedAt?: string | null
    updatedAt: string
  },
  siteId: string,
  readConsent: boolean,
): ProfileScope | null {
  const match = account.externalAccountId.match(
    /^(accounts\/[0-9]{1,32})\/(locations\/[0-9]{1,32})$/,
  )
  if (
    account.site !== siteId ||
    account.network !== 'google-business' ||
    !match ||
    !account.id ||
    account.credentialHealth !== 'healthy' ||
    !account.lastVerifiedAt ||
    !Number.isFinite(Date.parse(account.lastVerifiedAt)) ||
    !Number.isFinite(Date.parse(account.updatedAt)) ||
    readConsent !== true
  )
    return null
  return {
    siteId,
    connectionId: account.id,
    revision: account.updatedAt,
    accountName: match[1],
    locationName: match[2],
    ownerAuthorized: true,
  }
}
export function profileGetPlan(scope: ProfileScope, siteId: string) {
  if (
    scope.siteId !== siteId ||
    scope.ownerAuthorized !== true ||
    !/^accounts\/[0-9]{1,32}$/.test(scope.accountName) ||
    !/^locations\/[0-9]{1,32}$/.test(scope.locationName)
  )
    return fail('Business Profile ownership or location selection is unavailable.')
  const url = new URL(
    'https://mybusinessbusinessinformation.googleapis.com/v1/' + scope.locationName,
  )
  url.searchParams.set('readMask', PROFILE_READ_MASK)
  return {
    method: 'GET' as const,
    url: url.href,
    scope: GOOGLE_BUSINESS_PROFILE_CONTRACT.authorization.minimumScopes[0],
  }
}
type OwnedFacts = { name: string; phone: string; address: string; website: string }
export function compareProfileFixture(
  scope: ProfileScope,
  siteId: string,
  owned: OwnedFacts,
  fixture: {
    siteId: string
    connectionId: string
    revision: string
    accountName: string
    locationName: string
    fixtureOnly: true
    response: unknown
  },
) {
  profileGetPlan(scope, siteId)
  if (
    fixture.fixtureOnly !== true ||
    fixture.siteId !== siteId ||
    fixture.connectionId !== scope.connectionId ||
    fixture.revision !== scope.revision ||
    fixture.accountName !== scope.accountName ||
    fixture.locationName !== scope.locationName
  )
    return fail('Business Profile receipt mismatch.')
  const response = record(fixture.response)
  if (response.name !== scope.locationName) return fail('Unexpected Business Profile location.')
  if (Buffer.byteLength(JSON.stringify(response), 'utf8') > 32_768)
    return fail('Business Profile response too large.')
  const phone = response.phoneNumbers === undefined ? {} : record(response.phoneNumbers)
  const address = response.storefrontAddress === undefined ? {} : record(response.storefrontAddress)
  const addresses = address.addressLines ?? []
  if (!Array.isArray(addresses) || addresses.length > 5)
    return fail('Invalid Business Profile address.')
  const providerAddress = [
    ...addresses,
    address.locality,
    address.administrativeArea,
    address.postalCode,
    address.regionCode,
  ]
    .filter((v) => v !== undefined)
    .map((v) => boundedText(v, 160, 'profile address component'))
    .join(', ')
  const safe = {
    name: boundedText(response.title ?? '', 160, 'profile name'),
    phone: boundedText(phone.primaryPhone ?? '', 60, 'profile phone'),
    address: providerAddress,
    website: boundedText(response.websiteUri ?? '', 2048, 'profile website'),
  }
  // Only a comparison status, not a copy/persist of Google content. Missing
  // provider data stays unknown, never a request to erase owner-entered facts.
  return {
    source: 'fixture-only' as const,
    verification: 'NOT VERIFIED' as const,
    comparisons: (Object.keys(safe) as (keyof OwnedFacts)[]).map((field) => ({
      field,
      status: !safe[field]
        ? 'unavailable'
        : safe[field].trim() === owned[field].trim()
          ? 'matches'
          : 'review-required',
    })),
    hours:
      response.regularHours === undefined ? ('unavailable' as const) : ('review-required' as const),
  }
}
