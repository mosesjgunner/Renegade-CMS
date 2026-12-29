/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A11 — release-candidate evidence at the route and
// discovery level: the frozen reference consumer (an old consumer,
// built against SDK 0.1.0 / protocol 1) keeps working unchanged, and
// a package that requires a newer SDK is refused — a new SDK release
// must never upgrade an installed package, or the host's pin,
// silently (A01 compatibility policy §4, workbook A11 acceptance).
//
// The reference consumer is `example.word-counter` 0.1.0, the A03
// authoring kit's example, staged from the same pair the A10 smoke
// used (tests/fixtures/a10-standins/, descriptor digest
// sha256:5a3a1256…, publisher dev-local-publisher). It is an A-side
// package — Agent B has never been identified and no B05 output
// exists — and it is labelled a reference consumer, not a B05
// package, everywhere it appears.
//
// The "next-SDK" variant is the SAME archive with a descriptor whose
// only change is versions.sdkRange "^0.1.0" → "^0.2.0": a legitimate
// package for a future SDK 0.2.0 host, staged against this 0.1.0
// host. Harness pattern copied from extensions-packages-a10: the
// REAL route handler and record store over an in-memory Payload
// mock; the package runtime is NOT mocked.
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import {
  HOST_SDK_VERSION_V1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import {
  discoverStagedPackages,
  sharedPackageRuntime,
} from '../../src/modules/extensions/package-runtime'

const pools = new Map<string, any[]>()

const matchesWhere = (doc: any, where: any): boolean => {
  if (!where) return true
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    if (condition && typeof condition === 'object' && 'equals' in condition)
      return String(doc[field]) === String(condition.equals)
    return true
  })
}

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner', isGlobalOwner: true } })),
  find: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  }),
  findByID: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  }),
  create: vi.fn(async (args: any) => {
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  }),
  update: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    const index = pool.findIndex((doc) => String(doc.id) === String(args.id))
    if (index >= 0) {
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    }
    return { id: args.id, ...args.data }
  }),
  delete: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    pools.set(
      args.collection,
      pool.filter((doc) => !matchesWhere(doc, args.where)),
    )
    return { docs: [] }
  }),
}

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({
  getPayload: vi.fn(async () => mockPayload),
}))

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const REPO_ROOT = join(__dirname, '..', '..')
const FIXTURE_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'a10-standins', 'example.word-counter')
const ARCHIVE_NAME = 'example.word-counter-0.1.0.repkg'
const REFERENCE_DIGEST = 'sha256:5a3a125689ba97c65bcaff28efe1e91415200e4cd4483d52944869589a2b0476'

describe('EXTENSION-PRO A11 — SDK pin and reference consumer', () => {
  let root: string
  let nextStagingDir: string
  let referenceDescriptor: ExtensionDescriptorV1
  let nextSdkDescriptor: ExtensionDescriptorV1

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a11-release-'))
    referenceDescriptor = JSON.parse(await readFile(join(FIXTURE_DIR, 'descriptor.json'), 'utf8'))
    nextSdkDescriptor = {
      ...referenceDescriptor,
      versions: { ...referenceDescriptor.versions, sdkRange: '^0.2.0' },
    }

    // Shared-runtime staging: the reference consumer only, unchanged.
    const stagingDir = join(root, 'staging')
    const goodDir = join(stagingDir, 'example.word-counter')
    await mkdir(goodDir, { recursive: true })
    await copyFile(join(FIXTURE_DIR, 'descriptor.json'), join(goodDir, 'descriptor.json'))
    await copyFile(join(FIXTURE_DIR, ARCHIVE_NAME), join(goodDir, ARCHIVE_NAME))

    // Separate staging area for the next-SDK variant, scanned through
    // discoverStagedPackages directly so its refusal cannot disturb
    // the shared runtime's installed reference consumer.
    nextStagingDir = join(root, 'staging-next')
    const nextDir = join(nextStagingDir, 'example.word-counter')
    await mkdir(nextDir, { recursive: true })
    await writeFile(join(nextDir, 'descriptor.json'), JSON.stringify(nextSdkDescriptor, null, 2))
    await copyFile(join(FIXTURE_DIR, ARCHIVE_NAME), join(nextDir, ARCHIVE_NAME))

    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = join(root, 'runtime')
    process.env.RENEGADE_EXTENSION_PUBLISHERS = 'dev-local-publisher'
  }, 60_000)

  afterAll(async () => {
    await sharedPackageRuntime()?.shutdown()
    delete process.env.RENEGADE_EXTENSION_STAGING_DIR
    delete process.env.RENEGADE_EXTENSION_RUNTIME_DIR
    delete process.env.RENEGADE_EXTENSION_PUBLISHERS
    await rm(root, { recursive: true, force: true })
  })

  it('pins the host SDK at 0.1.0, in the contract constant and the SDK package alike', async () => {
    const sdkPackage = JSON.parse(
      await readFile(join(REPO_ROOT, 'packages', 'extension-sdk', 'package.json'), 'utf8'),
    )
    expect(HOST_SDK_VERSION_V1).toBe('0.1.0')
    expect(sdkPackage.version).toBe(HOST_SDK_VERSION_V1)
  })

  it('keeps the product version consistent across package.json, the lockfile and the runtime defaults', async () => {
    const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
    const lock = JSON.parse(await readFile(join(REPO_ROOT, 'package-lock.json'), 'utf8'))
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages[''].version).toBe(pkg.version)
    const configSource = await readFile(
      join(REPO_ROOT, 'src', 'modules', 'core', 'config.ts'),
      'utf8',
    )
    const tasksSource = await readFile(
      join(REPO_ROOT, 'src', 'modules', 'operations', 'tasks.ts'),
      'utf8',
    )
    expect(configSource).toContain(`'${pkg.version}-dev'`)
    expect(tasksSource).toContain(`'${pkg.version}-dev'`)
  })

  it('validates the reference descriptor and rejects the next-SDK descriptor with the frozen code', () => {
    expect(referenceDescriptor.publisher.digest).toBe(REFERENCE_DIGEST)
    expect(referenceDescriptor.versions.sdkRange).toBe('^0.1.0')
    expect(validateExtensionDescriptorV1(referenceDescriptor).ok).toBe(true)

    const rejected = validateExtensionDescriptorV1(nextSdkDescriptor)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok)
      expect(rejected.issues.map((issue) => issue.code)).toContain(
        'descriptor.unsupported_sdk_range',
      )
  })

  it('discovers, installs, enables and invokes the reference consumer unchanged', async () => {
    const list = await post({ action: 'extensions.list' })
    expect(list.status).toBe(200)
    const { extensions } = await list.json()
    const record = extensions.find((entry: any) => entry.key === 'example.word-counter')
    expect(record).toBeDefined()
    expect(record.source).toBe('trusted-package')

    const install = await post({ action: 'extensions.install', key: 'example.word-counter' })
    expect(install.status).toBe(200)
    const enable = await post({ action: 'extensions.enable', key: 'example.word-counter' })
    expect(enable.status).toBe(200)
    expect((await enable.json()).extension.state).toBe('enabled')

    const counted = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.word-counter',
      command: 'word-counter.count',
      siteId: 'site-a',
      body: { text: 'one two three four' },
    })
    expect(counted.status).toBe(200)
    const countedBody = await counted.json()
    expect(countedBody.status).toBe('accepted')
    expect(countedBody.result.words).toBe(4)
  }, 60_000)

  it('refuses the next-SDK package at discovery — no silent upgrade, no installable entry', () => {
    const discovery = discoverStagedPackages({
      stagingDir: nextStagingDir,
      runtimeDir: join(root, 'runtime-next'),
      pinnedPublishers: ['dev-local-publisher'],
    })
    expect(discovery.packages).toHaveLength(0)
    expect(discovery.diagnostics).toHaveLength(1)
    expect(discovery.diagnostics[0].plugin).toBe('example.word-counter')
    expect(discovery.diagnostics[0].message).toContain('descriptor.unsupported_sdk_range')
  })

  it('leaves the installed reference consumer enabled and answering after the refusal', async () => {
    const counted = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.word-counter',
      command: 'word-counter.count',
      siteId: 'site-a',
      body: { text: 'still pinned still working' },
    })
    expect(counted.status).toBe(200)
    const countedBody = await counted.json()
    expect(countedBody.status).toBe('accepted')
    expect(countedBody.result.words).toBe(4)

    const list = await post({ action: 'extensions.list' })
    const { extensions } = await list.json()
    const record = extensions.find((entry: any) => entry.key === 'example.word-counter')
    expect(record.state).toBe('enabled')
  }, 60_000)
})
