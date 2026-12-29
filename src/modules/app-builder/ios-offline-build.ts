import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import { appleSourceToolchain, renderAppleSourceKit } from './ios-template'
import { runBuildProcess } from './run-build-process'

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
type AppleInput = Parameters<typeof renderAppleSourceKit>[0]
export type AppleSimulatorTools = { developerDirectory: string }
function absolute(path: string) {
  if (!isAbsolute(path)) throw Error('Absolute local Apple toolchain path required.')
  return resolve(path)
}
async function regular(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Expected regular Apple fixture file.')
  return path
}

/** Pure source-derived flags. Never accept arbitrary build settings, scheme,
 * scripts, package URLs, account credentials or signing switches from a client. */
export function appleSimulatorBuildArguments(root: string) {
  const target = absolute(root)
  return [
    '-project',
    join(target, 'Renegade.xcodeproj'),
    '-scheme',
    'Renegade',
    '-configuration',
    'Debug',
    '-sdk',
    'iphonesimulator26.0',
    '-destination',
    'generic/platform=iOS Simulator',
    '-derivedDataPath',
    join(target, 'DerivedData'),
    '-disableAutomaticPackageResolution',
    'CODE_SIGNING_ALLOWED=NO',
    'CODE_SIGNING_REQUIRED=NO',
    'COMPILER_INDEX_STORE_ENABLE=NO',
    'build',
  ]
}

/** Mac qualification is independent from a source export. No platform may
 * advertise a verified builder simply because a source template exists. */
export async function inspectAppleSimulatorTools(
  tools: AppleSimulatorTools,
  workingDirectory: string,
  signal?: AbortSignal,
) {
  if (process.platform !== 'darwin')
    return { supported: false as const, reason: 'mac-required' as const }
  try {
    const developer = await realpath(absolute(tools.developerDirectory))
    const xcodebuild = await realpath(join(developer, 'usr', 'bin', 'xcodebuild'))
    if (!xcodebuild.startsWith(developer + sep))
      throw Error('Xcode tool must belong to reviewed developer directory.')
    await regular(xcodebuild)
    const env = {
      HOME: absolute(workingDirectory),
      DEVELOPER_DIR: developer,
      PATH: '/usr/bin:/bin:/usr/sbin',
      LANG: 'C.UTF-8',
      NODE_ENV: 'test' as const,
    }
    const version = await runBuildProcess(
      xcodebuild,
      ['-version'],
      workingDirectory,
      env,
      30_000,
      signal,
    )
    const sdk = await runBuildProcess(
      xcodebuild,
      ['-showsdks'],
      workingDirectory,
      env,
      30_000,
      signal,
    )
    if (
      !new RegExp(
        '^Xcode ' + appleSourceToolchain.xcodeCandidate.replaceAll('.', '\\.') + '$',
        'm',
      ).test(version.stdout) ||
      !/-sdk iphonesimulator26\.0(?:\s|$)/m.test(sdk.stdout) ||
      !/-sdk iphoneos26\.0(?:\s|$)/m.test(sdk.stdout)
    )
      return { supported: false as const, reason: 'toolchain-mismatch' as const }
    return { supported: true as const, xcodebuild, developer, version: version.stdout.trim() }
  } catch {
    return { supported: false as const, reason: 'missing-or-unusable-xcode' as const }
  }
}

/** Opt-in actual simulator source builder for a qualified, provisioned Mac.
 * The production runner remains unregistered; no signing, account enrollment,
 * archive/export, installation or network package acquisition occurs here. */
export async function buildAppleSimulatorFixture(
  root: string,
  input: AppleInput,
  tools: AppleSimulatorTools,
  isolated: boolean,
  signal?: AbortSignal,
) {
  if (process.platform !== 'darwin') throw Error('Apple simulator build requires a Mac with Xcode.')
  if (!isolated) throw Error('Qualified isolated Mac fixture executor required.')
  signal?.throwIfAborted()
  const spec = AppSpecSchema.parse(input.spec)
  if (
    !spec.iosId?.startsWith('com.example.') ||
    !new URL(spec.origin).hostname.endsWith('.example.test')
  )
    throw Error('Reserved Apple fixture identity required.')
  const target = absolute(root)
  if ((await realpath(resolve(target, '..'))) !== resolve(target, '..'))
    throw Error('Canonical fixture root required.')
  await mkdir(target, { mode: 0o700 })
  const home = join(target, '.fixture-home')
  await mkdir(home, { mode: 0o700 })
  const qualified = await inspectAppleSimulatorTools(tools, home, signal)
  if (!qualified.supported) throw Error('Apple toolchain unavailable: ' + qualified.reason)
  const source = await renderAppleSourceKit(input)
  for (const [name, bytes] of Object.entries(source.files)) {
    const parts = name.split('/')
    if (
      parts.some(
        (part) => !part || part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/.test(part),
      )
    )
      throw Error('Invalid generated Apple source path.')
    const file = resolve(target, name)
    if (!file.startsWith(target + sep)) throw Error('Apple source path escaped fixture.')
    await mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 })
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
  }
  const env = {
    HOME: home,
    DEVELOPER_DIR: qualified.developer,
    PATH: '/usr/bin:/bin:/usr/sbin',
    LANG: 'C.UTF-8',
    NODE_ENV: 'test' as const,
  }
  await runBuildProcess(
    qualified.xcodebuild,
    appleSimulatorBuildArguments(target),
    target,
    env,
    15 * 60_000,
    signal,
  )
  const product = join(
    target,
    'DerivedData',
    'Build',
    'Products',
    'Debug-iphonesimulator',
    'Renegade.app',
  )
  const info = await regular(join(product, 'Info.plist'))
  const extract = async (key: string) =>
    (
      await runBuildProcess(
        '/usr/bin/plutil',
        ['-extract', key, 'raw', '-o', '-', info],
        target,
        env,
        10_000,
        signal,
      )
    ).stdout.trim()
  if (
    (await extract('CFBundleIdentifier')) !== spec.iosId ||
    (await extract('CFBundleShortVersionString')) !== spec.versionName ||
    (await extract('CFBundleVersion')) !== String(spec.versionCode)
  )
    throw Error('Simulator bundle identity/version mismatch.')
  const embedded = await readFile(await regular(join(product, 'renegade-spec.json')))
  if (embedded.length > 65537 || sha(embedded) !== sha(canonicalAppJSON(spec) + '\n'))
    throw Error('Frozen Apple spec mismatch.')
  const executable = await regular(join(product, 'Renegade'))
  const image = await runBuildProcess(
    '/usr/bin/file',
    ['-b', executable],
    target,
    env,
    10_000,
    signal,
  )
  if (!image.stdout.includes('Mach-O')) throw Error('Simulator executable missing.')
  signal?.throwIfAborted()
  return {
    product,
    sourceDigest: source.digest,
    projectDigest: source.projectDigest,
    specDigest: source.specDigest,
    bundleId: spec.iosId,
    xcodeVersion: qualified.version,
    kind: 'unsigned-ios-simulator' as const,
  }
}
