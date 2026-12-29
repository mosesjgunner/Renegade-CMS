import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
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
  await mkdir(target, { recursive: false })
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

export type OfflineAndroidToolchain = {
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
function run(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    let stdout = '',
      stderr = '',
      timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + String(chunk)).slice(-64_000)
    })
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-64_000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (timedOut || code !== 0)
        reject(
          Error('Offline Android build step failed (' + String(code) + '). ' + stderr.slice(-1500)),
        )
      else resolvePromise({ stdout, stderr })
    })
  })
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
export async function assembleAndroidFixture(
  root: string,
  input: Parameters<typeof renderAndroidProject>[0],
  toolchain: OfflineAndroidToolchain,
  networkIsolated: boolean,
  output: 'apk' | 'aab' = 'apk',
) {
  if (output !== 'apk' && output !== 'aab') throw Error('Unsupported Android fixture output.')
  if (!networkIsolated) throw Error('An isolated offline Android build executor is required.')
  // Only render a validated frozen snapshot, never execute a caller-supplied file map.
  const project = await renderAndroidBuildProject(input)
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
  if (!/^[a-f0-9]{64}$/.test(toolchain.debugCertificateSha256))
    throw Error('Fixture signer fingerprint required.')
  const key = await readFile(await regular(absolute(toolchain.debugKeystore)))
  const target = await materializeAndroidProject(root, project)
  const home = join(target, '.fixture-home')
  await mkdir(join(home, '.android'), { recursive: true })
  await writeFile(join(home, '.android', 'debug.keystore'), key, { flag: 'wx', mode: 0o600 })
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
  const javaVersion = await run(java, ['-version'], target, env, 30_000)
  const versionText = javaVersion.stdout + javaVersion.stderr
  if (!/(?:openjdk|java) version "17(?:[."]|$)/.test(versionText))
    throw Error('Pinned JDK 17 required.')
  await run(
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
    const result = await run(
      apksigner,
      ['verify', '--verbose', '--print-certs', artifact],
      target,
      env,
      60_000,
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
  await run(
    java,
    [
      verifier,
      artifact,
      output,
      toolchain.debugCertificateSha256,
      sha(project.files['app/src/main/assets/app-spec.json']),
    ],
    target,
    env,
    60_000,
  )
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
