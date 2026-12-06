import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { beforeAll, describe, expect, it } from 'vitest'

/**
 * RC4-12 #75 — the SDK package itself: identity, exports map, bin
 * entry, and proof that the built entry imports standalone (it must not
 * resolve anything from the repository's src/ at runtime).
 */
const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'extension-sdk',
)
const packageJson = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))

const newestSourceMtime = () =>
  Math.max(
    ...['src/index.ts', 'src/cli.ts', 'src/archive.ts', 'scripts/build.mjs'].map(
      (file) => statSync(join(packageDir, file)).mtimeMs,
    ),
  )

beforeAll(() => {
  const distEntry = join(packageDir, 'dist', 'index.js')
  if (!existsSync(distEntry) || statSync(distEntry).mtimeMs < newestSourceMtime()) {
    execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })
  }
}, 300_000)

describe('@renegade/extension-sdk package', () => {
  it('declares the expected name, version, exports, and bin', () => {
    expect(packageJson.name).toBe('@renegade/extension-sdk')
    expect(packageJson.version).toBe('0.1.0')
    expect(packageJson.exports['.'].import).toBe('./dist/index.js')
    expect(packageJson.exports['.'].types).toBe('./dist/index.d.ts')
    expect(packageJson.bin['renegade-extension']).toBe('./dist/cli.js')
    expect(packageJson.private).toBeUndefined()
  })

  it('built entry imports standalone and exposes the authoring surface', async () => {
    const sdk = await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href)
    expect(typeof sdk.defineExtension).toBe('function')
    expect(typeof sdk.validateExtensionManifest).toBe('function')
    expect(typeof sdk.createExtensionArchive).toBe('function')
    expect(sdk.EXTENSION_CONTRACT_VERSION).toBe(1)
    expect(sdk.extensionTestEnvironment().coreVersion).toBe('0.1.0')
  })

  it('built CLI exists and is executable', () => {
    const cli = join(packageDir, 'dist', 'cli.js')
    expect(existsSync(cli)).toBe(true)
    expect(readFileSync(cli, 'utf8').startsWith('#!/usr/bin/env node')).toBe(true)
  })
})
