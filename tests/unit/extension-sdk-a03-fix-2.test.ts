import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ExtensionArchive } from '../../packages/extension-sdk/src/archive'
import { scaffoldExtensionFiles } from '../../packages/extension-sdk/src/kit'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'

/**
 * EXTENSION-PRO A03-fix-2 — the pack's silent `dist` drop (B05-fix).
 *
 * Until this fix, `pack` (and the `simulate` materialization, which
 * shares its file collection) skipped any entry named `dist` at any
 * depth, silently. B vendored a dependency whose runtime lives
 * under `dist/` (pg-protocol, pg-cloudflare); the archive lost the
 * protocol code with no diagnostic, lab suites passed against the
 * on-disk tree, and only B's materialization test caught it. Silent
 * truncation is the worst failure class a packaging tool has.
 *
 * The fix removes the name-based skip: directory names are content.
 * The remaining skips are structural only (node_modules, .git, the
 * staged descriptor, the author's lockfile, pack's own outputs), and
 * entry safety (executables, private material) is still enforced by
 * rule over every collected file, `dist/` included. These fixtures
 * pin both halves: packages whose runtime lives under `dist/` pack
 * completely and run, and well-formed packages without a `dist/`
 * entry pack byte-identically to before.
 */

const tmpDirs: string[] = []
const makeTmpDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `a03fix2-${label}-`))
  tmpDirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true })
})

const writeFiles = (dir: string, files: readonly { path: string; contents: string }[]) => {
  for (const file of files) {
    const target = join(dir, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.contents, 'utf8')
  }
}

/* -- fixture builders ----------------------------------------------------- */

const toolManifest = (key: string) => ({
  name: `${key}.count`,
  version: 1,
  input: { text: 'string' },
  output: { words: 'number' },
  permission: 'word-counter.count',
  dataSensitivity: 'public',
  rateLimit: '60/min',
  idempotency: 'none',
  approval: 'never',
  timeoutMs: 5000,
  audit: 'required',
  rollback: 'none',
})

const entryWithTool = (
  key: string,
  manifest: ExtensionManifest,
  executeBody: string,
  extraImports = '',
): string => `import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${extraImports}
export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    defineExtensionTool({
      manifest: ${JSON.stringify(toolManifest(key))},
      execute: async (input) => { ${executeBody} },
    }),
  ],
})

export const manifest = extension.manifest
`

/** B's shape: the entry's runtime code vendored under a nested dist/. */
const writeDistVendorPackage = (key = 'example.dist-vendor'): string => {
  const scaffold = scaffoldExtensionFiles({ key })
  const file = (path: string): string => {
    const found = scaffold.find((entry) => entry.path === path)
    if (!found) throw new Error(`scaffold is missing ${path}`)
    return found.contents
  }
  const manifest = JSON.parse(file('manifest.json')) as ExtensionManifest
  const dir = makeTmpDir('dist-vendor')
  writeFiles(dir, [
    { path: 'package.json', contents: file('package.json') },
    { path: 'manifest.json', contents: file('manifest.json') },
    { path: 'descriptor.json', contents: file('descriptor.json') },
    {
      path: 'src/index.mjs',
      contents: entryWithTool(
        key,
        manifest,
        `return { words: protocolWords(String(input?.text ?? '')) }`,
        `import { protocolWords } from './vendor/widget-protocol/dist/index.mjs'\n`,
      ),
    },
    {
      path: 'src/vendor/widget-protocol/package.json',
      contents: `${JSON.stringify({ name: 'widget-protocol', version: '1.0.0', type: 'module', main: 'dist/index.mjs' }, null, 2)}\n`,
    },
    {
      path: 'src/vendor/widget-protocol/dist/index.mjs',
      contents: `import { encodeFrame } from './encode.mjs'\n\nexport const protocolWords = (text) => encodeFrame(text)\n`,
    },
    {
      path: 'src/vendor/widget-protocol/dist/encode.mjs',
      contents: `export const encodeFrame = (text) => text.split(/\\s+/).filter(Boolean).length\n`,
    },
  ])
  return dir
}

/** A compiled plugin: the entry itself lives under a top-level dist/. */
const writeDistEntryPackage = (key = 'example.dist-entry'): string => {
  const scaffold = scaffoldExtensionFiles({ key })
  const file = (path: string): string => {
    const found = scaffold.find((entry) => entry.path === path)
    if (!found) throw new Error(`scaffold is missing ${path}`)
    return found.contents
  }
  const manifest = JSON.parse(file('manifest.json')) as ExtensionManifest
  const packageJson = {
    ...(JSON.parse(file('package.json')) as Record<string, unknown>),
    main: 'dist/index.mjs',
  }
  const dir = makeTmpDir('dist-entry')
  writeFiles(dir, [
    { path: 'package.json', contents: `${JSON.stringify(packageJson, null, 2)}\n` },
    { path: 'manifest.json', contents: file('manifest.json') },
    { path: 'descriptor.json', contents: file('descriptor.json') },
    {
      path: 'dist/index.mjs',
      contents: entryWithTool(
        key,
        manifest,
        `return { words: String(input?.text ?? '').split(/\\s+/).filter(Boolean).length }`,
      ),
    },
  ])
  return dir
}

/* -- the built CLI, end to end -------------------------------------------- */

const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'extension-sdk',
)
const cliPath = join(packageDir, 'dist', 'cli.js')

const runCli = (args: string[]): { status: number; stdout: string; stderr: string } => {
  try {
    const stdout = execFileSync('node', [cliPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return {
      status: failure.status ?? -1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    }
  }
}

beforeAll(() => {
  const distEntry = join(packageDir, 'dist', 'index.js')
  const newestSource = Math.max(
    ...['src/index.ts', 'src/cli.ts', 'src/entry-contract.ts', 'scripts/build.mjs'].map(
      (file) => statSync(join(packageDir, file)).mtimeMs,
    ),
  )
  if (!existsSync(distEntry) || statSync(distEntry).mtimeMs < newestSource)
    execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })
}, 300_000)

describe('A03-fix-2 pack no longer drops dist/ entries', () => {
  it('packs a package whose vendored runtime lives under a nested dist/ — completely', () => {
    const dir = writeDistVendorPackage()
    const result = runCli(['pack', dir])
    expect(result.status, result.stderr).toBe(0)

    const archive = JSON.parse(
      readFileSync(join(dir, 'example.dist-vendor-0.1.0.repkg'), 'utf8'),
    ) as ExtensionArchive
    const paths = archive.files.map((file) => file.path)
    expect(paths).toContain('src/vendor/widget-protocol/dist/index.mjs')
    expect(paths).toContain('src/vendor/widget-protocol/dist/encode.mjs')
    expect(archive.integrity.resources['src/vendor/widget-protocol/dist/index.mjs']).toMatch(
      /^sha256:/,
    )
    expect(archive.integrity.resources['src/vendor/widget-protocol/dist/encode.mjs']).toMatch(
      /^sha256:/,
    )
  })

  it('validates and simulates the dist-vendor package: the entry loads from the materialization', () => {
    const dir = writeDistVendorPackage()
    const validated = runCli(['validate', dir])
    expect(validated.status, validated.stderr).toBe(0)

    const simulated = runCli(['simulate', dir])
    expect(simulated.status, simulated.stdout + simulated.stderr).toBe(0)
    expect(simulated.stdout).toContain('PASS entry-contract')
    expect(simulated.stdout).toContain('PASS dispatch:word-counter.count')
    expect(simulated.stdout).toContain('simulation: ok')
  })

  it('packs deterministically: the same dist-vendor package packs byte-identically twice', () => {
    const first = writeDistVendorPackage()
    const second = writeDistVendorPackage()
    expect(runCli(['pack', first]).status).toBe(0)
    expect(runCli(['pack', second]).status).toBe(0)
    expect(readFileSync(join(first, 'example.dist-vendor-0.1.0.repkg'), 'utf8')).toBe(
      readFileSync(join(second, 'example.dist-vendor-0.1.0.repkg'), 'utf8'),
    )
  })

  it('inspect lists the dist/ files the archive carries', () => {
    const dir = writeDistVendorPackage()
    expect(runCli(['pack', dir]).status).toBe(0)
    const inspected = runCli(['inspect', join(dir, 'example.dist-vendor-0.1.0.repkg')])
    expect(inspected.status, inspected.stderr).toBe(0)
    expect(inspected.stdout).toContain('src/vendor/widget-protocol/dist/index.mjs')
    expect(inspected.stdout).toContain('src/vendor/widget-protocol/dist/encode.mjs')
  })

  it('packs a compiled plugin whose entry itself lives under a top-level dist/', () => {
    const dir = writeDistEntryPackage()
    const validated = runCli(['validate', dir])
    expect(validated.status, validated.stderr).toBe(0)

    const packed = runCli(['pack', dir])
    expect(packed.status, packed.stderr).toBe(0)
    const archive = JSON.parse(
      readFileSync(join(dir, 'example.dist-entry-0.1.0.repkg'), 'utf8'),
    ) as ExtensionArchive
    expect(archive.files.map((file) => file.path)).toContain('dist/index.mjs')

    const simulated = runCli(['simulate', dir])
    expect(simulated.status, simulated.stdout + simulated.stderr).toBe(0)
    expect(simulated.stdout).toContain('PASS dispatch:word-counter.count')
  })

  it('still refuses an executable entry hiding under dist/', () => {
    const dir = writeDistVendorPackage()
    writeFiles(dir, [
      {
        path: 'src/vendor/widget-protocol/dist/run.sh',
        contents: '#!/bin/sh\necho never pack me\n',
      },
    ])
    const result = runCli(['pack', dir])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('executable entry is not allowed')
    expect(result.stderr).toContain('src/vendor/widget-protocol/dist/run.sh')
    expect(existsSync(join(dir, 'example.dist-vendor-0.1.0.repkg'))).toBe(false)
  })

  it('keeps the scaffold flow byte-stable: the packed digest is unchanged', () => {
    const dir = makeTmpDir('scaffold')
    writeFiles(dir, scaffoldExtensionFiles({ key: 'example.word-counter' }))
    const result = runCli(['pack', dir])
    expect(result.status, result.stderr).toBe(0)
    const inventory = JSON.parse(
      readFileSync(join(dir, 'example.word-counter-0.1.0.repkg.inventory.json'), 'utf8'),
    ) as { archiveDigest: string }
    // The A03 example plugin's recorded digest (handoff/A/A03
    // inventory): the scaffold IS that example's file set, and it
    // contains no dist/ entry, so removing the skip must not move
    // its digest by a single byte. Verified both ways at A03-fix-2:
    // the pre-fix and post-fix CLIs pack this scaffold to the same
    // digest.
    expect(inventory.archiveDigest).toBe(
      'sha256:5a3a125689ba97c65bcaff28efe1e91415200e4cd4483d52944869589a2b0476',
    )
  })

  it('repacks the frozen A03 example (in-tree A10 stand-in) to its recorded digest', () => {
    const fixturePath = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'fixtures',
      'a10-standins',
      'example.word-counter',
      'example.word-counter-0.1.0.repkg',
    )
    const frozen = JSON.parse(readFileSync(fixturePath, 'utf8')) as ExtensionArchive
    const dir = makeTmpDir('word-counter-repack')
    writeFiles(dir, frozen.files)
    const result = runCli(['pack', dir])
    expect(result.status, result.stderr).toBe(0)
    const repacked = JSON.parse(
      readFileSync(join(dir, 'example.word-counter-0.1.0.repkg'), 'utf8'),
    ) as ExtensionArchive
    expect(repacked.integrity.archive).toBe(frozen.integrity.archive)
    expect(repacked.files.map((file) => file.path)).toEqual(frozen.files.map((file) => file.path))
  })
})
