#!/usr/bin/env node
// RC4-03: deterministic CycloneDX 1.5 SBOM from package-lock.json (lockfileVersion 3).
// No new dependencies; no timestamps or serial numbers, so the output is
// byte-identical across runs on the same lockfile.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

function parseArgs(argv) {
  const args = { lockfile: 'package-lock.json', out: 'sbom.cdx.json' }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--lockfile' && argv[i + 1]) {
      args.lockfile = argv[i + 1]
      i += 1
    } else if (argv[i] === '--out' && argv[i + 1]) {
      args.out = argv[i + 1]
      i += 1
    } else {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`)
    }
  }
  return args
}

export function purlFor(name, version) {
  // Scoped names encode the "@" as %40: pkg:npm/%40scope/name@version
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name
  return `pkg:npm/${encodedName}@${version}`
}

const HASH_ALGORITHMS = {
  sha1: 'SHA-1',
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
}

export function hashesFromIntegrity(integrity) {
  if (!integrity || typeof integrity !== 'string') return undefined
  const hashes = []
  for (const token of integrity.trim().split(/\s+/)) {
    const dash = token.indexOf('-')
    if (dash <= 0) continue
    const alg = HASH_ALGORITHMS[token.slice(0, dash).toLowerCase()]
    if (!alg) continue
    const content = Buffer.from(token.slice(dash + 1), 'base64').toString('hex')
    if (content) hashes.push({ alg, content })
  }
  return hashes.length > 0 ? hashes : undefined
}

export function nameFromPackagePath(packagePath) {
  const marker = 'node_modules/'
  const idx = packagePath.lastIndexOf(marker)
  return idx >= 0 ? packagePath.slice(idx + marker.length) : packagePath
}

export function buildSbom(lockfile) {
  const packages = lockfile.packages ?? {}
  const rootEntry = packages[''] ?? {}
  const rootName = rootEntry.name ?? lockfile.name
  const rootVersion = rootEntry.version ?? lockfile.version
  const components = []
  for (const [packagePath, entry] of Object.entries(packages)) {
    if (packagePath === '') continue
    if (entry?.link === true) continue
    const name = nameFromPackagePath(packagePath)
    const version = entry?.version
    const component = {
      type: 'library',
      name,
      version,
      purl: purlFor(name, version),
      scope: entry?.dev === true ? 'optional' : 'required',
    }
    const hashes = hashesFromIntegrity(entry?.integrity)
    if (hashes) component.hashes = hashes
    components.push(component)
  }
  components.sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0))
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: rootName,
        version: rootVersion,
        purl: purlFor(rootName, rootVersion),
      },
    },
    components,
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const lockfile = JSON.parse(readFileSync(resolve(args.lockfile), 'utf8'))
  const sbom = buildSbom(lockfile)
  writeFileSync(resolve(args.out), JSON.stringify(sbom, null, 2) + '\n')
  console.log(`Wrote ${args.out} with ${sbom.components.length} components.`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
