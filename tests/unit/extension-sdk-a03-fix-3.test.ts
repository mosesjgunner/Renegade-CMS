import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scaffoldExtensionFiles } from '../../packages/extension-sdk/src/kit'
import {
  DESCRIPTOR_SCHEMA_V1,
  TOOL_DECLARATION_SCHEMA_V1,
  WORKFLOW_BINDING_SCHEMA_V1,
} from '../../src/modules/extensions/contract-v1-schemas'
import type {
  ExtensionDescriptorV1,
  ValidationResultV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'

/**
 * EXTENSION-PRO A03-fix-3 — the packed SDK carries the A08-fix
 * descriptor amendment (B05-fix-2's recorded skew).
 *
 * A08-fix amended the descriptor contract in-tree: descriptors may
 * declare `workflows[]` (package workflow bindings) and `tools[]`
 * (package agent tools), validated at staging with the binding-ID
 * grammar and the declared-command / declared-grant cross-reference
 * checks. But B pins a *packed* SDK, and the last issued tarball
 * (A01-fix-2 / A03-fix-2) predates the amendment: its bundled
 * validators reject `workflows` and `tools` as unknown fields, and
 * its simulator gates on that validation, so an amended descriptor —
 * workshops' frozen B05-fix-2 descriptor is the live case — hard-
 * stops at `validate-descriptor` in the kit B actually holds.
 *
 * The amendment lives in the platform contract the SDK bundles from
 * source, so the fix is a re-issue: rebuild and repack from current
 * source, superseding by digest (the version axis stays frozen at
 * 0.1.0). These fixtures pin the PACKED kit — the built bundle and
 * the CLI B runs — not the source modules: a future stale pack that
 * drops the amendment again fails here, not in B's freeze. The
 * beforeAll rebuild is unconditional so the bundle under test
 * provably derives from the current tree, platform contract files
 * included (the A03-fix-2 staleness check watched only SDK sources).
 */

const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'extension-sdk',
)
const cliPath = join(packageDir, 'dist', 'cli.js')
const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'a03-fix-3')

const tmpDirs: string[] = []
const makeTmpDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `a03fix3-${label}-`))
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
  WORKFLOW_BINDING_SCHEMA_V1: unknown
  TOOL_DECLARATION_SCHEMA_V1: unknown
}
let packed: PackedSdk

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })
  if (!existsSync(cliPath)) throw new Error('SDK build did not produce dist/cli.js')
  packed = (await import(pathToFileURL(join(packageDir, 'dist', 'index.js')).href)) as PackedSdk
}, 300_000)

const readFixtureDescriptor = (name: string): ExtensionDescriptorV1 =>
  JSON.parse(readFileSync(join(fixturesDir, name), 'utf8')) as ExtensionDescriptorV1

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const issueCodes = (result: ValidationResultV1): string[] =>
  result.issues.map((issue) => issue.code)

/* -- the workshops-shaped fixture ------------------------------------------ */

/**
 * B's exact case: the manifest and descriptor shell are the
 * scaffold's (key example.workshops, provides carrying the commerce
 * exposure per the A08-fix F-03 ruling), and the commands,
 * contributions, `workflows[]` and `tools[]` are B05-fix-2's frozen
 * workshops 0.2.2 declarations verbatim (read from the fixture copy
 * of B's release descriptor, never retyped). The entry binds one
 * tool per declared command, as the bootstrap entry contract
 * requires; the tools' canned executes are the fixture's own.
 */
const buildWorkshopsShapedPackage = (): { dir: string; descriptor: ExtensionDescriptorV1 } => {
  const key = 'example.workshops'
  const scaffold = scaffoldExtensionFiles({ key })
  const file = (path: string): string => {
    const found = scaffold.find((entry) => entry.path === path)
    if (!found) throw new Error(`scaffold is missing ${path}`)
    return found.contents
  }
  const bDescriptor = readFixtureDescriptor('example.workshops-0.2.2.descriptor.json')

  const manifest = {
    ...(JSON.parse(file('manifest.json')) as ExtensionManifest),
    provides: ['payments.checkout.one_time'],
  } as ExtensionManifest

  const descriptor = {
    ...(JSON.parse(file('descriptor.json')) as ExtensionDescriptorV1),
    manifest,
    // B's nine commands verbatim: the contributions reference
    // booking.settings.update / booking.manage, so a reduced command
    // set would fail the descriptor's own cross-reference checks —
    // the fixture keeps the whole declared surface, as B froze it.
    commands: clone(bDescriptor.commands),
    contributions: clone(bDescriptor.contributions),
    workflows: clone(bDescriptor.workflows),
    tools: clone(bDescriptor.tools),
  } as unknown as ExtensionDescriptorV1

  // One entry tool per declared command (the bootstrap entry
  // contract: every declared command bound, resolved by name). The
  // permission is the command's own first grant; booking.schedule
  // declares no grants and binds by name with a declared grant.
  const entryTools = (bDescriptor.commands as unknown as { id: string; grants: string[] }[])
    .map(
      (command) => `    defineExtensionTool({
      manifest: {
        name: '${command.id}',
        version: 1,
        input: { probe: 'string' },
        output: { status: 'string' },
        permission: '${command.grants[0] ?? 'booking.reserve'}',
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

  const dir = makeTmpDir('workshops-shaped')
  writeFiles(dir, [
    { path: 'package.json', contents: file('package.json') },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'descriptor.json', contents: `${JSON.stringify(descriptor, null, 2)}\n` },
    { path: 'src/index.mjs', contents: entry },
  ])
  return { dir, descriptor }
}

/* -- the packed kit carries the amendment ----------------------------------- */

describe('A03-fix-3 packed SDK carries the A08-fix descriptor amendment', () => {
  it('validates a workshops-shaped descriptor with workflows[]/tools[] through the packed CLI', () => {
    const { dir } = buildWorkshopsShapedPackage()
    const result = runCli(['validate', dir])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('valid: example.workshops')
  })

  it('simulates the amended descriptor end to end — no validate-descriptor hard stop', () => {
    const { dir } = buildWorkshopsShapedPackage()
    const result = runCli(['simulate', dir])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('PASS validate-descriptor')
    expect(result.stdout).toContain('PASS entry-contract')
    expect(result.stdout).toContain('9 command(s) bound')
    expect(result.stdout).toContain('PASS dispatch:booking.availability')
    expect(result.stdout).toContain('PASS dispatch:booking.reserve')
    expect(result.stdout).toContain('PASS dispatch:booking.reschedule')
    expect(result.stdout).toContain('simulation: ok')
  })

  it("validates B05-fix-2's four frozen release descriptors in the packed kit", () => {
    for (const name of [
      'example.reading-guide-0.1.2.descriptor.json',
      'example.reading-guide-0.2.2.descriptor.json',
      'example.workshops-0.1.2.descriptor.json',
      'example.workshops-0.2.2.descriptor.json',
    ]) {
      const path = join(fixturesDir, name)
      const result = runCli(['validate', path])
      expect(result.status, `${name}: ${result.stderr}`).toBe(0)
      expect(result.stdout).toContain('valid descriptor:')
      const validation = packed.validateExtensionDescriptorV1(readFixtureDescriptor(name))
      expect(validation.ok, `${name}: ${JSON.stringify(validation.issues)}`).toBe(true)
    }
  })

  it('ships the amended schemas in the packed bundle, identical to the source contract', () => {
    const descriptorSchema = packed.DESCRIPTOR_SCHEMA_V1 as {
      properties: Record<string, { items?: { $ref?: string } }>
    }
    expect(descriptorSchema.properties.workflows?.items?.$ref).toBe('workflow-binding.schema.json')
    expect(descriptorSchema.properties.tools?.items?.$ref).toBe('tool-declaration.schema.json')
    expect(JSON.parse(JSON.stringify(packed.DESCRIPTOR_SCHEMA_V1))).toEqual(
      JSON.parse(JSON.stringify(DESCRIPTOR_SCHEMA_V1)),
    )
    expect(JSON.parse(JSON.stringify(packed.WORKFLOW_BINDING_SCHEMA_V1))).toEqual(
      JSON.parse(JSON.stringify(WORKFLOW_BINDING_SCHEMA_V1)),
    )
    expect(JSON.parse(JSON.stringify(packed.TOOL_DECLARATION_SCHEMA_V1))).toEqual(
      JSON.parse(JSON.stringify(TOOL_DECLARATION_SCHEMA_V1)),
    )
  })
})

/* -- the amendment's checks hold in the packed validators ------------------- */

describe('A03-fix-3 packed validators enforce the amendment grammar and cross-references', () => {
  const amended = (): ExtensionDescriptorV1 => buildWorkshopsShapedPackage().descriptor

  it("rejects B04's old multi-segment binding ID with descriptor.invalid_id", () => {
    const descriptor = amended()
    const workflows = clone(descriptor.workflows) as unknown as { id: string }[]
    workflows[0]!.id = 'example.workshops.workflow.registration-reminder'
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, workflows })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.invalid_id')
  })

  it('rejects a tools[] entry dispatching through an undeclared command', () => {
    const descriptor = amended()
    const tools = clone(descriptor.tools) as unknown as { command: string }[]
    tools[0]!.command = 'booking.undeclared'
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, tools })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.undeclared_command')
  })

  it('rejects a workflow binding whose grants are not declared', () => {
    const descriptor = amended()
    const workflows = clone(descriptor.workflows) as unknown as { grants: string[] }[]
    workflows[0]!.grants = ['booking.undeclared']
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, workflows })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.undeclared_grant')
  })

  it("rejects a tool whose permission is not among its dispatch command's grants", () => {
    const descriptor = amended()
    const tools = clone(descriptor.tools) as unknown as { command: string }[]
    // Narrow booking.availability's grants to nothing: the
    // availability tool's permission (booking.reserve) is then no
    // longer among its dispatch command's grants — the cross-check
    // must bite with the frozen code.
    const commands = clone(descriptor.commands) as unknown as { id: string; grants: string[] }[]
    commands.find((command) => command.id === 'booking.availability')!.grants = []
    const result = packed.validateExtensionDescriptorV1({ ...descriptor, commands, tools })
    expect(result.ok).toBe(false)
    expect(issueCodes(result)).toContain('descriptor.undeclared_grant')
  })

  it('still rejects unknown fields — top level, inside a binding, inside a tool', () => {
    const descriptor = amended()

    const topLevel = packed.validateExtensionDescriptorV1({ ...descriptor, workflowz: [] })
    expect(topLevel.ok).toBe(false)
    expect(issueCodes(topLevel)).toContain('descriptor.malformed')

    const workflows = clone(descriptor.workflows) as unknown as Record<string, unknown>[]
    workflows[0]!.bogus = true
    const inBinding = packed.validateExtensionDescriptorV1({ ...descriptor, workflows })
    expect(inBinding.ok).toBe(false)
    expect(issueCodes(inBinding)).toContain('descriptor.malformed')

    const tools = clone(descriptor.tools) as unknown as Record<string, unknown>[]
    tools[0]!.bogus = true
    const inTool = packed.validateExtensionDescriptorV1({ ...descriptor, tools })
    expect(inTool.ok).toBe(false)
    expect(issueCodes(inTool)).toContain('descriptor.malformed')
  })

  it('still rejects an unknown top-level field through the packed CLI', () => {
    const { dir, descriptor } = buildWorkshopsShapedPackage()
    writeFiles(dir, [
      {
        path: 'descriptor.json',
        contents: `${JSON.stringify({ ...descriptor, workflowz: [] }, null, 2)}\n`,
      },
    ])
    const result = runCli(['validate', join(dir, 'descriptor.json')])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('descriptor.malformed')
  })
})

/* -- pre-amendment packages are unaffected ---------------------------------- */

describe('A03-fix-3 pre-amendment packages are unaffected', () => {
  it('keeps the scaffold flow byte-stable: the packed digest is unchanged', () => {
    const dir = makeTmpDir('scaffold')
    writeFiles(dir, scaffoldExtensionFiles({ key: 'example.word-counter' }))
    const result = runCli(['pack', dir])
    expect(result.status, result.stderr).toBe(0)
    const inventory = JSON.parse(
      readFileSync(join(dir, 'example.word-counter-0.1.0.repkg.inventory.json'), 'utf8'),
    ) as { archiveDigest: string }
    // The A03 example plugin's recorded digest (handoff/A/A03
    // inventory), re-pinned at A03-fix and A03-fix-2: the scaffold is
    // a pre-amendment package (no workflows[]/tools[]), and the
    // re-issued kit must pack it to the identical digest.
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
