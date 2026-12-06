import { createHash } from 'node:crypto'

import type { ExtensionManifest } from '../../../src/modules/extensions/contracts'

/**
 * Minimal deterministic `.repkg` archive for extension packages.
 *
 * The data-only package system in `src/modules/packages` deliberately
 * forbids executable code, so its archive format cannot carry an
 * extension. This format borrows its integrity approach (per-file
 * sha256 checksums plus one archive digest over the manifest and file
 * checksums) but is a plain JSON document: no tar/zip, no timestamps,
 * files sorted by path and object keys sorted recursively, so packing
 * the same directory twice produces byte-identical output.
 */
export const EXTENSION_PACKAGE_FORMAT = 'renegade-extension-package' as const
export const EXTENSION_PACKAGE_FORMAT_VERSION = 1 as const

export type ExtensionArchiveFile = { path: string; contents: string }
export type ExtensionArchive = {
  format: typeof EXTENSION_PACKAGE_FORMAT
  formatVersion: typeof EXTENSION_PACKAGE_FORMAT_VERSION
  manifest: ExtensionManifest
  files: readonly ExtensionArchiveFile[]
  integrity: {
    algorithm: 'sha256'
    archive: string
    resources: Record<string, string>
  }
}

const fileChecksum = (contents: string) =>
  `sha256:${createHash('sha256').update(contents, 'utf8').digest('hex')}`

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

const archiveDigest = (manifest: ExtensionManifest, files: readonly ExtensionArchiveFile[]) =>
  `sha256:${createHash('sha256')
    .update(
      stableStringify({
        manifest,
        files: files.map((file) => ({ path: file.path, checksum: fileChecksum(file.contents) })),
      }),
      'utf8',
    )
    .digest('hex')}`

export function createExtensionArchive(
  manifest: ExtensionManifest,
  files: readonly ExtensionArchiveFile[],
): ExtensionArchive {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return {
    format: EXTENSION_PACKAGE_FORMAT,
    formatVersion: EXTENSION_PACKAGE_FORMAT_VERSION,
    manifest,
    files: sorted,
    integrity: {
      algorithm: 'sha256',
      archive: archiveDigest(manifest, sorted),
      resources: Object.fromEntries(sorted.map((file) => [file.path, fileChecksum(file.contents)])),
    },
  }
}

export function serializeExtensionArchive(archive: ExtensionArchive): string {
  return `${stableStringify(archive)}\n`
}

/** Recompute every checksum; returns human-readable integrity issues. */
export function verifyExtensionArchive(archive: ExtensionArchive): string[] {
  const issues: string[] = []
  if (
    archive.format !== EXTENSION_PACKAGE_FORMAT ||
    archive.formatVersion !== EXTENSION_PACKAGE_FORMAT_VERSION
  )
    issues.push('Unsupported extension package format version.')
  for (const file of archive.files) {
    if (archive.integrity.resources[file.path] !== fileChecksum(file.contents))
      issues.push(`Resource integrity mismatch: ${file.path}`)
  }
  if (archive.integrity.archive !== archiveDigest(archive.manifest, archive.files))
    issues.push('Package archive integrity mismatch.')
  return issues
}
