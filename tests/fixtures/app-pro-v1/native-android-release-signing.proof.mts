/** Opt-in APP-06 direct APK and Play upload AAB signing proof; synthetic release
 * key distinct from build debug key. The unsigned project contains no key.
 * node --import tsx .../native-android-release-signing.proof.mts <fixture-signer-config.json> <unsigned-apk> <unsigned-aab> <new-proof-dir>
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import sharp from 'sharp'
import {
  AppSpecSchema,
  BuildIntentSchema,
  canonicalAppJSON,
} from '../../../src/modules/app-builder/contracts'
import { signAndroidReleaseFixture } from './android-release-signing-fixture'

const [config, apk, aab, directory] = process.argv.slice(2)
if (![config, apk, aab, directory].every((x) => x && isAbsolute(x)))
  throw Error('Explicit fixture paths required')
const tools = JSON.parse(await readFile(config, 'utf8')),
  sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
if (!/^[a-f0-9]{64}$/.test(tools.reviewedCertificateFingerprint))
  throw Error('Reviewed fixture public certificate required')
const fixture = JSON.parse(await readFile(new URL('reader-a.json', import.meta.url), 'utf8'))
const icon = await sharp({
  create: { width: 512, height: 512, channels: 3, background: '#336699' },
})
  .png()
  .toBuffer()
const splash = await sharp({
  create: { width: 512, height: 768, channels: 3, background: '#778899' },
})
  .png()
  .toBuffer()
const spec = AppSpecSchema.parse({
  ...fixture,
  icon: { ...fixture.icon, sha256: sha(icon) },
  splash: { ...fixture.splash, sha256: sha(splash) },
})
const scope = {
  siteId: spec.siteId,
  appId: spec.appId,
  origin: spec.origin,
  audience: spec.audience,
  actorId: 'owner-fixture',
  permissionRevision: 1,
}
await mkdir(directory, { mode: 0o700 })
for (const [output, file, channel] of [
  ['apk', apk, 'android-direct'],
  ['aab', aab, 'play-upload'],
] as const) {
  const unsignedBytes = await readFile(file)
  const intent = BuildIntentSchema.parse({
    ...scope,
    protocol: spec.protocol,
    specRevision: spec.revision,
    specDigest: sha(canonicalAppJSON(spec)),
    correlationId: 'fixture-sign-' + output,
    target: 'android',
    output,
    idempotencyKey: 'fixture-sign-' + output,
  })
  const profile = {
    siteId: scope.siteId,
    appId: scope.appId,
    audience: scope.audience,
    profileId: 'fixture-' + channel,
    revision: 1,
    channel,
    packageId: spec.androidId!,
    certificateFingerprint: tools.reviewedCertificateFingerprint,
    enabled: true,
  }
  const approval = {
    siteId: scope.siteId,
    appId: scope.appId,
    audience: scope.audience,
    actorId: scope.actorId,
    permissionRevision: scope.permissionRevision,
    profileId: profile.profileId,
    profileRevision: profile.revision,
    channel,
    packageId: profile.packageId,
    certificateFingerprint: profile.certificateFingerprint,
    intentDigest: sha(canonicalAppJSON(intent)),
    unsignedArtifactDigest: sha(unsignedBytes),
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  }
  const current = { profile, approval, scope, authorized: true, leaseCurrent: true }
  const base = {
    spec,
    intent,
    jobId: 'fixture-release-' + output,
    unsignedBytes,
    tools,
    current: async () => current,
  }
  await assert.rejects(
    signAndroidReleaseFixture({ ...base, unsignedBytes: Buffer.from('changed') }),
    /approval/,
  )
  const wrong = 'f'.repeat(64)
  await assert.rejects(
    signAndroidReleaseFixture({
      ...base,
      current: async () => ({
        ...current,
        profile: { ...profile, certificateFingerprint: wrong },
        approval: { ...approval, certificateFingerprint: wrong },
      }),
    }),
    /fingerprint mismatch/,
  )
  // Even with a syntactically valid new review, a binary from a different
  // immutable project must be rejected before any signature is produced.
  const changedSpec = AppSpecSchema.parse({ ...spec, name: spec.name + ' changed' })
  const changedIntent = BuildIntentSchema.parse({
    ...intent,
    specDigest: sha(canonicalAppJSON(changedSpec)),
  })
  await assert.rejects(
    signAndroidReleaseFixture({
      ...base,
      spec: changedSpec,
      intent: changedIntent,
      current: async () => ({
        ...current,
        approval: { ...approval, intentDigest: sha(canonicalAppJSON(changedIntent)) },
      }),
    }),
    /Frozen AppSpec mismatch/,
  )
  let checks = 0
  await assert.rejects(
    signAndroidReleaseFixture({
      ...base,
      current: async () => ({ ...current, authorized: ++checks < 3 }),
    }),
    /approval/,
  )
  assert.ok(checks >= 3, 'revoked after signing, before promotion')
  const signed = await signAndroidReleaseFixture(base)
  await writeFile(join(directory, 'renegade-release-fixture.' + output), signed.bytes, {
    flag: 'wx',
    mode: 0o600,
  })
  await writeFile(
    join(directory, output + '-receipt.json'),
    JSON.stringify({ attestation: signed.attestation, receipt: signed.receipt }, null, 2),
    { flag: 'wx', mode: 0o600 },
  )
  console.log(
    output,
    'separate synthetic signer success',
    signed.attestation.artifactDigest,
    signed.attestation.signerFingerprint,
    'wrong key, changed input/spec, post-sign withdrawal denied',
  )
}
