import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '../..')
const migrationsDir = join(repoRoot, 'src/migrations')

/**
 * HARD-13 / HC-125: migrations match source. The release verification
 * proves the registered migrations apply cleanly to a fresh database,
 * but nothing pinned the registry itself to the files on disk: a
 * migration file that exists but is never imported (or an import whose
 * file was deleted) would ship silently — the release would claim a
 * schema the source does not contain, or lose one it does. This test
 * makes the three views of the set — files, imports, registered
 * names — agree exactly.
 */
describe('HARD-13 migration index consistency', () => {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
    .map((name) => name.slice(0, -'.ts'.length))
    .sort()

  const indexSource = readFileSync(join(migrationsDir, 'index.ts'), 'utf8')
  const imports = [...indexSource.matchAll(/from '\.\/([0-9a-z_]+)'/g)]
    .map((match) => match[1])
    .sort()
  const registeredNames = [...indexSource.matchAll(/name: '([0-9a-z_]+)'/g)]
    .map((match) => match[1])
    .sort()

  it('registers every migration file on disk, and nothing else', () => {
    expect(imports).toEqual(files)
  })

  it('names every registered migration after its file', () => {
    expect(registeredNames).toEqual(files)
  })

  it('registers no migration twice', () => {
    // Application order is the array's order and is curated by hand
    // where migrations share a timestamp slot (e.g. the HARD-06 repair
    // union), so this test does NOT demand lexicographic order — that
    // is not an invariant of this registry. Uniqueness is: a name
    // registered twice would double-apply or corrupt the ledger.
    expect(new Set(registeredNames).size).toBe(registeredNames.length)
    expect(new Set(imports).size).toBe(imports.length)
  })
})
