import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '../..')
const generator = join(repoRoot, 'scripts/generate-sbom.mjs')
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rc403-sbom-'))
  tempDirs.push(dir)
  return dir
}

function runGenerator(lockfile: string, out: string): void {
  execFileSync(process.execPath, [generator, '--lockfile', lockfile, '--out', out], {
    stdio: 'pipe',
  })
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

describe('RC4-03 SBOM generator (real lockfile)', () => {
  const lockfilePath = join(repoRoot, 'package-lock.json')
  const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'))
  const expectedCount = Object.entries(lockfile.packages).filter(
    ([key, entry]) => key !== '' && (entry as { link?: boolean }).link !== true,
  ).length

  it('produces a valid, deterministic CycloneDX SBOM matching the lockfile', () => {
    const dir = makeTempDir()
    const outA = join(dir, 'sbom-a.json')
    const outB = join(dir, 'sbom-b.json')
    runGenerator(lockfilePath, outA)
    runGenerator(lockfilePath, outB)

    // Determinism: byte-identical across runs.
    expect(readFileSync(outA).equals(readFileSync(outB))).toBe(true)

    const sbom = JSON.parse(readFileSync(outA, 'utf8'))
    expect(sbom.bomFormat).toBe('CycloneDX')
    expect(sbom.specVersion).toBe('1.5')
    expect(sbom.version).toBe(1)
    expect(sbom.metadata.component.name).toBe(lockfile.name)
    expect(sbom.metadata.component.version).toBe(lockfile.version)
    expect(sbom.metadata.component.purl).toBe(`pkg:npm/${lockfile.name}@${lockfile.version}`)

    expect(sbom.components).toHaveLength(expectedCount)
    for (const component of sbom.components) {
      expect(component.type).toBe('library')
      expect(typeof component.name).toBe('string')
      expect(component.name.length).toBeGreaterThan(0)
      expect(typeof component.version).toBe('string')
      expect(component.version.length).toBeGreaterThan(0)
      expect(typeof component.purl).toBe('string')
      expect(component.purl.startsWith('pkg:npm/')).toBe(true)
    }

    const nextVersion = lockfile.packages['node_modules/next'].version
    const next = sbom.components.find((component: { name: string }) => component.name === 'next')
    expect(next).toBeDefined()
    expect(next.version).toBe(nextVersion)
    expect(next.purl).toBe(`pkg:npm/next@${nextVersion}`)

    // Components are sorted by purl.
    const purls = sbom.components.map((component: { purl: string }) => component.purl)
    expect(purls).toEqual([...purls].sort())

    // HARD-13 / HC-129: license data from the lockfile travels into the
    // SBOM. Every component whose lockfile entry declares a license
    // carries exactly that expression; the licensed count reconciles.
    const licensedEntries = Object.entries(lockfile.packages).filter(
      ([key, entry]) =>
        key !== '' &&
        (entry as { link?: boolean }).link !== true &&
        typeof (entry as { license?: unknown }).license === 'string',
    )
    const licensedComponents = sbom.components.filter(
      (component: { licenses?: unknown }) => component.licenses !== undefined,
    )
    expect(licensedComponents.length).toBe(licensedEntries.length)
    const mit = sbom.components.find((component: { name: string }) => component.name === 'next')
    expect(mit?.licenses).toEqual([{ expression: 'MIT' }])
  })
})

describe('RC4-03 SBOM generator (synthetic lockfile)', () => {
  it('maps scoped, dev and nested packages exactly, incl. purl encoding and hashes', () => {
    const dir = makeTempDir()
    const sha512Hex = 'ab'.repeat(64)
    const sha1Hex = 'cd'.repeat(20)
    const lockfile = {
      name: 'fixture-app',
      version: '9.9.9',
      lockfileVersion: 3,
      packages: {
        '': { name: 'fixture-app', version: '9.9.9' },
        'node_modules/@scope/pkg': {
          version: '1.2.3',
          dev: true,
          integrity: `sha512-${Buffer.from(sha512Hex, 'hex').toString('base64')}`,
        },
        'node_modules/plain': {
          version: '2.0.0',
          integrity: `sha1-${Buffer.from(sha1Hex, 'hex').toString('base64')}`,
        },
        'node_modules/plain/node_modules/child': { version: '0.1.0' },
        'node_modules/licensed': { version: '3.0.0', license: 'Apache-2.0' },
        'node_modules/odd-license': {
          version: '0.0.1',
          license: 'SEE LICENSE IN LICENSE.txt',
        },
        'node_modules/linked': { resolved: 'plain', link: true },
      },
    }
    const lockfilePath = join(dir, 'package-lock.json')
    const out = join(dir, 'sbom.cdx.json')
    writeFileSync(lockfilePath, JSON.stringify(lockfile, null, 2) + '\n')
    runGenerator(lockfilePath, out)

    const sbom = JSON.parse(readFileSync(out, 'utf8'))
    expect(sbom.metadata.component).toEqual({
      type: 'application',
      name: 'fixture-app',
      version: '9.9.9',
      purl: 'pkg:npm/fixture-app@9.9.9',
    })
    // Sorted by purl: %40scope... < child < plain. The link entry is excluded.
    expect(sbom.components).toEqual([
      {
        type: 'library',
        name: '@scope/pkg',
        version: '1.2.3',
        purl: 'pkg:npm/%40scope/pkg@1.2.3',
        scope: 'optional',
        hashes: [{ alg: 'SHA-512', content: sha512Hex }],
      },
      {
        type: 'library',
        name: 'child',
        version: '0.1.0',
        purl: 'pkg:npm/child@0.1.0',
        scope: 'required',
      },
      {
        type: 'library',
        name: 'licensed',
        version: '3.0.0',
        purl: 'pkg:npm/licensed@3.0.0',
        scope: 'required',
        licenses: [{ expression: 'Apache-2.0' }],
      },
      {
        type: 'library',
        name: 'odd-license',
        version: '0.0.1',
        purl: 'pkg:npm/odd-license@0.0.1',
        scope: 'required',
        licenses: [{ license: { name: 'SEE LICENSE IN LICENSE.txt' } }],
      },
      {
        type: 'library',
        name: 'plain',
        version: '2.0.0',
        purl: 'pkg:npm/plain@2.0.0',
        scope: 'required',
        hashes: [{ alg: 'SHA-1', content: sha1Hex }],
      },
    ])
    expect(readFileSync(out, 'utf8').endsWith('\n')).toBe(true)
  })
})
