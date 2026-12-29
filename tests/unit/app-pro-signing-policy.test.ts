import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AppSpecSchema, BuildIntentSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { authorizeSigning, verifySigningPromotion } from '@/modules/app-builder/signing-policy'
import fixture from '../fixtures/app-pro-v1/reader-a.json'

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const spec = AppSpecSchema.parse(fixture)
const scope = {
  siteId: spec.siteId,
  appId: spec.appId,
  origin: spec.origin,
  audience: spec.audience,
  actorId: 'owner-fixture',
  permissionRevision: 1,
}
const intent = BuildIntentSchema.parse({
  protocol: spec.protocol,
  ...scope,
  specRevision: spec.revision,
  specDigest: hash(canonicalAppJSON(spec)),
  correlationId: 'fixture',
  target: 'android',
  output: 'apk',
  idempotencyKey: 'fixture-sign',
})
const profile = {
  siteId: spec.siteId,
  appId: spec.appId,
  audience: spec.audience,
  profileId: 'fixture-profile',
  revision: 1,
  channel: 'android-fixture',
  packageId: spec.androidId!,
  certificateFingerprint: hash('fixture certificate'),
  enabled: true,
}
const unsignedBytes = Buffer.from('synthetic unsigned artifact')
const now = new Date('2026-12-27T00:00:00.000Z')
const approval = {
  ...scope,
  profileId: profile.profileId,
  profileRevision: 1,
  channel: profile.channel,
  packageId: profile.packageId,
  certificateFingerprint: profile.certificateFingerprint,
  intentDigest: hash(canonicalAppJSON(intent)),
  unsignedArtifactDigest: hash(unsignedBytes),
  expiresAt: '2026-12-27T00:10:00.000Z',
}
delete (approval as Partial<typeof approval>).origin
const base = { scope, authorized: true, spec, intent, profile, approval, unsignedBytes, now }
describe('APP-PRO signing policy, fixture only', () => {
  it('binds owner review to exact intent, profile, channel and unsigned bytes', () => {
    expect(authorizeSigning(base)).not.toBeNull()
    expect(authorizeSigning({ ...base, authorized: false })).toBeNull()
    expect(authorizeSigning({ ...base, unsignedBytes: Buffer.from('tampered') })).toBeNull()
    expect(authorizeSigning({ ...base, profile: { ...profile, revision: 2 } })).toBeNull()
    expect(
      authorizeSigning({ ...base, profile: { ...profile, channel: 'play-upload' } }),
    ).toBeNull()
    expect(authorizeSigning({ ...base, approval: { ...approval, siteId: 'other' } })).toBeNull()
    expect(authorizeSigning({ ...base, now: new Date('2026-12-27T00:10:00.000Z') })).toBeNull()
  })
  it('requires independent signer, byte and version verification and current lease', () => {
    const a = authorizeSigning(base)!
    const signedBytes = Buffer.from('synthetic signed artifact')
    const attestation = {
      protocol: spec.protocol,
      siteId: spec.siteId,
      appId: spec.appId,
      origin: spec.origin,
      audience: spec.audience,
      jobId: 'fixture-job',
      intentDigest: a.intentDigest,
      specDigest: intent.specDigest,
      target: 'android',
      output: 'apk',
      artifactDigest: hash(signedBytes),
      artifactBytes: signedBytes.length,
      builderVersion: 'fixture',
      signerFingerprint: a.certificateFingerprint,
      completedAt: '2026-12-27T00:01:00.000Z',
    }
    const verification = {
      valid: true,
      packageId: spec.androidId!,
      versionCode: spec.versionCode,
      versionName: spec.versionName,
      certificateFingerprint: a.certificateFingerprint,
      artifactDigest: hash(signedBytes),
    }
    const candidate = {
      authorized: true,
      leaseCurrent: true,
      scope,
      profile,
      unsignedBytes,
      now: new Date('2026-12-27T00:02:00.000Z'),
      spec,
      intent,
      approval: a,
      jobId: attestation.jobId,
      signedBytes,
      attestation,
      verification,
    }
    expect(verifySigningPromotion(candidate)).toBe(true)
    expect(verifySigningPromotion({ ...candidate, leaseCurrent: false })).toBe(false)
    expect(verifySigningPromotion({ ...candidate, authorized: false })).toBe(false)
    expect(verifySigningPromotion({ ...candidate, profile: { ...profile, enabled: false } })).toBe(
      false,
    )
    expect(verifySigningPromotion({ ...candidate, profile: { ...profile, revision: 2 } })).toBe(
      false,
    )
    expect(verifySigningPromotion({ ...candidate, now: new Date(approval.expiresAt) })).toBe(false)
    expect(
      verifySigningPromotion({ ...candidate, scope: { ...scope, permissionRevision: 2 } }),
    ).toBe(false)
    expect(
      verifySigningPromotion({
        ...candidate,
        unsignedBytes: Buffer.from('different approved input'),
      }),
    ).toBe(false)
    expect(verifySigningPromotion({ ...candidate, signedBytes: Buffer.from('changed') })).toBe(
      false,
    )
    expect(
      verifySigningPromotion({
        ...candidate,
        verification: { ...verification, certificateFingerprint: hash('wrong') },
      }),
    ).toBe(false)
    expect(
      verifySigningPromotion({ ...candidate, verification: { ...verification, versionCode: 2 } }),
    ).toBe(false)
  })
})
