import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scaffoldExtensionFiles } from '../../packages/extension-sdk/src/kit'
import {
  DESCRIPTOR_SCHEMA_V1,
  RECORD_DEFINITION_SCHEMA_V1,
} from '../../src/modules/extensions/contract-v1-schemas'
import type {
  ExtensionDescriptorV1,
  ValidationResultV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'

/**
 * EXTENSION-PRO A07-fix — the packed SDK carries the records
 * amendment (B05-fix-3 Item 3's contract growth).
 *
 * A07-fix amended the descriptor contract in-tree: descriptors may
 * declare `records[]` (versioned record definitions the host
 * registers into the A07 generic collections and serves to the
 * declaring plugin's worker over the records channel). B pins a
 * *packed* SDK, and the last issued tarball (A03-fix-3) predates the
 * amendment: its bundled validators reject `records` as an unknown
 * field, so a records-declaring descriptor hard-stops at
 * `validate-descriptor` in the kit B holds. The amendment lives in
 * the platform contract the SDK bundles from source, so the fix is
 * a re-issue: rebuild and repack from current source, superseding
 * by digest (the version axis stays frozen at 0.1.0). These fixtures
 * pin the PACKED kit — the built bundle and the CLI B runs. The
 * beforeAll rebuild is unconditional (the A03-fix-3 pattern).
 */

const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'extension-sdk',
)
const cliPath = join(packageDir, 'dist', 'cli.js')

const tmpDirs: string[] = []
const makeTmpDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `a07fix-sdk-${label}-`))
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

const runCli = (args: string[]) => spawnSync('node', [cliPath, ...args], { encoding: 'utf8' })

type PackedSdk = {
  validateExtensionDescriptorV1: (input: unknown) => ValidationResultV1
  DESCRIPTOR_SCHEMA_V1: unknown
  RECORD_DEFINITION_SCHEMA_V1: unknown
}
let packed: PackedSdk

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })
  if (!existsSync(cliPath)) throw new Error('SDK build did not produce dist/cli.js')
  packed = (await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href)) as PackedSdk
}, 300_000)

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const issueCodes = (result: ValidationResultV1): string[] =>
  result.issues.map((issue) => issue.code)

/* -- an RG-shaped package declaring records --------------------------------- */

const RG_WRITE = 'reading-guide.list.write'
const RG_READ = 'reading-guide.list.read'

const buildRgShapedPackage = (): { dir: string; descriptor: ExtensionDescriptorV1 } => {
  const key = 'example.reading-guide'
  const scaffold = scaffoldExtensionFiles({ key })
  const file = (path: string): string => {
    const found = scaffold.find((entry) => entry.path === path)
    if (!found) throw new Error(`scaffold is missing ${path}`)
    return found.contents
  }
  const manifest = JSON.parse(file('manifest.json')) as ExtensionManifest
  const descriptor = {
    ...(JSON.parse(file('descriptor.json')) as ExtensionDescriptorV1),
    manifest,
    // The scaffold's own contribution requires its scaffold command
    // grant; the RG-shaped package declares no contributions.
    contributions: [],
    commands: [
      {
        id: 'reading-guide.list.create',
        kind: 'command',
        grants: [RG_WRITE],
        idempotency: 'supported',
      },
      {
        id: 'reading-guide.list.publish',
        kind: 'command',
        grants: [RG_WRITE],
        idempotency: 'supported',
      },
      { id: 'reading-guide.list.read', kind: 'read', grants: [RG_READ], idempotency: 'none' },
    ],
    records: [
      {
        name: 'reading-list',
        version: 1,
        fields: [
          { name: 'title', type: 'json', required: true },
          { name: 'status', type: 'select', required: true, options: ['draft', 'published'] },
          { name: 'entries', type: 'json' },
        ],
        grants: [RG_WRITE],
        readGrants: [RG_READ],
      },
    ],
  } as unknown as ExtensionDescriptorV1

  // One entry tool per declared command (the bootstrap entry
  // contract: every declared command bound, resolved by name) — the
  // directory validator checks the binding, so the fixture entry
  // must bind the RG commands, not the scaffold's.
  const entryTools = (descriptor.commands as unknown as { id: string; grants: string[] }[])
    .map(
      (command) => `    defineExtensionTool({
      manifest: {
        name: '${command.id}',
        version: 1,
        input: { probe: 'string' },
        output: { status: 'string' },
        permission: '${command.grants[0]}',
        dataSensitivity: 'member',
        rateLimit: '60/min',
        idempotency: 'none',
        approval: 'never',
        timeoutMs: 5000,
        audit: 'required',
        rollback: 'none',
      },
      execute: async () => ({ status: 'ok' }),
    }),`,
    )
    .join('\n')
  const entry = `import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
${entryTools}
  ],
})

export const manifest = extension.manifest
`

  const dir = makeTmpDir('rg-shaped')
  writeFiles(dir, [
    { path: 'package.json', contents: file('package.json') },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'descriptor.json', contents: `${JSON.stringify(descriptor, null, 2)}\n` },
    { path: 'src/index.mjs', contents: entry },
  ])
  return { dir, descriptor }
}

/* -- the packed kit carries the amendment ----------------------------------- */

describe('A07-fix packed SDK carries the records amendment', () => {
  it('validates an RG-shaped descriptor with records[] through the packed CLI', () => {
    const { dir } = buildRgShapedPackage()
    const result = runCli(['validate', dir])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('valid: example.reading-guide')
  })

  it('validates the same descriptor through the packed validator', () => {
    const { descriptor } = buildRgShapedPackage()
    const result = packed.validateExtensionDescriptorV1(descriptor)
    expect(result.ok, JSON.stringify(result.issues)).toBe(true)
  })

  it('ships the amended schemas in the packed bundle, identical to the source contract', () => {
    const descriptorSchema = packed.DESCRIPTOR_SCHEMA_V1 as {
      properties: Record<string, { items?: { $ref?: string }; maxItems?: number }>
    }
    expect(descriptorSchema.properties.records?.items?.$ref).toBe('record-definition.schema.json')
    expect(descriptorSchema.properties.records?.maxItems).toBe(32)
    expect(JSON.parse(JSON.stringify(packed.DESCRIPTOR_SCHEMA_V1))).toEqual(
      JSON.parse(JSON.stringify(DESCRIPTOR_SCHEMA_V1)),
    )
    expect(JSON.parse(JSON.stringify(packed.RECORD_DEFINITION_SCHEMA_V1))).toEqual(
      JSON.parse(JSON.stringify(RECORD_DEFINITION_SCHEMA_V1)),
    )
  })
})

/* -- the amendment's checks hold in the packed validators ------------------- */

describe('A07-fix packed validators enforce the records grammar', () => {
  const amended = (): ExtensionDescriptorV1 => buildRgShapedPackage().descriptor

  it('rejects a definition whose grants were never declared', () => {
    const descriptor = amended()
    const records = clone(descriptor.records) as unknown as { grants: string[] }[]
    records[0]!.grants = ['reading-guide.undeclared']
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, records })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.undeclared_grant')
  })

  it('rejects an unknown field type and an unknown field inside a definition', () => {
    const descriptor = amended()
    const badType = clone(descriptor.records) as unknown as { fields: { type: string }[] }[]
    badType[0]!.fields[0]!.type = 'richtext'
    expect(
      issueCodes(packed.validateExtensionDescriptorV1({ ...descriptor, records: badType })),
    ).toContain('descriptor.malformed')

    const bogus = clone(descriptor.records) as unknown as Record<string, unknown>[]
    bogus[0]!.storage = 'worker-local'
    expect(
      issueCodes(packed.validateExtensionDescriptorV1({ ...descriptor, records: bogus })),
    ).toContain('descriptor.malformed')
  })

  it('rejects a duplicate (name, version) pair', () => {
    const descriptor = amended()
    const records = clone(descriptor.records) as unknown as unknown[]
    records.push(records[0])
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, records })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.conflicting')
  })
})

/* -- pre-amendment packages are unaffected ---------------------------------- */

describe('A07-fix pre-amendment packages are unaffected', () => {
  it('keeps the scaffold flow byte-stable: the packed digest is unchanged', () => {
    const dir = makeTmpDir('scaffold')
    writeFiles(dir, scaffoldExtensionFiles({ key: 'example.word-counter' }))
    const result = runCli(['pack', dir])
    expect(result.status, result.stderr).toBe(0)
    const inventory = JSON.parse(
      readFileSync(join(dir, 'example.word-counter-0.1.0.repkg.inventory.json'), 'utf8'),
    ) as { archiveDigest: string }
    expect(inventory.archiveDigest).toBe(
      'sha256:5a3a125689ba97c65bcaff28efe1e91415200e4cd4483d52944869589a2b0476',
    )
  })

  it('validates and simulates a pre-amendment scaffold package cleanly', () => {
    const dir = makeTmpDir('scaffold-sim')
    writeFiles(dir, scaffoldExtensionFiles({ key: 'example.word-counter' }))
    const validated = runCli(['validate', dir])
    expect(validated.status, validated.stderr).toBe(0)
    const simulated = runCli(['simulate', dir])
    expect(simulated.status, simulated.stderr).toBe(0)
    expect(simulated.stdout).toContain('simulation: ok')
  })
})
