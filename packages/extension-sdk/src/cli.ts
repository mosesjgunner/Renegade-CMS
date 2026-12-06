import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import type { ExtensionManifest } from '../../../src/modules/extensions/contracts'
import { validateEnable, validateExtensionManifest } from '../../../src/modules/extensions/registry'
import { extensionTestEnvironment } from '../../../src/modules/extensions/sdk'
import { createExtensionArchive, serializeExtensionArchive } from './archive'

/**
 * renegade-extension — minimal CLI for extension authors.
 *
 *   renegade-extension validate <manifest.json>
 *   renegade-extension pack <dir>
 *
 * `validate` checks a manifest against the SDK validators and the
 * current core/schema contract versions; exit 0 means valid, non-zero
 * prints every issue. `pack` validates the manifest in <dir> and writes
 * a deterministic `<key>-<version>.repkg` JSON archive next to it.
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

function readManifest(path: string): ExtensionManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as ExtensionManifest
}

function validateCommand(path: string | undefined): number {
  if (!path) {
    console.error('usage: renegade-extension validate <manifest.json>')
    return 2
  }
  let manifest: ExtensionManifest
  try {
    manifest = readManifest(path)
  } catch (error) {
    console.error(`cannot read manifest: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  const issues = manifestIssues(manifest)
  if (issues.length) {
    console.error(`invalid extension manifest (${path}):`)
    for (const issue of issues) console.error(`- ${issue}`)
    return 1
  }
  console.log(`valid: ${manifest.key} ${manifest.version}`)
  return 0
}

const skipped = (name: string) =>
  name === 'node_modules' || name === 'dist' || name === '.git' || name.endsWith('.repkg')

function collectFiles(dir: string, base = dir): { path: string; contents: string }[] {
  const files: { path: string; contents: string }[] = []
  for (const entry of readdirSync(dir).sort()) {
    if (skipped(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...collectFiles(full, base))
    else files.push({ path: relative(base, full), contents: readFileSync(full, 'utf8') })
  }
  return files
}

function packCommand(dir: string | undefined): number {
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
  const archive = createExtensionArchive(manifest, collectFiles(dir))
  const output = join(dir, `${manifest.key}-${manifest.version}.repkg`)
  writeFileSync(output, serializeExtensionArchive(archive))
  console.log(`packed: ${output}`)
  return 0
}

const [command, argument] = process.argv.slice(2)
process.exitCode =
  command === 'validate'
    ? validateCommand(argument)
    : command === 'pack'
      ? packCommand(argument)
      : (console.error('usage: renegade-extension <validate|pack> <path>'), 2)
