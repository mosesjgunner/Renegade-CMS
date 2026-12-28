import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  exactNativeOrigin,
  nativeReturnUri,
  validNativeAuthorize,
  verifyNativePkce,
} from '@/modules/app-builder/native-access'
import { AppSpecSchema } from '@/modules/app-builder/contracts'
import reader from '../fixtures/app-pro-v1/reader-a.json'
import staff from '../fixtures/app-pro-v1/staff-b.json'

const readerSpec = AppSpecSchema.parse(reader)
const staffSpec = AppSpecSchema.parse(staff)
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')

describe('APP-01B browser-to-native authorization boundary', () => {
  it('requires a unique explicit HTTPS host, never a default site or forwarded host', () => {
    const origins = { [readerSpec.siteId]: readerSpec.origin, [staffSpec.siteId]: staffSpec.origin }
    expect(exactNativeOrigin(origins, new URL(readerSpec.origin).host)).toEqual({
      siteId: readerSpec.siteId,
      origin: readerSpec.origin,
    })
    for (const host of [
      null,
      'missing.example.com',
      new URL(readerSpec.origin).host + ':443',
      new URL(readerSpec.origin).host + ',evil.test',
      'https://' + new URL(readerSpec.origin).host,
    ]) {
      expect(exactNativeOrigin(origins, host)).toBeNull()
    }
    expect(
      exactNativeOrigin(
        { ...origins, duplicate: readerSpec.origin },
        new URL(readerSpec.origin).host,
      ),
    ).toBeNull()
  })
  it('derives an exact app-specific redirect from the immutable package identity', () => {
    expect(nativeReturnUri(readerSpec, 'android')).toBe(readerSpec.androidId + ':/oauth2redirect')
    expect(nativeReturnUri(staffSpec, 'ios')).toBe(staffSpec.iosId + ':/oauth2redirect')
    const base = {
      platform: 'android',
      returnUri: nativeReturnUri(readerSpec, 'android'),
      state: 's'.repeat(43),
      challenge,
      method: 'S256',
    }
    expect(validNativeAuthorize(readerSpec, base)).toBe(true)
    for (const patch of [
      { returnUri: base.returnUri + '?token=foo' },
      { returnUri: staffSpec.androidId + ':/oauth2redirect' },
      { state: 'weak' },
      { method: 'plain' },
      { challenge: '*'.repeat(43) },
      { platform: 'desktop' },
    ]) {
      expect(validNativeAuthorize(readerSpec, { ...base, ...patch })).toBe(false)
    }
  })
  it('checks strict RFC 7636 verifier and challenge shape and rejects wrong secrets', () => {
    expect(verifyNativePkce(verifier, challenge)).toBe(true)
    expect(verifyNativePkce('x'.repeat(43), challenge)).toBe(false)
    expect(verifyNativePkce(verifier + '!', challenge)).toBe(false)
    expect(verifyNativePkce('x'.repeat(42), challenge)).toBe(false)
    expect(verifyNativePkce('x'.repeat(129), challenge)).toBe(false)
    expect(verifyNativePkce(verifier, challenge + '=')).toBe(false)
  })
})
