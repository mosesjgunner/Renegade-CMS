import { createHash } from 'node:crypto'
import { runBuildProcess } from './run-build-process'
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { androidToolchain, renderAndroidProject } from './android-template'
import { renderAndroidReaderProject } from './android-reader-template'
import { renderAndroidStaffProject } from './android-staff-template'
import { AppSpecSchema } from './contracts'
import { androidArtifactVerifierJava } from './android-artifact-verifier'

type Rendered = Awaited<ReturnType<typeof renderAndroidProject>>
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const absolute = (path: string) => {
  if (!isAbsolute(path)) throw Error('Use absolute local toolchain paths.')
  return resolve(path)
}
const within = (root: string, path: string) => path.startsWith(root + sep)
async function regular(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Expected a regular local file: ' + path)
  return path
}

/** Only write fixed generated paths under a newly created root. Never overwrite a
 * customer directory, follow a symlink, or infer a path from the untrusted AppSpec. */
export async function materializeAndroidProject(root: string, project: Rendered) {
  const target = absolute(root)
  const parent = await realpath(resolve(target, '..'))
  if (parent !== resolve(target, '..')) throw Error('Destination parent must be canonical.')
  await mkdir(target, { recursive: false, mode: 0o700 })
  for (const [relative, bytes] of Object.entries(project.files)) {
    const parts = relative.split('/')
    if (
      parts.some(
        (part) => !part || part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/.test(part),
      )
    )
      throw Error('Invalid generated path.')
    const file = resolve(target, relative)
    if (!within(target, file)) throw Error('Generated path escaped root.')
    await mkdir(resolve(file, '..'), { recursive: true })
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
  }
  return target
}

export type OfflineAndroidBuildTools = {
  javaHome: string
  sdkRoot: string
  gradleHome: string
  wrapperJar: string
  /** Official distribution ZIP retained alongside provisioned offline Gradle cache. */
  gradleDistributionZip: string
  /** Independently reviewed pinned Gradle dependency verification XML and lock. */
  dependencyVerificationFile: string
  dependencyVerificationSha256: string
  dependencyLockFile: string
  dependencyLockSha256: string
}
export type OfflineAndroidToolchain = OfflineAndroidBuildTools & {
  /** Local fixture-only Android debug keystore, never production signing material. */
  debugKeystore: string
  debugCertificateSha256: string
}
async function verifiedFile(path: string, expected: string) {
  const value = await readFile(await regular(absolute(path)))
  if (!/^[a-f0-9]{64}$/.test(expected) || sha(value) !== expected)
    throw Error('Pinned toolchain file digest mismatch.')
  return value
}
/**
 * Build only in a caller-provisioned network-isolated executor with approved,
 * prewarmed SDK/Gradle cache. This function never downloads toolchain packages.
 * No artifact may be returned until its signature and embedded snapshot match the test identity.
 */
export async function renderAndroidBuildProject(input: Parameters<typeof renderAndroidProject>[0]) {
  const spec = AppSpecSchema.parse(input.spec)
  return spec.audience === 'reader'
    ? renderAndroidReaderProject(input)
    : renderAndroidStaffProject(input)
}
/** Common pinned source materialization. No signer field is read here. */
async function prepareOfflineAndroidWorkspace(
  root: string,
  input: Parameters<typeof renderAndroidProject>[0],
  toolchain: OfflineAndroidBuildTools,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  // Only render a validated frozen snapshot, never execute a caller-supplied file map.
  const frozenSpec = AppSpecSchema.parse(input.spec)
  if (!frozenSpec.androidId) throw Error('Android identity required.')
  const project = await renderAndroidBuildProject({ ...input, spec: frozenSpec })
  const javaHome = absolute(toolchain.javaHome),
    sdk = absolute(toolchain.sdkRoot),
    gradleHome = absolute(toolchain.gradleHome)
  const java = await regular(join(javaHome, 'bin', 'java'))
  const apksigner = await regular(
    join(sdk, 'build-tools', androidToolchain.buildTools, 'apksigner'),
  )
  await regular(join(sdk, 'platforms', 'android-' + androidToolchain.compileSdk, 'android.jar'))
  const wrapper = await verifiedFile(toolchain.wrapperJar, androidToolchain.gradleWrapperJarSha256)
  // Verify the distribution separately from the wrapper; a valid wrapper alone
  // is not proof that the offline distribution or dependencies are trusted.
  await verifiedFile(toolchain.gradleDistributionZip, androidToolchain.gradleDistributionSha256)
  const verification = await verifiedFile(
    toolchain.dependencyVerificationFile,
    toolchain.dependencyVerificationSha256,
  )
  const lock = await verifiedFile(toolchain.dependencyLockFile, toolchain.dependencyLockSha256)
  const target = await materializeAndroidProject(root, project)
  const home = join(target, '.fixture-home')
  await mkdir(join(home, '.android'), { recursive: true, mode: 0o700 })
  await writeFile(join(target, 'gradle', 'wrapper', 'gradle-wrapper.jar'), wrapper, {
    flag: 'wx',
    mode: 0o600,
  })
  await writeFile(join(target, 'gradle', 'verification-metadata.xml'), verification, {
    flag: 'wx',
    mode: 0o600,
  })
  await writeFile(join(target, 'app', 'gradle.lockfile'), lock, { flag: 'wx', mode: 0o600 })
  const script =
    '#!/bin/sh\nset -eu\nexec "$JAVA_HOME/bin/java" -Duser.home="$HOME" -classpath "gradle/wrapper/gradle-wrapper.jar" org.gradle.wrapper.GradleWrapperMain "$@"\n'
  await writeFile(join(target, 'gradlew'), script, { flag: 'wx', mode: 0o700 })
  // No inherited credentials, proxy, arbitrary JVM or Gradle flags, or user home.
  const env = {
    HOME: home,
    JAVA_HOME: javaHome,
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
    ANDROID_USER_HOME: join(home, '.android'),
    GRADLE_USER_HOME: gradleHome,
    PATH: join(javaHome, 'bin') + ':/usr/bin:/bin',
    LANG: 'C.UTF-8',
    NODE_ENV: 'production' as const,
  }
  const javaVersion = await runBuildProcess(java, ['-version'], target, env, 30_000, signal)
  const versionText = javaVersion.stdout + javaVersion.stderr
  if (!/(?:openjdk|java) version "17(?:[."]|$)/.test(versionText))
    throw Error('Pinned JDK 17 required.')
  return { frozenSpec, project, target, home, java, apksigner, sdk, env, versionText }
}
export async function assembleAndroidFixture(
  root: string,
  input: Parameters<typeof renderAndroidProject>[0],
  toolchain: OfflineAndroidToolchain,
  networkIsolated: boolean,
  output: 'apk' | 'aab' = 'apk',
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (output !== 'apk' && output !== 'aab') throw Error('Unsupported Android fixture output.')
  if (!networkIsolated) throw Error('An isolated offline Android build executor is required.')
  if (!/^[a-f0-9]{64}$/.test(toolchain.debugCertificateSha256))
    throw Error('Fixture signer fingerprint required.')
  const { frozenSpec, project, target, home, java, apksigner, env, versionText } =
    await prepareOfflineAndroidWorkspace(root, input, toolchain, signal)
  const key = await readFile(await regular(absolute(toolchain.debugKeystore)))
  await writeFile(join(home, '.android', 'debug.keystore'), key, { flag: 'wx', mode: 0o600 })
  await runBuildProcess(
    join(target, 'gradlew'),
    [
      '--offline',
      '--no-daemon',
      '--dependency-verification=strict',
      'clean',
      output === 'apk' ? ':app:assembleDebug' : ':app:bundleDebug',
    ],
    target,
    env,
    15 * 60_000,
    signal,
  )
  const artifact = await regular(
    join(
      target,
      'app',
      'build',
      'outputs',
      output === 'apk' ? 'apk' : 'bundle',
      'debug',
      'app-debug.' + output,
    ),
  )
  const size = (await stat(artifact)).size
  if (size < 1 || size > 64 * 1024 * 1024) throw Error('Android fixture artifact exceeds bounds.')
  const bytes = await readFile(artifact)
  if (output === 'apk') {
    const result = await runBuildProcess(
      apksigner,
      ['verify', '--verbose', '--print-certs', artifact],
      target,
      env,
      60_000,
      signal,
    )
    const certs = [
      ...result.stdout.matchAll(/Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})/g),
    ].map((m) => m[1].toLowerCase())
    if (certs.length !== 1 || certs[0] !== toolchain.debugCertificateSha256)
      throw Error('APK signer fingerprint mismatch.')
  }
  // APK signatures are verified by apksigner; AAB signatures are verified by
  // Java's signed-JAR verifier, entry by entry. Both formats must carry the
  // precise generated AppSpec and compiled code. Never trust a file extension.
  const verifier = join(target, 'VerifyAndroidArtifact.java')
  await writeFile(verifier, androidArtifactVerifierJava, { flag: 'wx', mode: 0o600 })
  await runBuildProcess(
    java,
    [
      verifier,
      artifact,
      output,
      toolchain.debugCertificateSha256,
      sha(project.files['app/src/main/assets/app-spec.json']),
      frozenSpec.androidId!,
      String(frozenSpec.versionCode),
      frozenSpec.versionName,
    ],
    target,
    env,
    60_000,
    signal,
  )
  signal?.throwIfAborted()
  return {
    artifact,
    output,
    bytes: size,
    sha256: sha(bytes),
    signerSha256: toolchain.debugCertificateSha256,
    specDigest: project.specDigest,
    sourceDigest: project.digest,
    toolchain: androidToolchain,
    javaVersion: versionText.trim(),
  }
}

/** Build an unsigned release variant from the same canonical source template,
 * using public pinned tool metadata only. No debug or owner key is mounted,
 * read, generated, or returned. Signing is a separately reviewed operation. */
export async function assembleAndroidUnsignedFixture(
  root: string,
  input: Parameters<typeof renderAndroidProject>[0],
  toolchain: OfflineAndroidBuildTools,
  networkIsolated: boolean,
  output: 'apk' | 'aab',
  signal?: AbortSignal,
) {
  if (!networkIsolated || (output !== 'apk' && output !== 'aab'))
    throw Error('Isolated offline release fixture required.')
  const { frozenSpec, project, target, home, java, apksigner, sdk, env, versionText } =
    await prepareOfflineAndroidWorkspace(root, input, toolchain, signal)
  if (
    !frozenSpec.androidId?.startsWith('com.example.') ||
    !new URL(frozenSpec.origin).hostname.endsWith('.example.test')
  )
    throw Error('Only reserved unsigned fixture app identity allowed.')
  await runBuildProcess(
    join(target, 'gradlew'),
    [
      '--offline',
      '--no-daemon',
      '--dependency-verification=strict',
      'clean',
      output === 'apk' ? ':app:assembleRelease' : ':app:bundleRelease',
    ],
    target,
    env,
    15 * 60_000,
    signal,
  )
  // A release project must not silently generate a debug key.
  try {
    await lstat(join(home, '.android', 'debug.keystore'))
    throw Error('Unexpected compiler signing key.')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const artifact = await regular(
    join(
      target,
      'app',
      'build',
      'outputs',
      output === 'apk' ? 'apk' : 'bundle',
      'release',
      output === 'apk' ? 'app-release-unsigned.apk' : 'app-release.aab',
    ),
  )
  const size = (await stat(artifact)).size
  if (size < 1 || size > 64 * 1024 * 1024) throw Error('Unsigned fixture exceeds bounds.')
  const bytes = await readFile(artifact)
  if (bytes.length !== size) throw Error('Unsigned fixture changed.')
  const verifier = join(target, 'VerifyAndroidArtifact.java')
  await writeFile(verifier, androidArtifactVerifierJava, { flag: 'wx', mode: 0o600 })
  await runBuildProcess(
    java,
    [
      verifier,
      artifact,
      output === 'apk' ? 'unsigned-apk' : 'unsigned-aab',
      '0'.repeat(64),
      sha(project.files['app/src/main/assets/app-spec.json']),
      frozenSpec.androidId,
      String(frozenSpec.versionCode),
      frozenSpec.versionName,
    ],
    target,
    env,
    60_000,
    signal,
  )
  if (output === 'apk') {
    let unsigned = false
    try {
      await runBuildProcess(apksigner, ['verify', artifact], target, env, 30_000, signal)
    } catch (error) {
      unsigned = error instanceof Error && /Missing META-INF\/MANIFEST\.MF/.test(error.message)
    }
    if (!unsigned) throw Error('Expected unsigned APK; signing approval must precede signing.')
    const zipalign = await regular(
      join(sdk, 'build-tools', androidToolchain.buildTools, 'zipalign'),
    )
    await runBuildProcess(zipalign, ['-c', '-P', '16', '4', artifact], target, env, 30_000, signal)
    const aapt = await regular(join(sdk, 'build-tools', androidToolchain.buildTools, 'aapt2'))
    const result = await runBuildProcess(
      aapt,
      ['dump', 'badging', artifact],
      target,
      env,
      30_000,
      signal,
    )
    const match = result.stdout.match(
      /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m,
    )
    if (
      !match ||
      match[1] !== frozenSpec.androidId ||
      match[2] !== String(frozenSpec.versionCode) ||
      match[3] !== frozenSpec.versionName
    )
      throw Error('Unsigned APK package/version mismatch.')
  }
  signal?.throwIfAborted()
  return {
    artifact,
    output,
    bytes: size,
    sha256: sha(bytes),
    specDigest: project.specDigest,
    sourceDigest: project.digest,
    toolchain: androidToolchain,
    javaVersion: versionText.trim(),
  }
}
