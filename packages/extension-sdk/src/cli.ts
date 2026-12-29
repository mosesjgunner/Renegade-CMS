import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'

import type { ExtensionManifest } from '../../../src/modules/extensions/contracts'
import {
  DESCRIPTOR_KIND_V1,
  HOST_SDK_VERSION_V1,
  canonicalJsonV1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
} from '../../../src/modules/extensions/contract-v1'
import { validateEnable, validateExtensionManifest } from '../../../src/modules/extensions/registry'
import { extensionTestEnvironment } from '../../../src/modules/extensions/sdk'
import { createExtensionArchive, serializeExtensionArchive, type ExtensionArchive } from './archive'
import { runConformanceCases, runEntryDispatchCases, runFixtureCorpus } from './conformance'
import {
  checkPackageEntry,
  extensionSdkPackageDir,
  loadPackageEntry,
  materializePackageDir,
  type EntryContractIssue,
} from './entry-contract'
import {
  KIT_DEV_ARTIFACT_DIGEST,
  buildInventory,
  collectPackIssues,
  inspectExtensionArchive,
  scaffoldExtensionFiles,
  serializeInventory,
} from './kit'
import { simulateExtension, type SimulationReport } from './simulate'

/**
 * renegade-extension — the EXTENSION-PRO A03 authoring kit CLI.
 *
 *   renegade-extension init <dir> [--key <plugin.key>] [--label <label>]
 *   renegade-extension validate <manifest.json | descriptor.json | dir>
 *   renegade-extension pack <dir>
 *   renegade-extension inspect <archive.repkg> [descriptor.json]
 *   renegade-extension simulate <dir>
 *   renegade-extension conformance [--fixtures <dir>]
 *
 * `validate` checks a manifest against the SDK validators (exit 0 =
 * valid), a descriptor against the frozen v1 contract (coded issues),
 * or a whole plugin directory (both, plus their agreement and — once
 * staged — the descriptor's digest binding to the packed archive).
 * `pack` validates, refuses unsafe entries (path escapes, executables,
 * private signing material), and writes a deterministic `.repkg` plus
 * its build inventory. The descriptor is staging metadata and is
 * never packed into the artifact it describes.
 *
 * A03-fix: directory `validate`, `pack` and `simulate` additionally
 * exercise the host worker bootstrap's entry contract (entry-contract.ts):
 * the package is materialized the way the host prepares a worker
 * directory — archive files, staged descriptor, SDK linked in as the
 * only node_modules entry — and its entry is loaded and checked
 * there. A package whose entry exports no extension definition, binds
 * no tool for a declared command, or imports a module the host does
 * not materialize fails HERE, with the host's diagnostics, instead of
 * failing enable on a real host (B06 findings F-01/F-02).
 */
function manifestIssues(manifest: ExtensionManifest): string[] {
  const environment = extensionTestEnvironment()
  return [
    ...validateExtensionManifest(manifest),
    // Standalone validation cannot know the installed set, so missing
    // dependencies are not failures here (same rule the lifecycle
    // service applies at discovery time).
    ...validateEnable(manifest, [], environment.coreVersion, environment.schemaVersion).filter(
      (issue) => !issue.startsWith('missing dependency:'),
    ),
  ].filter((issue, index, all) => all.indexOf(issue) === index)
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))

function readManifest(path: string): ExtensionManifest {
  return readJson(path) as ExtensionManifest
}

const isDescriptor = (value: unknown): value is ExtensionDescriptorV1 =>
  value !== null &&
  typeof value === 'object' &&
  (value as { kind?: unknown }).kind === DESCRIPTOR_KIND_V1

function descriptorIssues(descriptor: unknown): string[] {
  const result = validateExtensionDescriptorV1(descriptor, {
    hostSdkVersion: HOST_SDK_VERSION_V1,
  })
  return result.issues.map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`)
}

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */

function initCommand(dir: string | undefined, flags: Map<string, string>): number {
  if (!dir) {
    console.error('usage: renegade-extension init <dir> [--key <plugin.key>] [--label <label>]')
    return 2
  }
  const key = flags.get('key') ?? 'example.word-counter'
  let files
  try {
    files = scaffoldExtensionFiles({ key, label: flags.get('label') })
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    return 1
  }
  if (existsSync(join(dir, 'manifest.json'))) {
    console.error(`refusing to init over an existing extension: ${join(dir, 'manifest.json')}`)
    return 1
  }
  for (const file of files) {
    const target = join(dir, file.path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, file.contents)
  }
  console.log(`scaffolded ${key} in ${dir}:`)
  for (const file of files) console.log(`- ${file.path}`)
  console.log('next: npm install, then npm run validate / build / test / simulate')
  return 0
}

/* ------------------------------------------------------------------ */
/* validate                                                            */
/* ------------------------------------------------------------------ */

function validateFileCommand(path: string): number {
  let parsed: unknown
  try {
    parsed = readJson(path)
  } catch (error) {
    console.error(`cannot read ${path}: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  if (isDescriptor(parsed)) {
    const issues = descriptorIssues(parsed)
    if (issues.length) {
      console.error(`invalid extension descriptor (${path}):`)
      for (const issue of issues) console.error(`- ${issue}`)
      return 1
    }
    console.log(`valid descriptor: ${parsed.plugin} ${parsed.versions.release}`)
    return 0
  }
  const issues = manifestIssues(parsed as ExtensionManifest)
  if (issues.length) {
    console.error(`invalid extension manifest (${path}):`)
    for (const issue of issues) console.error(`- ${issue}`)
    return 1
  }
  const manifest = parsed as ExtensionManifest
  console.log(`valid: ${manifest.key} ${manifest.version}`)
  return 0
}

/**
 * Stages a host-shaped materialization of a plugin directory in a
 * temp dir (the same file set `pack` would archive) and runs the
 * entry contract check against it. Returns the check's issues; the
 * temp dir is always removed.
 */
async function entryContractIssues(
  dir: string,
  descriptor: ExtensionDescriptorV1,
): Promise<EntryContractIssue[]> {
  const collectIssues: string[] = []
  const files = collectFiles(resolve(dir), resolve(dir), collectIssues)
  if (collectIssues.length)
    return collectIssues.map((message) => ({ code: 'entry.unstageable', message }))
  const staged = mkdtempSync(join(tmpdir(), 'renegade-extension-entry-'))
  try {
    materializePackageDir({
      targetDir: staged,
      files,
      descriptor,
      sdkPackageDir: extensionSdkPackageDir(),
    })
    const report = await checkPackageEntry(staged, descriptor)
    return [...report.issues]
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
}

async function validateDirCommand(dir: string): Promise<number> {
  const issues: string[] = []
  let manifest: ExtensionManifest
  let descriptor: ExtensionDescriptorV1
  try {
    manifest = readManifest(join(dir, 'manifest.json'))
  } catch (error) {
    console.error(`cannot read manifest: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  try {
    const parsed = readJson(join(dir, 'descriptor.json'))
    if (!isDescriptor(parsed)) throw new Error('descriptor.json is not a v1 descriptor')
    descriptor = parsed
  } catch (error) {
    console.error(`cannot read descriptor: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  issues.push(...manifestIssues(manifest).map((issue) => `manifest: ${issue}`))
  issues.push(...descriptorIssues(descriptor).map((issue) => `descriptor: ${issue}`))
  if (canonicalJsonV1(descriptor.manifest) !== canonicalJsonV1(manifest))
    issues.push('descriptor: embedded manifest does not match manifest.json')

  // Staging binding: once the operator has replaced the development
  // placeholder with the packed archive's digest, it must match the
  // archive actually present in the directory.
  const archivePath = join(dir, `${manifest.key}-${manifest.version}.repkg`)
  if (descriptor.publisher.digest !== KIT_DEV_ARTIFACT_DIGEST && existsSync(archivePath)) {
    try {
      const archive = readJson(archivePath) as ExtensionArchive
      if (archive.integrity.archive !== descriptor.publisher.digest)
        issues.push(
          `descriptor: publisher.digest ${descriptor.publisher.digest} does not match the archive digest ${archive.integrity.archive}`,
        )
    } catch {
      issues.push('descriptor: staged archive could not be parsed for the digest binding check')
    }
  }

  // Entry contract (A03-fix): checked once the descriptor itself is
  // clean, against a host-shaped materialization of the directory —
  // the entry must load with only the SDK available, export an
  // extension definition, and bind every declared command to a tool.
  if (!issues.some((issue) => issue.startsWith('descriptor:'))) {
    const entryIssues = await entryContractIssues(dir, descriptor)
    issues.push(...entryIssues.map((issue) => `entry: [${issue.code}] ${issue.message}`))
  }

  if (issues.length) {
    console.error(`invalid extension directory (${dir}):`)
    for (const issue of issues) console.error(`- ${issue}`)
    return 1
  }
  console.log(`valid: ${manifest.key} ${manifest.version} (manifest + descriptor)`)
  return 0
}

async function validateCommand(path: string | undefined): Promise<number> {
  if (!path) {
    console.error('usage: renegade-extension validate <manifest.json | descriptor.json | dir>')
    return 2
  }
  return existsSync(path) && statSync(path).isDirectory()
    ? validateDirCommand(path)
    : validateFileCommand(path)
}

/* ------------------------------------------------------------------ */
/* pack                                                                */
/* ------------------------------------------------------------------ */

/**
 * Names pack never archives, at any depth. Every entry here is
 * structural — never package content: installed dependencies, VCS
 * metadata, the staged descriptor (bound to the archive from
 * outside), the author's lockfile, and pack's own outputs.
 *
 * A03-fix-2: `dist` is NOT skipped. It was, silently, until B's
 * B05-fix repair: a vendored dependency whose runtime lives under a
 * `dist/` directory (pg-protocol, pg-cloudflare, much of the npm
 * ecosystem) packed without its code — the archive truncated with
 * no diagnostic, and only a materialization test caught it. No
 * contract rule, host behavior or archive rule treats `dist/` as
 * special: the host runs exactly what the archive carries, a
 * compiled plugin's entry may itself live under `dist/`, and the
 * scaffold writes no `dist/` of its own — there is no build-output
 * case to protect, only content to lose. Directory names are
 * content; pack archives them or refuses them by rule
 * (collectPackIssues), never drops them by name.
 */
const packSkips = (name: string) =>
  name === 'node_modules' ||
  name === '.git' ||
  name === 'descriptor.json' ||
  // The author's lockfile records how the SDK was installed locally
  // (registry vs tarball), not anything about the extension itself.
  name === 'package-lock.json' ||
  name.endsWith('.repkg') ||
  name.endsWith('.repkg.inventory.json')

function collectFiles(
  dir: string,
  root: string,
  issues: string[],
): { path: string; contents: string }[] {
  const files: { path: string; contents: string }[] = []
  for (const entry of readdirSync(dir).sort()) {
    if (packSkips(entry)) continue
    const full = join(dir, entry)
    const entryStat = lstatSync(full)
    if (entryStat.isSymbolicLink()) {
      // A symlink can point outside the package; its target's content
      // would be packed under an innocent path. Refuse outright.
      issues.push(`symlink entries are refused by pack: ${relative(root, full)}`)
      continue
    }
    if (entryStat.isDirectory()) {
      files.push(...collectFiles(full, root, issues))
      continue
    }
    const resolved = realpathSync(full)
    const resolvedRoot = realpathSync(root)
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + sep)) {
      issues.push(`path escape: ${relative(root, full)} resolves outside the package directory`)
      continue
    }
    files.push({
      path: relative(root, full).split(sep).join('/'),
      contents: readFileSync(full, 'utf8'),
    })
  }
  return files
}

async function packCommand(dir: string | undefined): Promise<number> {
  if (!dir) {
    console.error('usage: renegade-extension pack <dir>')
    return 2
  }
  let manifest: ExtensionManifest
  try {
    manifest = readManifest(join(dir, 'manifest.json'))
  } catch (error) {
    console.error(`cannot read manifest: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  const issues = manifestIssues(manifest)
  if (issues.length) {
    console.error(`refusing to pack invalid extension manifest (${dir}):`)
    for (const issue of issues) console.error(`- ${issue}`)
    return 1
  }
  const collectIssues: string[] = []
  const files = collectFiles(resolve(dir), resolve(dir), collectIssues)
  const packIssues = [...collectIssues, ...collectPackIssues(files)]

  // Entry contract (A03-fix): a package the host worker cannot start
  // or whose commands no tool serves must not pack — the author
  // learns it here, not at enable time (B06 F-01/F-02). The check
  // runs against a host-shaped materialization of exactly the files
  // about to be archived. Without a readable descriptor.json the
  // declared commands are unknown, so only the definition-export
  // half of the contract can be checked.
  if (!packIssues.length) {
    let descriptor: ExtensionDescriptorV1 | null = null
    try {
      const parsed = readJson(join(dir, 'descriptor.json'))
      if (isDescriptor(parsed)) descriptor = parsed
    } catch {
      descriptor = null
    }
    const staged = mkdtempSync(join(tmpdir(), 'renegade-extension-entry-'))
    try {
      materializePackageDir({
        targetDir: staged,
        files,
        descriptor: descriptor ?? undefined,
        sdkPackageDir: extensionSdkPackageDir(),
      })
      const report = await checkPackageEntry(
        staged,
        descriptor ?? { plugin: manifest.key, commands: [] },
      )
      packIssues.push(...report.issues.map((issue) => `entry: [${issue.code}] ${issue.message}`))
    } finally {
      rmSync(staged, { recursive: true, force: true })
    }
  }

  if (packIssues.length) {
    console.error(`refusing to pack (${dir}):`)
    for (const issue of packIssues) console.error(`- ${issue}`)
    return 1
  }
  const archive = createExtensionArchive(manifest, files)
  const output = join(dir, `${manifest.key}-${manifest.version}.repkg`)
  writeFileSync(output, serializeExtensionArchive(archive))
  const inventoryPath = `${output}.inventory.json`
  writeFileSync(
    inventoryPath,
    serializeInventory(buildInventory(archive, { sdkVersion: HOST_SDK_VERSION_V1 })),
  )
  console.log(`packed: ${output}`)
  console.log(`archive digest: ${archive.integrity.archive}`)
  console.log(`inventory: ${inventoryPath}`)
  return 0
}

/* ------------------------------------------------------------------ */
/* inspect                                                             */
/* ------------------------------------------------------------------ */

function inspectCommand(archivePath: string | undefined, descriptorPath?: string): number {
  if (!archivePath) {
    console.error('usage: renegade-extension inspect <archive.repkg> [descriptor.json]')
    return 2
  }
  let archive: ExtensionArchive
  try {
    archive = readJson(archivePath) as ExtensionArchive
  } catch (error) {
    console.error(`cannot read archive: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  const report = inspectExtensionArchive(archive)
  const issues = [...report.issues]
  console.log(`archive: ${archivePath}`)
  console.log(`plugin: ${report.plugin} ${report.version}`)
  console.log(`archive digest: ${report.archiveDigest}`)
  console.log('inventory:')
  for (const entry of report.inventory)
    console.log(`- ${entry.path} (${entry.bytes} bytes, ${entry.sha256})`)
  if (descriptorPath) {
    let descriptor: ExtensionDescriptorV1
    try {
      const parsed = readJson(descriptorPath)
      if (!isDescriptor(parsed)) throw new Error('not a v1 descriptor')
      descriptor = parsed
    } catch (error) {
      console.error(`cannot read descriptor: ${error instanceof Error ? error.message : error}`)
      return 2
    }
    if (descriptor.publisher.digest === report.archiveDigest)
      console.log(`digest binding: ok (publisher ${descriptor.publisher.keyId})`)
    else
      issues.push(
        `digest binding: descriptor publisher.digest ${descriptor.publisher.digest} does not match the archive digest ${report.archiveDigest}`,
      )
  }
  if (issues.length) {
    console.error('inspection failed:')
    for (const issue of issues) console.error(`- ${issue}`)
    return 1
  }
  console.log('inspection: ok')
  return 0
}

/* ------------------------------------------------------------------ */
/* simulate                                                            */
/* ------------------------------------------------------------------ */

async function simulateCommand(dir: string | undefined): Promise<number> {
  if (!dir) {
    console.error('usage: renegade-extension simulate <dir>')
    return 2
  }
  let descriptor: ExtensionDescriptorV1
  let manifest: ExtensionManifest
  try {
    manifest = readManifest(join(dir, 'manifest.json'))
    const parsed = readJson(join(dir, 'descriptor.json'))
    if (!isDescriptor(parsed)) throw new Error('descriptor.json is not a v1 descriptor')
    descriptor = parsed
  } catch (error) {
    console.error(`cannot read plugin directory: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  if (canonicalJsonV1(descriptor.manifest) !== canonicalJsonV1(manifest)) {
    console.error(
      'descriptor.json embeds a different manifest than manifest.json; refusing to simulate',
    )
    return 1
  }
  // Entry contract (A03-fix): load the entry from a host-shaped
  // materialization of the package and hand it to the simulator, so
  // the entry-shape and dispatch steps run against the same module
  // resolution the host worker gets.
  const collectIssues: string[] = []
  const files = collectFiles(resolve(dir), resolve(dir), collectIssues)
  const staged = mkdtempSync(join(tmpdir(), 'renegade-extension-entry-'))
  let entry: { module?: Record<string, unknown>; loadError?: string; entry?: string }
  let report: SimulationReport
  try {
    materializePackageDir({
      targetDir: staged,
      files,
      descriptor,
      sdkPackageDir: extensionSdkPackageDir(),
    })
    if (collectIssues.length) {
      entry = { loadError: collectIssues.join('; ') }
    } else {
      try {
        const loaded = await loadPackageEntry(staged)
        entry = { module: loaded.module, entry: loaded.entry }
      } catch (error) {
        entry = { loadError: error instanceof Error ? error.message : String(error) }
      }
    }
    report = await simulateExtension({ descriptor, entry })
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
  console.log(`simulation (local simulator — not integration evidence): ${report.plugin}`)
  for (const entry of report.steps)
    console.log(
      `${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}: expected ${entry.expected}, observed ${entry.observed}${entry.detail ? ` — ${entry.detail}` : ''}`,
    )
  console.log(report.ok ? 'simulation: ok' : 'simulation: FAILED')
  return report.ok ? 0 : 1
}

/* ------------------------------------------------------------------ */
/* conformance                                                         */
/* ------------------------------------------------------------------ */

async function conformanceCommand(flags: Map<string, string>): Promise<number> {
  const builtIn = runConformanceCases()
  const dispatch = await runEntryDispatchCases()
  const reports = [builtIn, dispatch]
  const fixtures = flags.get('fixtures')
  if (fixtures) reports.push(runFixtureCorpus(fixtures))
  let failed = 0
  for (const report of reports)
    for (const entry of report.cases) {
      console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name} — ${entry.detail}`)
      if (!entry.ok) failed += 1
    }
  console.log(failed === 0 ? 'conformance: ok' : `conformance: ${failed} case(s) FAILED`)
  return failed === 0 ? 0 : 1
}

/* ------------------------------------------------------------------ */

function parseFlags(args: string[]): Map<string, string> {
  const flags = new Map<string, string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg?.startsWith('--')) flags.set(arg.slice(2), args[index + 1] ?? '')
  }
  return flags
}

const USAGE = 'usage: renegade-extension <init|validate|pack|inspect|simulate|conformance> [args]'

const [command, ...rest] = process.argv.slice(2)
const positional = rest.filter((arg) => !arg.startsWith('--'))
const flags = parseFlags(rest)

process.exitCode =
  command === 'init'
    ? initCommand(positional[0], flags)
    : command === 'validate'
      ? await validateCommand(positional[0])
      : command === 'pack'
        ? await packCommand(positional[0])
        : command === 'inspect'
          ? inspectCommand(positional[0], positional[1])
          : command === 'simulate'
            ? await simulateCommand(positional[0])
            : command === 'conformance'
              ? await conformanceCommand(flags)
              : (console.error(USAGE), 2)
