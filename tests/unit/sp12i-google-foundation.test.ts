import { describe, expect, it } from 'vitest'
import {
  compareProfileFixture,
  GOOGLE_BUSINESS_PROFILE_CONTRACT,
  GOOGLE_MAP_EMBED_CONTRACT,
  profileGetPlan,
  profileScopeFromSocialAccount,
  verifiedMapDisplay,
  type MapDisplayConfig,
} from '@/modules/location/google-foundation'
import { validateExtensionManifest } from '@/modules/extensions/registry'
import { CAPABILITY_KEYS } from '@/modules/extensions/contracts'

const now = '2026-12-26T22:00:00.000Z'
const config: MapDisplayConfig = {
  siteId: 'site-a',
  connectionId: 'connection-a',
  revision: 'revision-a',
  status: 'active',
  credentialClass: 'restricted-public-display-key',
  publicKey: 'AIza' + 'x'.repeat(35),
  restrictedOrigin: 'https://site-a.example.test',
  restrictedApi: 'maps.embed',
  verification: {
    source: 'fixture',
    siteId: 'site-a',
    connectionId: 'connection-a',
    revision: 'revision-a',
    observedAt: now,
  },
}
const context = {
  siteId: 'site-a',
  origin: 'https://site-a.example.test',
  address: '10 Example Road & Annex',
  now,
}
const scope = {
  siteId: 'site-a',
  connectionId: 'connection-p',
  revision: 'rev-p',
  accountName: 'accounts/123',
  locationName: 'locations/456',
  ownerAuthorized: true,
}
const fixture = {
  ...scope,
  fixtureOnly: true as const,
  response: {
    name: scope.locationName,
    title: 'Example store',
    phoneNumbers: { primaryPhone: '2105550100' },
    websiteUri: 'https://example.test',
    labels: ['PRIVATE_NOTES'],
    serviceArea: { hidden: 'PRIVATE_ADDRESS' },
  },
}
describe('SP-12I approved Google provider foundation (fixture-only)', () => {
  it('declares narrow canonical capabilities, no mutation scope claim', () => {
    for (const contract of [GOOGLE_MAP_EMBED_CONTRACT, GOOGLE_BUSINESS_PROFILE_CONTRACT]) {
      expect(validateExtensionManifest(contract)).toEqual([])
      expect(contract.provides.every((key) => CAPABILITY_KEYS.includes(key))).toBe(true)
      expect(contract.disconnect.preserveCanonicalData).toBe(true)
    }
    expect(GOOGLE_BUSINESS_PROFILE_CONTRACT.authorization.minimumScopes).toEqual([
      'https://www.googleapis.com/auth/business.manage',
    ])
  })
  it('fixture receipt never becomes a live map model unless explicit isolated fixture context', () => {
    expect(verifiedMapDisplay(config, context)).toBeNull()
    const model = verifiedMapDisplay(config, { ...context, allowFixture: true })
    const url = new URL(model!.src)
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/embed/v1/place')
    expect([...url.searchParams.keys()]).toEqual(['key', 'q'])
    expect(url.searchParams.get('q')).toBe(context.address)
    expect(model?.verification).toBe('fixture')
  })
  it('fails closed for foreign tenant/origin, revoked, invalid key or expired/stale revision', () => {
    const allowed = { ...context, allowFixture: true }
    for (const changed of [
      { ...config, siteId: 'site-b' },
      { ...config, restrictedOrigin: 'https://other.example.test' },
      { ...config, status: 'disconnected' as const },
      { ...config, publicKey: 'PRIVATE_OAUTH_TOKEN' },
      { ...config, revision: 'replaced' },
      { ...config, verification: { ...config.verification, observedAt: '2026-12-24T00:00:00Z' } },
    ])
      expect(verifiedMapDisplay(changed, allowed)).toBeNull()
    expect(verifiedMapDisplay(config, { ...allowed, address: '' })).toBeNull()
  })
  it('reuses the existing verified Google Business social account and separate read consent', () => {
    const account = {
      id: 'social-123',
      site: 'site-a',
      network: 'google-business',
      externalAccountId: 'accounts/123/locations/456',
      credentialHealth: 'healthy',
      lastVerifiedAt: now,
      updatedAt: now,
    }
    expect(profileScopeFromSocialAccount(account, 'site-a', true)).toMatchObject({
      connectionId: account.id,
      accountName: 'accounts/123',
      locationName: 'locations/456',
    })
    expect(profileScopeFromSocialAccount(account, 'site-b', true)).toBeNull()
    expect(profileScopeFromSocialAccount(account, 'site-a', false)).toBeNull()
    expect(
      profileScopeFromSocialAccount({ ...account, credentialHealth: 'unverified' }, 'site-a', true),
    ).toBeNull()
    expect(
      profileScopeFromSocialAccount(
        { ...account, externalAccountId: 'accounts/-/locations/456' },
        'site-a',
        true,
      ),
    ).toBeNull()
  })
  it('allows only explicit GET for an authorized account/location; no wildcard, URL or writes', () => {
    const plan = profileGetPlan(scope, 'site-a')
    expect(plan.method).toBe('GET')
    const url = new URL(plan.url)
    expect(url.origin + url.pathname).toBe(
      'https://mybusinessbusinessinformation.googleapis.com/v1/locations/456',
    )
    expect(url.searchParams.get('readMask')).toBe(
      'name,title,phoneNumbers,storefrontAddress,websiteUri,regularHours',
    )
    for (const changed of [
      { ...scope, accountName: 'accounts/-' },
      { ...scope, locationName: 'locations/456/patch' },
      { ...scope, ownerAuthorized: false },
    ])
      expect(() => profileGetPlan(changed, 'site-a')).toThrow()
    expect(() => profileGetPlan(scope, 'site-b')).toThrow()
  })
  it('compares fixture facts without persisting or exposing Google fields or private labels', () => {
    const result = compareProfileFixture(
      scope,
      'site-a',
      {
        name: 'Example store',
        phone: '2105559999',
        address: 'Owner address',
        website: 'https://example.test',
      },
      fixture,
    )
    expect(result.comparisons).toEqual([
      { field: 'name', status: 'matches' },
      { field: 'phone', status: 'review-required' },
      { field: 'address', status: 'unavailable' },
      { field: 'website', status: 'matches' },
    ])
    expect(result.verification).toBe('NOT VERIFIED')
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|2105550100|Example store|https:\/\//)
    expect(() =>
      compareProfileFixture(
        scope,
        'site-a',
        { name: '', phone: '', address: '', website: '' },
        { ...fixture, revision: 'wrong' },
      ),
    ).toThrow(/mismatch/)
  })
})
