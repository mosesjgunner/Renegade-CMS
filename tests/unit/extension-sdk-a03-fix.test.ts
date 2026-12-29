import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  checkPackageEntry,
  dispatchEntryCommand,
  extensionSdkPackageDir,
  inspectEntryModule,
  materializePackageDir,
} from '../../packages/extension-sdk/src/entry-contract'
import { scaffoldExtensionFiles } from '../../packages/extension-sdk/src/kit'
import { simulateExtension } from '../../packages/extension-sdk/src/simulate'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import { defineExtension, defineExtensionTool } from '../../src/modules/extensions/sdk'

/**
 * EXTENSION-PRO A03-fix — kit/bootstrap fidelity (B06 findings F-01 /
 * F-02). The kit's validate / pack / simulate / conformance now
 * exercise the host worker bootstrap's entry contract: the entry must
 * export an extension definition, every declared command must bind
 * to a tool, and the entry must load with only the SDK materialized
 * beside it. The regression fixture is a package shaped like B05's
 * reading-guide: a manifest-only `definition` export plus handler
 * functions — 100% kit-clean before this fix, unable to enable on
 * the real host.
 */

const HOST_NO_DEFINITION = 'plugin entry does not export an extension definition'

const tmpDirs: string[] = []
const makeTmpDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `a03fix-${label}-`))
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

/* -- the B05-shaped regression fixture ---------------------------------- */

const RG_KEY = 'example.reading-guide'

const rgScaffold = scaffoldExtensionFiles({ key: RG_KEY })
const rgFile = (path: string): string => {
  const file = rgScaffold.find((entry) => entry.path === path)
  if (!file) throw new Error(`scaffold is missing ${path}`)
  return file.contents
}
const rgManifest = JSON.parse(rgFile('manifest.json')) as ExtensionManifest
const rgDescriptor = {
  ...(JSON.parse(rgFile('descriptor.json')) as ExtensionDescriptorV1),
  commands: [
    {
      id: 'reading-guide.list.create',
      kind: 'command',
      grants: ['reading-guide.list.create'],
      idempotency: 'required',
    },
    {
      id: 'reading-guide.list.read',
      kind: 'read',
      grants: ['reading-guide.list.read'],
      idempotency: 'none',
    },
  ],
  // The scaffold's contribution references its own command's grant;
  // re-point it at this fixture's read grant so the descriptor stays
  // valid as a whole.
  contributions: (JSON.parse(rgFile('descriptor.json')) as ExtensionDescriptorV1).contributions.map(
    (contribution) => ({
      ...contribution,
      requiredGrants: ['reading-guide.list.read'],
    }),
  ),
} as ExtensionDescriptorV1

/** B05's entry shape: manifest-only `definition` + handler functions. */
const rgEntrySource = `import { defineExtension } from '@renegade/extension-sdk'

export const definition = defineExtension({ manifest: ${JSON.stringify(rgManifest)} })

export const listCreate = async () => ({ ok: true })
export const listRead = async () => ({ items: [] })
`

const writeRgPackage = (): string => {
  const dir = makeTmpDir('reading-guide')
  writeFiles(dir, [
    { path: 'package.json', contents: rgFile('package.json') },
    { path: 'manifest.json', contents: rgFile('manifest.json') },
    { path: 'descriptor.json', contents: `${JSON.stringify(rgDescriptor, null, 2)}\n` },
    { path: 'src/index.mjs', contents: rgEntrySource },
  ])
  return dir
}

/** Simulates the author's own `npm install`: the SDK resolvable in-dir. */
const linkSdk = (dir: string) => {
  const link = join(dir, 'node_modules', '@renegade', 'extension-sdk')
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(extensionSdkPackageDir(), link, 'junction')
}

const materialize = (dir: string, descriptor: ExtensionDescriptorV1): string => {
  const files = [
    'package.json',
    'manifest.json',
    'src/index.mjs',
    'src/index.ts',
    'README.md',
    'tests/plugin.test.mjs',
    '.gitignore',
  ]
    .filter((path) => existsSync(join(dir, path)))
    .map((path) => ({ path, contents: readFileSync(join(dir, path), 'utf8') }))
  const target = makeTmpDir('materialized')
  materializePackageDir({ targetDir: target, files, descriptor })
  return target
}

/* -- entry contract: pure inspection ------------------------------------- */

const scaffold = scaffoldExtensionFiles({ key: 'example.word-counter' })
const scaffoldManifest = JSON.parse(
  scaffold.find((file) => file.path === 'manifest.json')!.contents,
) as ExtensionManifest
const scaffoldDescriptor = JSON.parse(
  scaffold.find((file) => file.path === 'descriptor.json')!.contents,
) as ExtensionDescriptorV1

const countTool = defineExtensionTool({
  manifest: {
    name: 'example.word-counter.count',
    version: 1,
    input: { text: 'string' },
    output: { words: 'number' },
    permission: 'word-counter.count',
    dataSensitivity: 'public',
    rateLimit: '60/min',
    idempotency: 'none',
    approval: 'never',
    timeoutMs: 5000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async (input) => ({
    words: String((input as { text?: unknown }).text ?? '')
      .split(/\s+/)
      .filter(Boolean).length,
  }),
})

describe('A03-fix entry contract inspection', () => {
  it('rejects the B05 shape: manifest-only `definition` export, zero tools', () => {
    const report = inspectEntryModule(rgDescriptor, {
      definition: defineExtension({ manifest: rgManifest }),
      listCreate: async () => ({}),
      listRead: async () => ({}),
    })
    expect(report.ok).toBe(false)
    expect(report.issues).toEqual([
      { code: 'entry.no_extension_definition', message: HOST_NO_DEFINITION },
    ])
  })

  it('rejects an entry whose tools do not cover a declared command', () => {
    const report = inspectEntryModule(scaffoldDescriptor, {
      extension: defineExtension({ manifest: scaffoldManifest, tools: [] }),
    })
    expect(report.ok).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual(['entry.command_unbound'])
    expect(report.issues[0].message).toContain('"word-counter.count"')
    expect(report.issues[0].message).toContain('protocol.unavailable')
  })

  it('accepts the scaffold shape and reports the binding', () => {
    const report = inspectEntryModule(scaffoldDescriptor, {
      extension: defineExtension({ manifest: scaffoldManifest, tools: [countTool] }),
    })
    expect(report.ok).toBe(true)
    expect(report.bindings).toEqual([
      { command: 'word-counter.count', tool: 'example.word-counter.count' },
    ])
  })

  it('binds by permission key and by final segment, as the bootstrap does', async () => {
    const definition = defineExtension({ manifest: scaffoldManifest, tools: [countTool] })
    const byPermission = await dispatchEntryCommand({
      descriptor: {
        plugin: 'example.word-counter',
        commands: [{ id: 'word-counter.count', kind: 'read', grants: [], idempotency: 'none' }],
      },
      definition,
      message: {
        id: 't-1',
        site: 'site-1',
        actor: { id: 'actor-1', grants: [] },
        action: 'word-counter.count',
        body: { text: 'one two' },
      },
    })
    expect(byPermission.status).toBe('accepted')
    if (byPermission.status === 'accepted') {
      expect(byPermission.result).toEqual({ words: 2 })
      // The bootstrap promotes scalar result fields to the top level.
      expect(byPermission.response.words).toBe(2)
    }
  })

  it('answers protocol.unavailable for an unbound command, as the worker does', async () => {
    const result = await dispatchEntryCommand({
      descriptor: scaffoldDescriptor,
      definition: defineExtension({ manifest: scaffoldManifest, tools: [] }),
      message: {
        id: 't-2',
        site: 'site-1',
        actor: { id: 'actor-1', grants: [] },
        action: 'word-counter.count',
        body: {},
      },
    })
    expect(result).toEqual({ status: 'unavailable', code: 'protocol.unavailable' })
  })
})

/* -- entry contract: on-disk packages (the regression fixture) ----------- */

describe('A03-fix entry contract on disk', () => {
  it('FAILS the B05-shaped package in its own directory, with the host diagnostic', async () => {
    const dir = writeRgPackage()
    linkSdk(dir)
    const report = await checkPackageEntry(dir, rgDescriptor)
    expect(report.ok).toBe(false)
    expect(report.issues[0]).toEqual({
      code: 'entry.no_extension_definition',
      message: HOST_NO_DEFINITION,
    })
  })

  it('FAILS the B05-shaped package in a host-shaped materialization', async () => {
    const dir = writeRgPackage()
    const staged = materialize(dir, rgDescriptor)
    const report = await checkPackageEntry(staged, rgDescriptor)
    expect(report.ok).toBe(false)
    expect(report.issues[0].message).toBe(HOST_NO_DEFINITION)
  })

  it('FAILS a package whose entry imports a module the host does not materialize (F-02 shape)', async () => {
    // A specifier installed nowhere: under vitest's module resolution
    // a real package name could still resolve from the repo's own
    // node_modules, so the in-process case uses an uninstalled name;
    // the `pg` case itself is asserted against the built CLI below,
    // which runs under plain Node exactly like the host bootstrap.
    const dir = writeRgPackage()
    writeFiles(dir, [
      {
        path: 'src/index.mjs',
        contents: `import 'a03fix-uninstalled-dependency'\nimport { defineExtension } from '@renegade/extension-sdk'\nexport const extension = defineExtension({ manifest: ${JSON.stringify(rgManifest)}, tools: [] })\n`,
      },
    ])
    const staged = materialize(dir, rgDescriptor)
    const report = await checkPackageEntry(staged, rgDescriptor)
    expect(report.ok).toBe(false)
    expect(report.issues[0].code).toBe('entry.load_failed')
    expect(report.issues[0].message).toContain('plugin entry failed to load')
    expect(report.issues[0].message).toContain('a03fix-uninstalled-dependency')
  })

  it('passes the A03 example shape: scaffold entry in a materialization, dispatch works', async () => {
    const dir = makeTmpDir('word-counter')
    writeFiles(dir, scaffold)
    const descriptor = JSON.parse(
      scaffold.find((file) => file.path === 'descriptor.json')!.contents,
    ) as ExtensionDescriptorV1
    const staged = materialize(dir, descriptor)
    const report = await checkPackageEntry(staged, descriptor)
    expect(report.ok).toBe(true)
    expect(report.bindings).toEqual([
      { command: 'word-counter.count', tool: 'example.word-counter.count' },
    ])
    const dispatched = await dispatchEntryCommand({
      descriptor,
      definition: report.definition,
      message: {
        id: 't-3',
        site: 'site-1',
        actor: { id: 'actor-1', grants: ['word-counter.count'] },
        action: 'word-counter.count',
        body: { text: 'a b c' },
      },
    })
    expect(dispatched.status).toBe('accepted')
    if (dispatched.status === 'accepted') expect(dispatched.result).toEqual({ words: 3 })
  })
})

/* -- simulator integration ------------------------------------------------ */

describe('A03-fix simulator entry steps', () => {
  it('fails the simulation for the B05 shape at the entry-contract step', async () => {
    const report = await simulateExtension({
      descriptor: rgDescriptor,
      entry: {
        module: {
          definition: defineExtension({ manifest: rgManifest }),
          listCreate: async () => ({}),
          listRead: async () => ({}),
        },
        entry: 'src/index.mjs',
      },
    })
    expect(report.ok).toBe(false)
    const step = report.steps.find((entry) => entry.name === 'entry-contract')
    expect(step?.ok).toBe(false)
    expect(step?.observed).toContain(HOST_NO_DEFINITION)
    // The host never gets further than the failed launch.
    expect(report.steps.some((entry) => entry.name === 'enable')).toBe(false)
  })

  it('fails the simulation when the entry cannot load at all', async () => {
    const report = await simulateExtension({
      descriptor: rgDescriptor,
      entry: { loadError: "plugin entry failed to load: Cannot find package 'pg'" },
    })
    expect(report.ok).toBe(false)
    expect(report.steps.find((entry) => entry.name === 'entry-contract')?.observed).toContain(
      'plugin entry failed to load',
    )
  })

  it('dispatches every declared command through its tool for a well-formed entry', async () => {
    const report = await simulateExtension({
      descriptor: scaffoldDescriptor,
      entry: {
        module: {
          extension: defineExtension({ manifest: scaffoldManifest, tools: [countTool] }),
        },
        entry: 'src/index.ts',
      },
    })
    expect(report.ok).toBe(true)
    expect(report.steps.find((entry) => entry.name === 'entry-contract')?.ok).toBe(true)
    const dispatch = report.steps.find((entry) => entry.name === 'dispatch:word-counter.count')
    expect(dispatch?.ok).toBe(true)
    expect(dispatch?.observed).toBe('accepted')
  })
})

/* -- the built CLI, end to end -------------------------------------------- */

const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'extension-sdk',
)
const cliPath = join(packageDir, 'dist', 'cli.js')

const runCli = (args: string[]): { status: number; stdout: string; stderr: string } => {
  try {
    const stdout = execFileSync('node', [cliPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return {
      status: failure.status ?? -1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    }
  }
}

describe('A03-fix built CLI', () => {
  beforeAll(() => {
    const distEntry = join(packageDir, 'dist', 'index.js')
    const newestSource = Math.max(
      ...['src/index.ts', 'src/cli.ts', 'src/entry-contract.ts', 'scripts/build.mjs'].map(
        (file) => statSync(join(packageDir, file)).mtimeMs,
      ),
    )
    if (!existsSync(distEntry) || statSync(distEntry).mtimeMs < newestSource)
      execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })
  }, 300_000)

  it('validate rejects the B05-shaped package with the host diagnostic', () => {
    const dir = writeRgPackage()
    const result = runCli(['validate', dir])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(HOST_NO_DEFINITION)
  })

  it('validate rejects the F-02 shape: entry importing pg, unbundled on the host', () => {
    const dir = writeRgPackage()
    writeFiles(dir, [
      {
        path: 'src/index.mjs',
        contents: `import 'pg'\nimport { defineExtension } from '@renegade/extension-sdk'\nexport const extension = defineExtension({ manifest: ${JSON.stringify(rgManifest)}, tools: [] })\n`,
      },
    ])
    const result = runCli(['validate', dir])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('plugin entry failed to load')
    expect(result.stderr).toContain('pg')
  })

  it('validate accepts the scaffold package', () => {
    const dir = makeTmpDir('cli-word-counter')
    writeFiles(dir, scaffold)
    const result = runCli(['validate', dir])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('valid: example.word-counter 0.1.0')
  })

  it('pack refuses the B05-shaped package', () => {
    const dir = writeRgPackage()
    const result = runCli(['pack', dir])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(HOST_NO_DEFINITION)
    expect(existsSync(join(dir, `${RG_KEY}-0.1.0.repkg`))).toBe(false)
  })

  it('pack still packs the scaffold package', () => {
    const dir = makeTmpDir('cli-pack')
    writeFiles(dir, scaffold)
    const result = runCli(['pack', dir])
    expect(result.status).toBe(0)
    expect(existsSync(join(dir, 'example.word-counter-0.1.0.repkg'))).toBe(true)
  })

  it('simulate fails the B05-shaped package and passes the scaffold, dispatch included', () => {
    const bad = runCli(['simulate', writeRgPackage()])
    expect(bad.status).toBe(1)
    expect(bad.stdout).toContain('FAIL entry-contract')
    expect(bad.stdout).toContain(HOST_NO_DEFINITION)

    const dir = makeTmpDir('cli-simulate')
    writeFiles(dir, scaffold)
    const good = runCli(['simulate', dir])
    expect(good.status).toBe(0)
    expect(good.stdout).toContain('PASS entry-contract')
    expect(good.stdout).toContain('PASS dispatch:word-counter.count')
    expect(good.stdout).toContain('simulation: ok')
  })

  it('conformance passes, including the entry-contract and dispatch cases', () => {
    const result = runCli(['conformance'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('PASS manifest-only entry export fails the entry contract')
    expect(result.stdout).toContain(
      'PASS entry binding no tool for a declared command fails the entry contract',
    )
    expect(result.stdout).toContain(
      'PASS dispatch reaches the bound tool and promotes its scalar result',
    )
    expect(result.stdout).toContain('conformance: ok')
  })
})
