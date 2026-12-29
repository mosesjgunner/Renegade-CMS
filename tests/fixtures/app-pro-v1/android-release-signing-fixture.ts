/** Executable APP-06 fixture signer. It is not registered by the CMS worker.
 * A reviewed synthetic local keystore is used only after exact unsigned bytes
 * are authorized. A real signer must live in a separately isolated key domain. */
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  AppSpecSchema,
  canonicalAppJSON,
  type AppSpec,
  type BuildIntent,
  type VerifiedScope,
} from '../../../src/modules/app-builder/contracts'
import {
  authorizeSigning,
  verifySigningPromotion,
} from '../../../src/modules/app-builder/signing-policy'
import { independentAndroidVerifier } from '../../../src/modules/app-builder/android-independent-verifier'
import { androidArtifactVerifierJava } from '../../../src/modules/app-builder/android-artifact-verifier'
import { androidToolchain } from '../../../src/modules/app-builder/android-template'
import { runBuildProcess } from '../../../src/modules/app-builder/run-build-process'

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
type CurrentSigningReview = {
  profile: unknown
  approval: unknown
  authorized: boolean
  leaseCurrent: boolean
  scope: VerifiedScope
}
type FixtureSignerTools = {
  javaHome: string
  sdkRoot: string
  keystore: string
  passwordFile: string
  alias: string
}
async function regular(path: string, secret = false) {
  if (!isAbsolute(path)) throw Error('Absolute fixture file required')
  const file = resolve(path),
    info = await lstat(file)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (secret && ((info.mode & 0o077) !== 0 || info.size < 1 || info.size > 1024 * 1024))
  )
    throw Error('Invalid private signer file')
  return file
}
export async function signAndroidReleaseFixture(input: {
  spec: AppSpec
  intent: BuildIntent
  jobId: string
  unsignedBytes: Uint8Array
  tools: FixtureSignerTools
  current: () => Promise<CurrentSigningReview>
  signal?: AbortSignal
}) {
  const spec = AppSpecSchema.parse(input.spec),
    { intent, tools, jobId, signal } = input
  if (
    !spec.androidId?.startsWith('com.example.') ||
    !new URL(spec.origin).hostname.endsWith('.example.test') ||
    intent.target !== 'android' ||
    (intent.output !== 'apk' && intent.output !== 'aab') ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(tools.alias) ||
    input.unsignedBytes.length < 1 ||
    input.unsignedBytes.length > 64 * 1024 * 1024
  )
    throw Error('Only bounded reserved release fixture allowed')
  const output = intent.output,
    unsignedBytes = Buffer.from(input.unsignedBytes)
  const review = async () => {
    const now = new Date(),
      current = await input.current()
    const approval = authorizeSigning({
      scope: current.scope,
      authorized: current.authorized && current.leaseCurrent,
      spec,
      intent,
      profile: current.profile,
      approval: current.approval,
      unsignedBytes,
      now,
    })
    if (!approval || approval.channel !== (output === 'apk' ? 'android-direct' : 'play-upload'))
      throw Error('Signing approval no longer current')
    return { current, approval, now }
  }
  signal?.throwIfAborted()
  const first = await review()
  const exactApproval = sha(canonicalAppJSON(first.approval))
  const same = async () => {
    const checked = await review()
    if (sha(canonicalAppJSON(checked.approval)) !== exactApproval)
      throw Error('Signing approval changed')
    return checked
  }
  const directory = await mkdtemp(join(tmpdir(), 'renegade-fixture-release-signer-'))
  try {
    const key = await regular(tools.keystore, true),
      secretFile = await regular(tools.passwordFile, true)
    if (!isAbsolute(tools.javaHome) || !isAbsolute(tools.sdkRoot))
      throw Error('Absolute pinned tools required')
    const keytool = await regular(join(tools.javaHome, 'bin', 'keytool'))
    const java = await regular(join(tools.javaHome, 'bin', 'java'))
    const apksigner = await regular(
      join(tools.sdkRoot, 'build-tools', androidToolchain.buildTools, 'apksigner'),
    )
    const zipalign = await regular(
      join(tools.sdkRoot, 'build-tools', androidToolchain.buildTools, 'zipalign'),
    )
    const jarsigner = await regular(join(tools.javaHome, 'bin', 'jarsigner'))
    const env = {
      HOME: directory,
      JAVA_HOME: resolve(tools.javaHome),
      PATH: join(resolve(tools.javaHome), 'bin') + ':/usr/bin:/bin',
      LANG: 'C.UTF-8',
      NODE_ENV: 'test' as const,
    }
    const unsigned = join(directory, 'reviewed-unsigned.' + output),
      signed = join(directory, 'signed.' + output),
      cert = join(directory, 'certificate.der')
    await writeFile(unsigned, unsignedBytes, { flag: 'wx', mode: 0o600 })
    // Reject a wrong key before touching the approved artifact. Password contents
    // never enter arguments, logs or the compiler process.
    await runBuildProcess(
      keytool,
      [
        '-exportcert',
        '-keystore',
        key,
        '-storetype',
        'PKCS12',
        '-storepass:file',
        secretFile,
        '-alias',
        tools.alias,
        '-file',
        cert,
      ],
      directory,
      env,
      30_000,
      signal,
    )
    const certificate = await readFile(cert)
    if (sha(certificate) !== first.approval.certificateFingerprint)
      throw Error('Fixture key fingerprint mismatch')
    // Reinspect the approved unsigned bytes before the signer performs any
    // signing operation, independently of the compiler's receipt.
    const verifier = join(directory, 'VerifyAndroidArtifact.java')
    await writeFile(verifier, androidArtifactVerifierJava, { flag: 'wx', mode: 0o600 })
    await runBuildProcess(
      java,
      [
        verifier,
        unsigned,
        output === 'apk' ? 'unsigned-apk' : 'unsigned-aab',
        '0'.repeat(64),
        sha(canonicalAppJSON(spec) + '\n'),
        spec.androidId,
        String(spec.versionCode),
        spec.versionName,
      ],
      directory,
      env,
      30_000,
      signal,
    )
    if (output === 'apk') {
      let isUnsigned = false
      try {
        await runBuildProcess(apksigner, ['verify', unsigned], directory, env, 30_000, signal)
      } catch (error) {
        isUnsigned = error instanceof Error && /Missing META-INF\/MANIFEST\.MF/.test(error.message)
      }
      if (!isUnsigned) throw Error('Expected an unsigned APK.')
      const aapt = await regular(
        join(tools.sdkRoot, 'build-tools', androidToolchain.buildTools, 'aapt2'),
      )
      const manifest = await runBuildProcess(
        aapt,
        ['dump', 'badging', unsigned],
        directory,
        env,
        30_000,
        signal,
      )
      const match = manifest.stdout.match(
        /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m,
      )
      if (
        !match ||
        match[1] !== spec.androidId ||
        match[2] !== String(spec.versionCode) ||
        match[3] !== spec.versionName
      )
        throw Error('Unsigned APK package/version mismatch.')
      // Alignment must precede owner review; never silently rewrite unsigned
      // bytes after approval.
      await runBuildProcess(
        zipalign,
        ['-c', '-P', '16', '4', unsigned],
        directory,
        env,
        30_000,
        signal,
      )
      await same()
      signal?.throwIfAborted()
      // apksigner consumes password-file streams sequentially; use distinct
      // private files for the identical synthetic PKCS12 store/key password.
      const keyPassword = join(directory, 'key-password.txt')
      await writeFile(keyPassword, await readFile(secretFile), { flag: 'wx', mode: 0o600 })
      await runBuildProcess(
        apksigner,
        [
          'sign',
          '--ks',
          key,
          '--ks-type',
          'PKCS12',
          '--ks-key-alias',
          tools.alias,
          '--ks-pass',
          'file:' + secretFile,
          '--key-pass',
          'file:' + keyPassword,
          '--v1-signing-enabled',
          'false',
          '--v2-signing-enabled',
          'true',
          '--v3-signing-enabled',
          'true',
          '--out',
          signed,
          unsigned,
        ],
        directory,
        env,
        60_000,
        signal,
      )
    } else {
      await same()
      signal?.throwIfAborted()
      await runBuildProcess(
        jarsigner,
        [
          '-keystore',
          key,
          '-storetype',
          'PKCS12',
          '-storepass:file',
          secretFile,
          '-keypass:file',
          secretFile,
          '-digestalg',
          'SHA-256',
          '-sigalg',
          'SHA256withRSA',
          '-signedjar',
          signed,
          unsigned,
          tools.alias,
        ],
        directory,
        env,
        60_000,
        signal,
      )
      await runBuildProcess(
        jarsigner,
        ['-verify', '-verbose', '-certs', signed],
        directory,
        env,
        30_000,
        signal,
      )
    }
    const info = await lstat(signed)
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 64 * 1024 * 1024)
      throw Error('Invalid signed fixture')
    const bytes = await readFile(signed)
    if (
      bytes.length !== info.size ||
      sha(await readFile(unsigned)) !== first.approval.unsignedArtifactDigest
    )
      throw Error('Signing input/output changed')
    const attestation = {
      protocol: spec.protocol,
      siteId: spec.siteId,
      appId: spec.appId,
      origin: spec.origin,
      audience: spec.audience,
      jobId,
      intentDigest: first.approval.intentDigest,
      specDigest: intent.specDigest,
      target: 'android' as const,
      output,
      artifactDigest: sha(bytes),
      artifactBytes: bytes.length,
      builderVersion: 'android-release-fixture',
      signerFingerprint: first.approval.certificateFingerprint,
      completedAt: new Date().toISOString(),
    }
    const valid = await independentAndroidVerifier({
      javaHome: tools.javaHome,
      sdkRoot: tools.sdkRoot,
      signerFingerprint: first.approval.certificateFingerprint,
    })(bytes, attestation, intent, spec)
    const final = await same()
    signal?.throwIfAborted()
    if (
      !verifySigningPromotion({
        scope: final.current.scope,
        profile: final.current.profile,
        authorized: final.current.authorized,
        leaseCurrent: final.current.leaseCurrent,
        now: final.now,
        approval: final.approval,
        spec,
        intent,
        jobId,
        unsignedBytes,
        signedBytes: bytes,
        attestation,
        verification: {
          valid,
          packageId: spec.androidId,
          versionCode: spec.versionCode,
          versionName: spec.versionName,
          certificateFingerprint: first.approval.certificateFingerprint,
          artifactDigest: sha(bytes),
        },
      })
    )
      throw Error('Signed artifact did not meet current approval')
    return {
      bytes,
      attestation,
      receipt: {
        approvalDigest: exactApproval,
        unsignedArtifactDigest: first.approval.unsignedArtifactDigest,
        signedArtifactDigest: attestation.artifactDigest,
        signerFingerprint: attestation.signerFingerprint,
        profileId: first.approval.profileId,
        profileRevision: first.approval.profileRevision,
      },
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
