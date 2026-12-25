import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { readdir, open, lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { valid, validRange, satisfies } from 'semver'
import { themes, validateManifest } from './registry'
import { validateTokens, type DesignTokens } from './tokens'
import { RENEGADE_PRESENTATION_VERSION, RESPONSIVE_POLICIES } from './contracts'
import fontManifest from '../../../public/fonts/licenses/manifest.json'

const MAX_PACKAGE_ASSET_BYTES = 25 * 1024 * 1024
const MAX_FONT_NOTICE_BYTES = 16 * 1024
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** The deployment-catalogued, audited local font subset is the authority,
 * not an uploaded manifest's self-asserted digest or filename. */
function knownFont(digest: string) {
  const font = fontManifest.fonts.find((row) => row.sha256 === digest && row.license === 'OFL-1.1')
  if (!font)
    throw new Error(
      'Font is not in the verified local licensing catalog. Use an installed typography choice; arbitrary font packages are not supported.',
    )
  return font
}

/** Check the actual bytes and accompanying installation notice. A copied
 * font does not register a new CSS family; the renderer remains deployment-owned. */
export function verifyThemePackageFont(digest: string, bytes: Buffer, notice: Buffer | undefined) {
  const font = knownFont(digest)
  if (
    bytes.length !== font.bytes ||
    bytes.length < 48 ||
    bytes.subarray(0, 4).toString('ascii') !== 'wOF2' ||
    bytes.readUInt32BE(8) !== bytes.length ||
    sha256(bytes) !== font.sha256
  )
    throw new Error('Font bytes do not match the verified WOFF2 catalog entry.')
  if (!notice || notice.length > MAX_FONT_NOTICE_BYTES || sha256(notice) !== font.noticeSha256)
    throw new Error(
      'Verified local font license notice missing or changed. Reinstall the bundled notice.',
    )
}

/** Bound actual file reads, not just reported metadata; do not follow a final
 * symlink or allocate according to a malicious, oversized file. */
async function readBoundedFile(filename: string, maxBytes: number): Promise<Buffer> {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new Error('Package file exceeds the allowed size or is not a regular file.')
    }
    const result = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < result.length) {
      const { bytesRead } = await file.read(result, offset, result.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size)
      throw new Error('Package file changed while being read. Reinstall the package.')
    return result.subarray(0, offset)
  } finally {
    await file.close()
  }
}

async function readFontNotice(
  noticePath: string,
  deploymentRoot: string,
): Promise<Buffer | undefined> {
  // Next standalone changes cwd to /app/standalone. The worker can retain
  // /app; the Docker image places the verified notices in standalone/public.
  for (const root of [deploymentRoot, path.join(deploymentRoot, 'standalone')]) {
    try {
      return await readBoundedFile(path.join(root, noticePath), MAX_FONT_NOTICE_BYTES)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return undefined
}
export type LocalTheme = {
  id: string
  version: string
  label: string
  renegade: string
  renderer: string
  tokens: DesignTokens
  assets: { path: string; sha256: string }[]
  migrations: { from: string; to: string; operation: 'defaults'; tokens: DesignTokens }[]
  /** Registered responsive policy id (S2-09); absent means the core policy. */
  responsivePolicy?: string
  /** Content-type key → theme template id defaults (S2-09). */
  templateDefaults?: Record<string, string>
  /** Component id → variant names the package approves for it (S2-09). */
  componentVariants?: Record<string, string[]>
}
export type InstalledTheme = {
  package?: LocalTheme
  digest?: string
  directory: string
  error?: string
  compatible: boolean
}
const keys = ['id', 'version', 'label', 'renegade', 'renderer', 'tokens', 'assets', 'migrations']
/** Optional declarative extensions (S2-09). Existing packages that omit
 * them validate exactly as before; unknown keys remain forbidden. */
const optionalKeys = ['responsivePolicy', 'templateDefaults', 'componentVariants']
export function validatePackage(value: unknown): LocalTheme {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Manifest must be a JSON object.')
  const p = value as LocalTheme
  if (
    Object.keys(p).some((k) => ![...keys, ...optionalKeys].includes(k)) ||
    keys.some((k) => !Object.hasOwn(p, k))
  )
    throw new Error(
      'Manifest contains unknown or missing fields; executable configuration is forbidden.',
    )
  if (
    typeof p.id !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(p.id) ||
    typeof p.version !== 'string' ||
    valid(p.version) !== p.version ||
    typeof p.renegade !== 'string' ||
    !p.renegade.trim() ||
    !validRange(p.renegade) ||
    typeof p.label !== 'string' ||
    !p.label ||
    p.label.length > 100
  )
    throw new Error('Invalid package identity, version, or compatibility range.')
  if (typeof p.renderer !== 'string' || !Object.hasOwn(themes, p.renderer))
    throw new Error('Renderer is not registered. Arbitrary imports are forbidden.')
  validateManifest(themes[p.renderer])
  validateTokens(p.tokens)
  if (!Array.isArray(p.assets) || !Array.isArray(p.migrations))
    throw new Error('Assets and migrations must be arrays.')
  const paths = new Set<string>()
  for (const asset of p.assets) {
    if (
      !asset ||
      typeof asset.path !== 'string' ||
      typeof asset.sha256 !== 'string' ||
      Object.keys(asset).sort().join(',') !== 'path,sha256' ||
      !/^assets\/[a-zA-Z0-9_-]+\.(png|jpg|webp|woff2)$/.test(asset.path) ||
      !/^[a-f0-9]{64}$/.test(asset.sha256) ||
      paths.has(asset.path)
    )
      throw new Error('Invalid or duplicate asset. Only declared inert assets are allowed.')
    if (asset.path.endsWith('.woff2')) knownFont(asset.sha256)
    paths.add(asset.path)
  }
  const steps = new Set<string>()
  for (const m of p.migrations) {
    if (
      !m ||
      Object.keys(m).sort().join(',') !== 'from,operation,to,tokens' ||
      typeof m.from !== 'string' ||
      valid(m.from) !== m.from ||
      m.to !== p.version ||
      m.from === m.to ||
      m.operation !== 'defaults' ||
      steps.has(m.from)
    )
      throw new Error('Invalid presentation migration.')
    validateTokens(m.tokens)
    steps.add(m.from)
  }
  // Declarative extensions (S2-09): references only — a package may name
  // a registered responsive policy, the renderer's own templates as
  // content-type defaults, and variants of the renderer's own components.
  // Anything else (raw CSS, foreign ids, code) is refused.
  if (p.responsivePolicy !== undefined) {
    if (
      typeof p.responsivePolicy !== 'string' ||
      !(RESPONSIVE_POLICIES as readonly string[]).includes(p.responsivePolicy)
    )
      throw new Error('Responsive policy is not registered.')
  }
  const manifest = themes[p.renderer]
  if (p.templateDefaults !== undefined) {
    if (
      !p.templateDefaults ||
      typeof p.templateDefaults !== 'object' ||
      Array.isArray(p.templateDefaults) ||
      Object.keys(p.templateDefaults).length > 32
    )
      throw new Error('Invalid template defaults.')
    for (const [contentType, templateId] of Object.entries(p.templateDefaults)) {
      if (
        !/^[a-z][a-z0-9-]{0,63}$/.test(contentType) ||
        typeof templateId !== 'string' ||
        !Object.hasOwn(manifest.templateRegistry, templateId)
      )
        throw new Error('Template default references an unregistered template.')
    }
  }
  if (p.componentVariants !== undefined) {
    if (
      !p.componentVariants ||
      typeof p.componentVariants !== 'object' ||
      Array.isArray(p.componentVariants) ||
      Object.keys(p.componentVariants).length > 128
    )
      throw new Error('Invalid component variants.')
    for (const [componentId, variants] of Object.entries(p.componentVariants)) {
      if (!Object.hasOwn(manifest.componentRegistry, componentId))
        throw new Error('Component variant references an unregistered component.')
      if (
        !Array.isArray(variants) ||
        variants.length < 1 ||
        variants.length > 16 ||
        variants.some(
          (variant) => typeof variant !== 'string' || !variant || variant.length > 40,
        ) ||
        new Set(variants).size !== variants.length
      )
        throw new Error('Invalid component variant list.')
      // Revision R1: approvals name from the component's own declared
      // variant list. A component that declares no variants has none to
      // approve — an invented name is refused, not carried as data the
      // renderer would silently ignore.
      const declared = manifest.componentRegistry[componentId].variants
      if (!declared || variants.some((variant) => !declared.includes(variant)))
        throw new Error('Component variant is not declared by the component.')
    }
  }
  return p
}
export async function discoverThemes(
  root = process.env.RENEGADE_THEME_PACKAGES_DIR || path.join(process.cwd(), 'theme-packages'),
  deploymentRoot = process.cwd(),
): Promise<InstalledTheme[]> {
  const result: InstalledTheme[] = []
  let boundary: string
  try {
    boundary = await realpath(root)
  } catch {
    return [
      {
        directory: 'theme-packages',
        compatible: false,
        error:
          'Package directory unavailable. Deploy theme-packages beside the running application.',
      },
    ]
  }
  for (const directory of await readdir(boundary)) {
    try {
      if (!/^[a-z0-9][a-z0-9.-]*$/.test(directory)) throw new Error('Invalid package directory.')
      const base = path.join(boundary, directory)
      if ((await lstat(base)).isSymbolicLink() || !(await lstat(base)).isDirectory())
        throw new Error('Package must be a real directory.')
      const manifestPath = path.join(base, 'theme.json')
      if (!(await lstat(manifestPath)).isFile() || (await lstat(manifestPath)).size > 65536)
        throw new Error('Invalid manifest file.')
      const bytes = await readBoundedFile(manifestPath, 65536)
      const p = validatePackage(JSON.parse(bytes.toString()))
      const allowed = new Set(['theme.json', ...p.assets.map((a) => a.path)])
      const files = await readdir(base, { recursive: true })
      for (const rawFile of files) {
        const file = rawFile.split(path.sep).join('/')
        const stat = await lstat(path.join(base, file))
        if (
          stat.isSymbolicLink() ||
          (!stat.isFile() && !stat.isDirectory()) ||
          (!stat.isDirectory() && !allowed.has(file)) ||
          (stat.isDirectory() && file !== 'assets')
        )
          throw new Error('Undeclared files or symlinks are forbidden.')
      }
      for (const asset of p.assets) {
        const font = asset.path.endsWith('.woff2') ? knownFont(asset.sha256) : undefined
        const data = await readBoundedFile(
          path.join(base, asset.path),
          font ? font.bytes : MAX_PACKAGE_ASSET_BYTES,
        )
        if (font) {
          verifyThemePackageFont(
            asset.sha256,
            data,
            await readFontNotice(font.notice, deploymentRoot),
          )
        } else if (sha256(data) !== asset.sha256) {
          throw new Error('Asset integrity mismatch. Reinstall the package.')
        }
      }
      result.push({
        package: p,
        digest: createHash('sha256').update(bytes).digest('hex'),
        directory,
        compatible: satisfies(RENEGADE_PRESENTATION_VERSION, p.renegade),
      })
    } catch (error) {
      result.push({
        directory,
        compatible: false,
        error:
          error instanceof SyntaxError
            ? 'Malformed JSON manifest.'
            : error instanceof Error && !('code' in error)
              ? error.message
              : 'Package files cannot be read. Check the installation.',
      })
    }
  }
  const ids = result.filter((r) => r.package).map((r) => `${r.package!.id}@${r.package!.version}`)
  for (const r of result)
    if (
      r.package &&
      ids.filter((id) => id === `${r.package!.id}@${r.package!.version}`).length > 1
    ) {
      r.compatible = false
      r.error = 'Duplicate package identity/version. Remove the duplicate.'
    }
  return result
}
export function migrateTokens(p: LocalTheme, from: string, tokens: DesignTokens) {
  if (from === p.version) return validateTokens(tokens)
  const step = p.migrations.find((m) => m.from === from)
  if (!step)
    throw new Error(
      'No compatible migration. Save a fresh draft or install an intermediate version.',
    )
  return validateTokens({ ...step.tokens, ...tokens })
}
