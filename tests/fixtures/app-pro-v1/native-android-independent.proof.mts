/** Opt-in proof: verify fixture binaries against independent source specs and
 * a separately reviewed public signer fingerprint. No keystore is needed.
 * node --import tsx tests/fixtures/app-pro-v1/native-android-independent.proof.mts <jdk> <sdk> <artifact-directory> <reviewed-fingerprint>
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import sharp from 'sharp'
import {
  AppSpecSchema,
  canonicalAppJSON,
  BuildIntentSchema,
  AttestationSchema,
} from '../../../src/modules/app-builder/contracts'
import { independentAndroidVerifier } from '../../../src/modules/app-builder/android-independent-verifier'

const [javaHome, sdkRoot, directory, signerFingerprint] = process.argv.slice(2)
if (
  ![javaHome, sdkRoot, directory].every((s) => s && isAbsolute(s)) ||
  !/^[a-f0-9]{64}$/.test(signerFingerprint)
)
  throw Error('Absolute paths and reviewed certificate required.')
const verify = independentAndroidVerifier({ javaHome, sdkRoot, signerFingerprint })
const sha = (x: Uint8Array | string) => createHash('sha256').update(x).digest('hex')
for (const [audience, stem] of [
  ['reader', 'reader-a'],
  ['staff', 'staff-b'],
] as const) {
  const fixture = JSON.parse(await readFile(new URL(stem + '.json', import.meta.url), 'utf8'))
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
  for (const output of ['apk', 'aab'] as const) {
    const bytes = await readFile(join(directory, 'renegade-' + audience + '-debug.' + output))
    const identity = {
      protocol: spec.protocol,
      siteId: spec.siteId,
      appId: spec.appId,
      origin: spec.origin,
      audience: spec.audience,
    }
    const intent = BuildIntentSchema.parse({
      ...identity,
      actorId: 'reviewed-fixture-owner',
      specRevision: spec.revision,
      permissionRevision: 1,
      correlationId: 'approved-fixture',
      specDigest: sha(canonicalAppJSON(spec)),
      target: 'android',
      output,
      idempotencyKey: 'fixture-' + audience + '-' + output,
    })
    const attestation = AttestationSchema.parse({
      ...identity,
      jobId: 'fixture-job',
      intentDigest: sha(canonicalAppJSON(intent)),
      specDigest: intent.specDigest,
      target: 'android',
      output,
      artifactDigest: sha(bytes),
      artifactBytes: bytes.length,
      builderVersion: 'fixture-proof',
      signerFingerprint,
      completedAt: new Date().toISOString(),
    })
    assert.equal(await verify(bytes, attestation, intent, spec), true, audience + ' ' + output)
    const changed = AppSpecSchema.parse({ ...spec, name: spec.name + ' changed' })
    const changedDigest = sha(canonicalAppJSON(changed))
    assert.equal(
      await verify(
        bytes,
        { ...attestation, specDigest: changedDigest },
        { ...intent, specDigest: changedDigest },
        changed,
      ),
      false,
      'wrong frozen spec',
    )
    const bad = Buffer.from(bytes)
    bad[Math.floor(bad.length / 2)] ^= 1
    assert.equal(
      await verify(bad, { ...attestation, artifactDigest: sha(bad) }, intent, spec),
      false,
      'tampered bytes',
    )
    const wrong = 'f'.repeat(64)
    assert.equal(
      await independentAndroidVerifier({ javaHome, sdkRoot, signerFingerprint: wrong })(
        bytes,
        { ...attestation, signerFingerprint: wrong },
        intent,
        spec,
      ),
      false,
      'wrong reviewed certificate',
    )
    console.log(
      audience,
      output,
      'actual binary verified, wrong frozen spec/tamper/signer rejected',
    )
  }
}
