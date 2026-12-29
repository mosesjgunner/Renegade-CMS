import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  type ExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import { runConformanceCases, runFixtureCorpus } from '../../packages/extension-sdk/src/conformance'
import {
  buildInventory,
  collectPackIssues,
  inspectExtensionArchive,
  isExecutableEntry,
  isPrivateKeyMaterial,
  scaffoldExtensionFiles,
  serializeInventory,
  validateArchiveEntryPath,
} from '../../packages/extension-sdk/src/kit'
import { simulateExtension } from '../../packages/extension-sdk/src/simulate'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  canonicalJsonV1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import { validateExtensionManifest } from '../../src/modules/extensions/registry'

/**
 * EXTENSION-PRO A03 — the authoring kit: scaffold, archive safety,
 * inspection, the local simulator and the conformance runner. Written
 * before the kit existed (failing case first).
 */
const scaffold = scaffoldExtensionFiles({ key: 'example.word-counter' })
const scaffoldFile = (path: string) => {
  const file = scaffold.find((entry) => entry.path === path)
  if (!file) throw new Error(`scaffold is missing ${path}`)
  return file.contents
}
const scaffoldManifest = JSON.parse(scaffoldFile('manifest.json')) as ExtensionManifest
const scaffoldDescriptor = JSON.parse(scaffoldFile('descriptor.json')) as ExtensionDescriptorV1

const goodArchive = (): ExtensionArchive =>
  createExtensionArchive(scaffoldManifest, [
    { path: 'manifest.json', contents: scaffoldFile('manifest.json') },
    { path: 'src/index.ts', contents: scaffoldFile('src/index.ts') },
    { path: 'README.md', contents: scaffoldFile('README.md') },
  ])

describe('A03 scaffold (init)', () => {
  it('generates the minimal plugin file set', () => {
    const paths = scaffold.map((file) => file.path)
    expect(paths).toEqual(
      expect.arrayContaining([
        'package.json',
        'manifest.json',
        'descriptor.json',
        'src/index.ts',
        'tests/plugin.test.mjs',
        'README.md',
        '.gitignore',
      ]),
    )
  })

  it('generates a manifest the existing authority accepts', () => {
    expect(validateExtensionManifest(scaffoldManifest)).toEqual([])
  })

  it('generates a descriptor that validates clean against the frozen v1 contract', () => {
    expect(validateExtensionDescriptorV1(scaffoldDescriptor)).toEqual({ ok: true, issues: [] })
  })

  it('keeps manifest.json and the descriptor manifest byte-identical in canonical form', () => {
    expect(canonicalJsonV1(scaffoldDescriptor.manifest)).toBe(canonicalJsonV1(scaffoldManifest))
  })

  it('types the scaffold tool inputs and uses public SDK exports only', () => {
    const source = scaffoldFile('src/index.ts')
    expect(source).toContain('defineExtension')
    expect(source).toMatch(/export type WordCountInput/)
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1])
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.every((entry) => entry === '@renegade/extension-sdk')).toBe(true)
  })

  it('refuses to scaffold an invalid plugin key', () => {
    expect(() => scaffoldExtensionFiles({ key: 'Not A Key' })).toThrow(/plugin key/)
  })
})

describe('A03 archive entry safety', () => {
  it('rejects path escapes and accepts ordinary relative paths', () => {
    expect(validateArchiveEntryPath('../evil.txt').length).toBeGreaterThan(0)
    expect(validateArchiveEntryPath('a/../../evil.txt').length).toBeGreaterThan(0)
    expect(validateArchiveEntryPath('/abs.txt').length).toBeGreaterThan(0)
    expect(validateArchiveEntryPath('a\\b.txt').length).toBeGreaterThan(0)
    expect(validateArchiveEntryPath('src/index.ts')).toEqual([])
  })

  it('flags executable entries by extension and by shebang', () => {
    expect(isExecutableEntry('run.sh', 'echo hi')).toBe(true)
    expect(isExecutableEntry('tool.exe', 'MZ')).toBe(true)
    expect(isExecutableEntry('script.js', '#!/usr/bin/env node\n')).toBe(true)
    expect(isExecutableEntry('index.js', 'console.log(1)\n')).toBe(false)
    expect(isExecutableEntry('data.json', '{}')).toBe(false)
  })

  it('flags private signing material by name and by content', () => {
    expect(isPrivateKeyMaterial('key.pem', 'anything')).toBe(true)
    expect(isPrivateKeyMaterial('id_rsa', 'anything')).toBe(true)
    expect(isPrivateKeyMaterial('notes.txt', '-----BEGIN PRIVATE KEY-----\n')).toBe(true)
    expect(isPrivateKeyMaterial('notes.txt', 'the words private key in prose')).toBe(false)
  })

  it('collectPackIssues reports every unsafe entry a pack must refuse', () => {
    const issues = collectPackIssues([
      { path: 'manifest.json', contents: scaffoldFile('manifest.json') },
      { path: 'run.sh', contents: '#!/bin/sh\n' },
      { path: 'key.pem', contents: '-----BEGIN PRIVATE KEY-----\n' },
      { path: '../escape.txt', contents: 'x' },
    ])
    expect(issues.join('\n')).toMatch(/executable/)
    expect(issues.join('\n')).toMatch(/private/)
    expect(issues.join('\n')).toMatch(/escape|path/)
  })
})

describe('A03 inspect', () => {
  it('accepts a well-formed archive and inventories every file', () => {
    const report = inspectExtensionArchive(goodArchive())
    expect(report.ok).toBe(true)
    expect(report.issues).toEqual([])
    expect(report.inventory.map((entry) => entry.path)).toEqual([
      'README.md',
      'manifest.json',
      'src/index.ts',
    ])
    expect(report.inventory.every((entry) => entry.sha256.startsWith('sha256:'))).toBe(true)
    expect(report.archiveDigest).toBe(goodArchive().integrity.archive)
  })

  it('detects an altered manifest', () => {
    const archive = goodArchive()
    const tampered: ExtensionArchive = {
      ...archive,
      manifest: { ...archive.manifest, version: '9.9.9' },
    }
    const report = inspectExtensionArchive(tampered)
    expect(report.ok).toBe(false)
    expect(report.issues.join('\n')).toMatch(/integrity/)
  })

  it('detects altered file contents', () => {
    const archive = goodArchive()
    const tampered: ExtensionArchive = {
      ...archive,
      files: archive.files.map((file) =>
        file.path === 'README.md' ? { ...file, contents: 'forged' } : file,
      ),
    }
    const report = inspectExtensionArchive(tampered)
    expect(report.ok).toBe(false)
    expect(report.issues.join('\n')).toMatch(/README\.md/)
  })

  it('rejects an archive carrying a path-escape entry', () => {
    const archive = createExtensionArchive(scaffoldManifest, [
      { path: '../evil.txt', contents: 'x' },
    ])
    const report = inspectExtensionArchive(archive)
    expect(report.ok).toBe(false)
    expect(report.issues.join('\n')).toMatch(/escape|path/)
  })

  it('rejects an archive carrying an unexpected executable entry', () => {
    const archive = createExtensionArchive(scaffoldManifest, [
      { path: 'run.sh', contents: '#!/bin/sh\nrm -rf /\n' },
    ])
    const report = inspectExtensionArchive(archive)
    expect(report.ok).toBe(false)
    expect(report.issues.join('\n')).toMatch(/executable/)
  })

  it('rejects an archive whose integrity map names files it does not carry', () => {
    const archive = goodArchive()
    const forged: ExtensionArchive = {
      ...archive,
      integrity: {
        ...archive.integrity,
        resources: { ...archive.integrity.resources, 'ghost.txt': 'sha256:abc' },
      },
    }
    const report = inspectExtensionArchive(forged)
    expect(report.ok).toBe(false)
    expect(report.issues.join('\n')).toMatch(/ghost\.txt/)
  })

  it('builds a deterministic build inventory for the archive', () => {
    const first = serializeInventory(buildInventory(goodArchive(), { sdkVersion: '0.1.0' }))
    const second = serializeInventory(buildInventory(goodArchive(), { sdkVersion: '0.1.0' }))
    expect(first).toBe(second)
    const parsed = JSON.parse(first) as { archiveDigest: string; totalBytes: number }
    expect(parsed.archiveDigest).toBe(goodArchive().integrity.archive)
    expect(parsed.totalBytes).toBeGreaterThan(0)
  })
})

describe('A03 local simulator', () => {
  it('walks the scaffold through the lifecycle with truthful effective states', async () => {
    const report = await simulateExtension({ descriptor: scaffoldDescriptor })
    expect(report.ok).toBe(true)
    const step = (name: string) => report.steps.find((entry) => entry.name === name)
    expect(step('discover')?.observed).toBe('compatible')
    expect(step('enable')?.observed).toBe('enabled')
    expect(step('restart-hydrate')?.observed).toBe('enabled')
    expect(step('disable')?.observed).toBe('disabled')
  })

  it('enforces the invoke gate: granted actor accepted, ungranted forbidden, undeclared invalid', async () => {
    const report = await simulateExtension({ descriptor: scaffoldDescriptor })
    const gates = report.steps.filter((entry) => entry.name.startsWith('invoke'))
    expect(gates.length).toBeGreaterThanOrEqual(3)
    expect(gates.some((entry) => entry.observed === 'accepted' && entry.ok)).toBe(true)
    expect(gates.some((entry) => entry.observed === 'forbidden' && entry.ok)).toBe(true)
    expect(gates.some((entry) => entry.observed === 'invalid' && entry.ok)).toBe(true)
  })

  it('withholds install until a recorded review covers a requested catalogue grant', async () => {
    const descriptor: ExtensionDescriptorV1 = {
      ...scaffoldDescriptor,
      manifest: { ...scaffoldManifest, permissions: ['content.read'] },
    }
    const report = await simulateExtension({ descriptor })
    const withheld = report.steps.find((entry) => entry.name === 'install-without-review')
    expect(withheld?.ok).toBe(true)
    expect(withheld?.observed).not.toBe('installed')
    expect(report.steps.find((entry) => entry.name === 'enable')?.observed).toBe('enabled')
    expect(report.ok).toBe(true)
  })
})

describe('A03 conformance runner', () => {
  it('passes every built-in case, including the rejection cases', () => {
    const report = runConformanceCases()
    expect(report.cases.length).toBeGreaterThanOrEqual(8)
    expect(report.cases.filter((entry) => !entry.ok)).toEqual([])
    expect(report.ok).toBe(true)
  })

  it('runs the frozen A01 fixture corpus from a directory', () => {
    const fixtureDir = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'fixtures',
      'extension-contract-v1',
    )
    const report = runFixtureCorpus(fixtureDir)
    expect(report.cases.filter((entry) => !entry.ok)).toEqual([])
    expect(report.cases.length).toBeGreaterThanOrEqual(10)
    // Spot-check the corpus really was read, not silently skipped.
    expect(report.cases.some((entry) => entry.name.includes('descriptor-workshops'))).toBe(true)
    expect(report.cases.some((entry) => entry.name.includes('invalid-oversized'))).toBe(true)
    expect(readFileSync(join(fixtureDir, 'descriptor-workshops.json'), 'utf8')).toContain(
      'example.workshops',
    )
  })
})
