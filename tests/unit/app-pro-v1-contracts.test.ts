import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  AppSpecSchema,
  CapabilitiesSchema,
  BuildIntentSchema,
  NativeGrantSchema,
  ExecuteSchema,
  AttestationSchema,
  BuildStatusSchema,
  FeatureDTOSchema,
  canonicalAppJSON,
  compareAuthorizedRetry,
  readWire,
  validateBuildIntent,
  validateExecute,
  matchAttestation,
  validateNativeGrant,
} from '@/modules/app-builder/contracts'
const fixture = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/app-pro-v1/' + name + '.json', 'utf8'))
const a = AppSpecSchema.parse(fixture('reader-a'))
const b = AppSpecSchema.parse(fixture('staff-b'))
const hash = (input: unknown) => createHash('sha256').update(canonicalAppJSON(input)).digest('hex')
const expected = {
  siteId: a.siteId,
  appId: a.appId,
  origin: a.origin,
  audience: a.audience,
  actorId: 'member-a',
  permissionRevision: 4,
}
const issuedAt = '2026-12-27T00:00:00.000Z',
  expiresAt = '2026-12-27T00:15:00.000Z'
const now = new Date('2026-12-27T00:01:00.000Z')
const cap = CapabilitiesSchema.parse({
  protocol: a.protocol,
  ...expected,
  specRevision: 1,
  issuedAt,
  expiresAt,
  features: [{ key: 'articles', enabled: true, reason: 'ready' }],
})
const grant = {
  protocol: a.protocol,
  ...expected,
  issuer: a.origin,
  grantId: 'grant-a',
  resourceId: 'article-a',
  feature: 'articles' as const,
  action: 'read' as const,
  issuedAt,
  expiresAt,
  correlationId: 'c1',
}
const intent = {
  protocol: a.protocol,
  ...expected,
  specRevision: 1,
  specDigest: hash(a),
  correlationId: 'c1',
  target: 'android',
  output: 'apk',
  idempotencyKey: 'key-a',
}
describe('APP-PRO v1 contract fixture kit', () => {
  it('round-trips two independent site/audience specimens with deterministic digest', () => {
    for (const spec of [a, b]) {
      const raw = canonicalAppJSON(spec)
      expect(readWire(raw, AppSpecSchema)).toEqual(spec)
      expect(hash(JSON.parse(raw))).toEqual(hash(spec))
    }
    expect(hash(a)).not.toEqual(hash(b))
    expect(canonicalAppJSON({ z: 1, a: 2 })).toBe('{"a":2,"z":1}')
    expect(hash(['a', 'b'])).not.toEqual(hash(['b', 'a']))
  })
  it('rejects unsafe custom executable configuration, bad host and duplicate IDs', () => {
    for (const mutation of [
      { origin: 'http://example.test' },
      { origin: 'https://example.test/path' },
      { origin: 'https://user@example.test' },
      { features: ['articles', 'articles'] },
      { features: ['dashboard'] },
      { navigation: ['video'] },
      { locales: ['en-US', 'en-US'] },
      { rawBuildFlags: ['--unsafe'] },
      { endpoint: 'https://other.test' },
      { androidId: '../escape' },
      { protocol: { major: 2, minor: 0 } },
      { protocol: { major: 1, minor: 1 } },
      { versionCode: 0 },
    ])
      expect(AppSpecSchema.safeParse({ ...a, ...mutation }).success).toBe(false)
    expect(() => readWire(' '.repeat(65536) + '{}', AppSpecSchema)).toThrow('app-wire-too-large')
  })
  it('handles additive response fields while rejecting unknown major and inconsistent status', () => {
    expect(
      CapabilitiesSchema.parse({ ...cap, protocol: { major: 1, minor: 3 }, extra: 'future' }),
    ).not.toHaveProperty('extra')
    expect(CapabilitiesSchema.safeParse({ ...cap, protocol: { major: 2, minor: 0 } }).success).toBe(
      false,
    )
    expect(
      CapabilitiesSchema.safeParse({
        ...cap,
        features: [{ key: 'articles', enabled: true, reason: 'disabled' }],
      }).success,
    ).toBe(false)
  })
  it('binds native grants to current site, app, audience, actor, resource, revision and active capability', () => {
    const target = {
      ...expected,
      resourceId: 'article-a',
      feature: 'articles' as const,
      action: 'read' as const,
    }
    expect(validateNativeGrant(grant, target, cap, now)).not.toBeNull()
    for (const change of [
      { siteId: b.siteId },
      { appId: b.appId },
      { origin: b.origin },
      { actorId: 'other' },
      { resourceId: 'other' },
      { permissionRevision: 3 },
    ])
      expect(validateNativeGrant({ ...grant, ...change }, target, cap, now)).toBeNull()
    expect(validateNativeGrant(grant, target, cap, new Date(expiresAt))).toBeNull()
    expect(validateNativeGrant(grant, target, { ...cap, permissionRevision: 5 }, now)).toBeNull()
    expect(
      validateNativeGrant(
        grant,
        target,
        { ...cap, features: [{ key: 'articles', enabled: false, reason: 'disabled' }] },
        now,
      ),
    ).toBeNull()
    expect(NativeGrantSchema.safeParse({ ...grant, action: 'publish' }).success).toBe(false)
    expect(NativeGrantSchema.safeParse({ ...grant, action: 'write' }).success).toBe(false)
    expect(NativeGrantSchema.safeParse({ ...grant, issuer: b.origin }).success).toBe(false)
  })
  it('validates platform/output and rejects cross-site stale or changed build intents', () => {
    expect(validateBuildIntent(intent, expected, a, hash(a))).not.toBeNull()
    expect(validateBuildIntent({ ...intent, siteId: b.siteId }, expected, a, hash(a))).toBeNull()
    expect(validateBuildIntent({ ...intent, specRevision: 2 }, expected, a, hash(a))).toBeNull()
    expect(
      validateBuildIntent({ ...intent, specDigest: 'f'.repeat(64) }, expected, a, hash(a)),
    ).toBeNull()
    expect(BuildIntentSchema.safeParse({ ...intent, output: 'ipa' }).success).toBe(false)
    const execute = {
      ...expected,
      protocol: a.protocol,
      specRevision: 1,
      specDigest: intent.specDigest,
      correlationId: 'c1',
      intentId: 'intent-a',
      intentDigest: hash(intent),
      idempotencyKey: 'execute-a',
    }
    expect(ExecuteSchema.safeParse(execute).success).toBe(true)
    expect(
      validateExecute(execute, expected, BuildIntentSchema.parse(intent), 'intent-a', hash(intent)),
    ).not.toBeNull()
    expect(
      validateExecute(
        { ...execute, intentId: 'another' },
        expected,
        BuildIntentSchema.parse(intent),
        'intent-a',
        hash(intent),
      ),
    ).toBeNull()
    expect(
      validateExecute(
        { ...execute, specRevision: 2 },
        expected,
        BuildIntentSchema.parse(intent),
        'intent-a',
        hash(intent),
      ),
    ).toBeNull()
    expect(ExecuteSchema.safeParse({ ...execute, command: 'arbitrary' }).success).toBe(false)
  })
  it('classifies exact authorized retry without treating changed or crossed request as success', () => {
    const d = hash(intent),
      receipt = { ...expected, idempotencyKey: 'key-a', requestDigest: d, resultRef: 'job-a' }
    expect(compareAuthorizedRetry(expected, d, 'key-a')).toEqual({ kind: 'new' })
    expect(compareAuthorizedRetry(expected, d, 'key-a', receipt)).toEqual({
      kind: 'same',
      resultRef: 'job-a',
    })
    expect(compareAuthorizedRetry(expected, 'f'.repeat(64), 'key-a', receipt)).toEqual({
      kind: 'conflict',
      status: 409,
    })
    expect(compareAuthorizedRetry({ ...expected, siteId: b.siteId }, d, 'key-a', receipt)).toEqual({
      kind: 'not-found',
      status: 404,
    })
  })
  it('requires a scoped attested artifact before reporting success; DTOs are non-executable', () => {
    const scope = {
      siteId: a.siteId,
      appId: a.appId,
      origin: a.origin,
      audience: a.audience,
      protocol: a.protocol,
    }
    const receipt = {
      ...scope,
      jobId: 'job-a',
      intentDigest: hash(intent),
      specDigest: hash(a),
      target: 'android',
      output: 'apk',
      artifactDigest: '5'.repeat(64),
      artifactBytes: 12345,
      builderVersion: '1.0.0',
      signerFingerprint: '6'.repeat(64),
      completedAt: issuedAt,
    }
    expect(AttestationSchema.safeParse(receipt).success).toBe(true)
    expect(
      matchAttestation(receipt, BuildIntentSchema.parse(intent), 'job-a', hash(intent)),
    ).not.toBeNull()
    expect(
      matchAttestation(
        { ...receipt, output: 'aab' },
        BuildIntentSchema.parse(intent),
        'job-a',
        hash(intent),
      ),
    ).toBeNull()
    expect(AttestationSchema.safeParse({ ...receipt, signerFingerprint: undefined }).success).toBe(
      false,
    )
    const status = {
      ...scope,
      jobId: 'job-a',
      specRevision: 1,
      state: 'succeeded',
      progress: 100,
      correlationId: 'c1',
      updatedAt: issuedAt,
    }
    expect(BuildStatusSchema.safeParse(status).success).toBe(false)
    expect(BuildStatusSchema.safeParse({ ...status, attestation: receipt }).success).toBe(true)
    expect(
      BuildStatusSchema.safeParse({ ...status, attestation: { ...receipt, siteId: b.siteId } })
        .success,
    ).toBe(false)
    expect(
      FeatureDTOSchema.parse({
        protocol: a.protocol,
        siteId: a.siteId,
        resourceId: 'article-a',
        revision: 1,
        appId: a.appId,
        audience: 'reader',
        kind: 'article',
        title: 'Example',
        summary: 'Summary',
        script: 'ignored',
      }),
    ).not.toHaveProperty('script')
  })
})
