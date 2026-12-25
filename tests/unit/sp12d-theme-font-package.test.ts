import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  discoverThemes,
  validatePackage,
  verifyThemePackageFont,
} from '@/modules/presentation/packages'
import { preflight } from '@/modules/presentation/lifecycle'
import manifest from '../../public/fonts/licenses/manifest.json'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const font = manifest.fonts[0]!
const base = {
  id: 'font-fixture',
  version: '1.0.0',
  label: 'Font fixture',
  renegade: '^1.0.0',
  renderer: 'neutral-starter',
  tokens: { 'typography.body': 'var(--font-sans), system-ui, sans-serif' },
  assets: [{ path: 'assets/inter.woff2', sha256: font.sha256 }],
  migrations: [],
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sp12d-font-package-'))
  const packages = path.join(root, 'packages')
  const theme = path.join(packages, 'font-fixture')
  const target = path.join(theme, base.assets[0]!.path)
  const deployment = path.join(root, 'deployment')
  const license = path.join(deployment, font.notice)
  await mkdir(path.dirname(target), { recursive: true })
  await mkdir(path.dirname(license), { recursive: true })
  await writeFile(path.join(theme, 'theme.json'), JSON.stringify(base))
  await writeFile(target, await readFile(font.asset))
  await writeFile(license, await readFile(font.notice))
  return { root, packages, theme, target, deployment, license }
}

describe('SP-12D: bounded local theme font packages', () => {
  it('admits only actual licensed WOFF2 bytes from the deployment catalog and checks their notices', async () => {
    for (const row of manifest.fonts) {
      const bytes = await readFile(row.asset)
      const notice = await readFile(row.notice)
      expect(() => verifyThemePackageFont(row.sha256, bytes, notice)).not.toThrow()
      expect(() => verifyThemePackageFont(row.sha256, bytes, undefined)).toThrow('license notice')
      expect(() => verifyThemePackageFont(row.sha256, bytes, Buffer.from('OFL-1.1'))).toThrow(
        'license notice',
      )
      expect(() => verifyThemePackageFont(row.sha256, Buffer.from('not a font'), notice)).toThrow(
        'WOFF2',
      )
    }
  })

  it('rejects an arbitrary or unknown-license file even when the package supplies its exact digest', () => {
    const fake = Buffer.from('arbitrary font bytes')
    expect(() =>
      validatePackage({ ...base, assets: [{ path: 'assets/unknown.woff2', sha256: sha(fake) }] }),
    ).toThrow('verified local licensing catalog')
    expect(() =>
      validatePackage({
        ...base,
        tokens: { 'typography.body': 'url(https://evil.test/font)' },
      }),
    ).toThrow()
  })

  it('preflights the fixed asset shape and refuses disappeared or tampered deployment notices', async () => {
    const f = await fixture()
    try {
      const [installed] = await discoverThemes(f.packages, f.deployment)
      expect(installed?.compatible).toBe(true)
      expect(installed?.package?.assets).toEqual(base.assets)
      const config = {
        id: base.id,
        version: base.version,
        renderer: base.renderer,
        digest: installed!.digest!,
        tokens: base.tokens,
      }
      expect(preflight(config, [installed!]).tokens).toEqual(base.tokens)
      await writeFile(f.license, 'OFL-1.1')
      const changed = await discoverThemes(f.packages, f.deployment)
      expect(changed[0]?.compatible).toBe(false)
      expect(changed[0]?.error).toContain('license notice')
      expect(() => preflight(config, changed)).toThrow('Theme unavailable')
      await rm(f.license)
      const missing = await discoverThemes(f.packages, f.deployment)
      expect(missing[0]?.compatible).toBe(false)
      expect(missing[0]?.error).toContain('license notice')
      // Docker source-based CLI/worker can use standalone/public, but a
      // changed direct notice was not masked by a fallback.
      const fallback = path.join(f.deployment, 'standalone', font.notice)
      await mkdir(path.dirname(fallback), { recursive: true })
      await writeFile(fallback, await readFile(font.notice))
      expect((await discoverThemes(f.packages, f.deployment))[0]?.compatible).toBe(true)
    } finally {
      await rm(f.root, { force: true, recursive: true })
    }
  })

  it('rejects oversized fonts and images before loading a potentially unbounded asset', async () => {
    const f = await fixture()
    try {
      await truncate(f.target, font.bytes + 1)
      expect((await discoverThemes(f.packages, f.deployment))[0]?.error).toContain('allowed size')
      const bytes = await readFile(font.asset)
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1
      await writeFile(f.target, bytes)
      expect((await discoverThemes(f.packages, f.deployment))[0]?.error).toContain('WOFF2')
      await rm(f.target)
      const image = path.join(f.theme, 'assets/image.png')
      await writeFile(image, 'x')
      await truncate(image, 25 * 1024 * 1024 + 1)
      await writeFile(
        path.join(f.theme, 'theme.json'),
        JSON.stringify({
          ...base,
          assets: [{ path: 'assets/image.png', sha256: 'a'.repeat(64) }],
        }),
      )
      expect((await discoverThemes(f.packages, f.deployment))[0]?.error).toContain('allowed size')
    } finally {
      await rm(f.root, { force: true, recursive: true })
    }
  })
})
