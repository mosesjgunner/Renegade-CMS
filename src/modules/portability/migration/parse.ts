import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, parseCsv } from '../../core/csv'
import { migrationChecksum } from './contracts'

/**
 * CSI-05A upload inspection — every uploaded file is hostile input
 * (CSI-05 §6). This slice accepts exactly two formats, CSV and JSON,
 * and refuses everything else by content, not by extension alone:
 *
 * - Archives (zip/gzip) are rejected by magic bytes — archive entry
 *   handling (traversal, bombs, nesting) belongs to the adapter
 *   slices that need it, not the generic foundation.
 * - XML/HTML is rejected by first content byte — no XML parser is
 *   ever invoked, so XXE/DTD attacks have no surface here at all.
 * - Byte and row ceilings are enforced before rows materialize
 *   (the shared core CSV limits); JSON gets the same ceilings plus
 *   depth and key-count bounds.
 * - Formula-leading CSV cells are counted and carried as inert data
 *   (never evaluated); any CSV the center renders back out goes
 *   through the core formula-escaping exporter.
 */

export class MigrationInputError extends Error {}

export type InspectedArtifact = {
  format: 'csv' | 'json'
  headers: string[]
  rows: Record<string, unknown>[]
  byteSize: number
  sourceChecksum: string
  formulaCellCount: number
  warnings: string[]
}

const ARCHIVE_MAGICS: readonly { bytes: readonly number[]; label: string }[] = [
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: 'ZIP' },
  { bytes: [0x50, 0x4b, 0x05, 0x06], label: 'ZIP' },
  { bytes: [0x1f, 0x8b], label: 'gzip' },
  { bytes: [0x52, 0x61, 0x72, 0x21], label: 'RAR' },
  { bytes: [0x37, 0x7a, 0xbc, 0xaf], label: '7z' },
]

const MAX_JSON_DEPTH = 8
const MAX_JSON_KEYS = 64

/** Depth/key-count bounds for any JSON an adapter parses (shared with CSI-05B pre-conversion). */
export function assertMigrationJsonShape(value: unknown, depth: number): void {
  if (depth > MAX_JSON_DEPTH) throw new MigrationInputError('JSON export is nested too deeply.')
  if (Array.isArray(value)) {
    for (const item of value) assertMigrationJsonShape(item, depth + 1)
    return
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length > MAX_JSON_KEYS)
      throw new MigrationInputError('JSON export has an object with too many fields.')
    for (const [key, nested] of entries) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype')
        throw new MigrationInputError('JSON export contains a forbidden key.')
      assertMigrationJsonShape(nested, depth + 1)
    }
  }
}

/**
 * The pre-text hostile-input gate every upload passes before any
 * adapter sees it: size ceiling, archive magic bytes, NUL bytes,
 * strict UTF-8. Adapter pre-conversion (CSI-05B) runs on the text
 * this returns — adapters never receive raw upload bytes, and this
 * gate is never bypassed.
 */
export function decodeMigrationUploadText(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) throw new MigrationInputError('The uploaded file is empty.')
  if (bytes.byteLength > MAX_IMPORT_BYTES)
    throw new MigrationInputError(`Upload exceeds the ${MAX_IMPORT_BYTES}-byte limit.`)
  for (const magic of ARCHIVE_MAGICS)
    if (magic.bytes.every((byte, index) => bytes[index] === byte))
      throw new MigrationInputError(
        `${magic.label} archives are not accepted by the generic importer. Upload the CSV or JSON export itself.`,
      )
  if (bytes.includes(0))
    throw new MigrationInputError('Upload contains NUL bytes and is not a text export.')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new MigrationInputError('Upload is not valid UTF-8 text.')
  }
}

export function inspectMigrationUpload(input: {
  filename: string
  bytes: Uint8Array
}): InspectedArtifact {
  const { bytes } = input
  const text = decodeMigrationUploadText(bytes)
  const firstContent = text.replace(/^\uFEFF/, '').trimStart()
  if (firstContent.startsWith('<'))
    throw new MigrationInputError(
      'XML/HTML uploads are not accepted by the generic importer. Upload the CSV or JSON export itself.',
    )
  const warnings: string[] = []
  if (firstContent.startsWith('{') || firstContent.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(firstContent)
    } catch {
      throw new MigrationInputError('Upload looks like JSON but does not parse.')
    }
    assertMigrationJsonShape(parsed, 0)
    const records = Array.isArray(parsed)
      ? parsed
      : ((parsed as Record<string, unknown>)?.records ??
        (parsed as Record<string, unknown>)?.items ??
        (parsed as Record<string, unknown>)?.data)
    if (!Array.isArray(records))
      throw new MigrationInputError(
        'JSON export must be an array of records (or an object with records/items/data).',
      )
    if (records.length > MAX_IMPORT_ROWS)
      throw new MigrationInputError(`Upload exceeds the ${MAX_IMPORT_ROWS}-row limit.`)
    const rows: Record<string, unknown>[] = []
    const headerSet = new Set<string>()
    records.forEach((record, index) => {
      if (!record || typeof record !== 'object' || Array.isArray(record))
        throw new MigrationInputError(`JSON record ${index + 1} is not an object.`)
      const row = record as Record<string, unknown>
      for (const key of Object.keys(row)) headerSet.add(key)
      rows.push(row)
    })
    return {
      format: 'json',
      headers: [...headerSet].sort(),
      rows,
      byteSize: bytes.byteLength,
      sourceChecksum: migrationChecksum({ format: 'json', rows }),
      formulaCellCount: 0,
      warnings,
    }
  }
  let table
  try {
    table = parseCsv(text)
  } catch (error) {
    throw new MigrationInputError(error instanceof Error ? error.message : 'CSV does not parse.')
  }
  let formulaCellCount = 0
  for (const row of table.rows)
    for (const value of Object.values(row))
      if (/^\s*[=+@-]/.test(value) || /^\s*\t/.test(value)) formulaCellCount++
  if (formulaCellCount > 0)
    warnings.push(
      `${formulaCellCount} cell(s) begin with a spreadsheet formula character. They are imported as inert text, never evaluated.`,
    )
  return {
    format: 'csv',
    headers: [...table.headers],
    rows: table.rows.map((row) => ({ ...row })),
    byteSize: bytes.byteLength,
    sourceChecksum: migrationChecksum({ format: 'csv', rows: table.rows }),
    formulaCellCount,
    warnings,
  }
}

/** Strip markup from a plain-text destination field (defense in depth; bodies keep the legacy converter path). */
export function stripMarkupToText(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
