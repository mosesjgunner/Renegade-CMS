import { createHash } from 'node:crypto'
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { androidArtifactVerifierJava } from './android-artifact-verifier'
import { androidToolchain } from './android-template'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import type { BuildArtifactVerifier } from './build-artifacts'
import { runBuildProcess } from './run-build-process'

/** Independent verification needs only the pinned local verification tools and
 * the reviewed public certificate fingerprint. No Gradle cache, private key,
 * executor receipt, user-chosen command or inherited CMS environment. */
export type AndroidVerificationTools = {
  javaHome: string
  sdkRoot: string
  signerFingerprint: string
}
const MAX_BYTES = 64 * 1024 * 1024
const digest = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
async function tool(root: string, ...parts: string[]) {
  if (!isAbsolute(root)) throw Error('Absolute verification tool path required.')
  const path = join(resolve(root), ...parts)
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Invalid verification tool.')
  return path
}

export function independentAndroidVerifier(tools: AndroidVerificationTools): BuildArtifactVerifier {
  // Freeze the trusted installation configuration independently from the builder.
  const { javaHome, sdkRoot, signerFingerprint } = tools
  if (!/^[a-f0-9]{64}$/.test(signerFingerprint)) throw Error('Reviewed signer required.')
  return async (bytes, attestation, intent, rawSpec) => {
    let directory: string | undefined
    try {
      const spec = AppSpecSchema.parse(rawSpec)
      const frozenDigest = digest(canonicalAppJSON(spec))
      if (
        attestation.target !== 'android' ||
        intent.target !== 'android' ||
        (attestation.output !== 'apk' && attestation.output !== 'aab') ||
        intent.output !== attestation.output ||
        attestation.signerFingerprint !== signerFingerprint ||
        attestation.specDigest !== frozenDigest ||
        intent.specDigest !== frozenDigest ||
        !spec.androidId ||
        bytes.length < 1 ||
        bytes.length > MAX_BYTES ||
        attestation.artifactBytes !== bytes.length ||
        attestation.artifactDigest !== digest(bytes)
      )
        return false
      const java = await tool(javaHome, 'bin', 'java')
      directory = await mkdtemp(join(tmpdir(), 'renegade-android-verify-'))
      const artifact = join(directory, 'artifact.' + attestation.output)
      const verifier = join(directory, 'VerifyAndroidArtifact.java')
      await writeFile(artifact, Buffer.from(bytes), { flag: 'wx', mode: 0o600 })
      await writeFile(verifier, androidArtifactVerifierJava, { flag: 'wx', mode: 0o600 })
      const env = {
        HOME: directory,
        JAVA_HOME: resolve(javaHome),
        PATH: join(resolve(javaHome), 'bin') + ':/usr/bin:/bin',
        LANG: 'C.UTF-8',
        NODE_ENV: 'production' as const,
      }
      const version = await runBuildProcess(java, ['-version'], directory, env, 10_000)
      if (!/(?:openjdk|java) version "17(?:[."]|$)/.test(version.stdout + version.stderr))
        return false
      await runBuildProcess(
        java,
        [
          verifier,
          artifact,
          attestation.output,
          signerFingerprint,
          digest(canonicalAppJSON(spec) + '\n'),
          spec.androidId,
          String(spec.versionCode),
          spec.versionName,
        ],
        directory,
        env,
        30_000,
      )
      if (attestation.output === 'apk') {
        const apksigner = await tool(
          sdkRoot,
          'build-tools',
          androidToolchain.buildTools,
          'apksigner',
        )
        const signed = await runBuildProcess(
          apksigner,
          ['verify', '--verbose', '--print-certs', artifact],
          directory,
          env,
          30_000,
        )
        const certs = [
          ...signed.stdout.matchAll(/Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})/g),
        ].map((match) => match[1].toLowerCase())
        if (certs.length !== 1 || certs[0] !== signerFingerprint) return false
        const aapt = await tool(sdkRoot, 'build-tools', androidToolchain.buildTools, 'aapt2')
        const manifest = await runBuildProcess(
          aapt,
          ['dump', 'badging', artifact],
          directory,
          env,
          15_000,
        )
        const packageMatch = manifest.stdout.match(
          /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m,
        )
        if (
          !packageMatch ||
          packageMatch[1] !== spec.androidId ||
          packageMatch[2] !== String(spec.versionCode) ||
          packageMatch[3] !== spec.versionName
        )
          return false
      }
      // Java also checks the bundle protobuf manifest package and version.
      // Physical-device and store acceptance are separate gates.
      return true
    } catch {
      return false
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
