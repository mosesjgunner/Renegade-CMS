/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A10 — two-package smoke, with an honesty note the
// workbook requires in plain words:
//
// The workbook says to run this smoke against "both B05 packages
// unchanged". Agent B has never been identified and no B05 output
// exists, so there are no B05 packages to run. The two packages
// below are A-side stand-ins, produced by Agent A with the A03
// authoring kit, and are labelled as stand-ins everywhere they
// appear — they are not B05 packages and not Agent B's work:
//
//  1. `example.word-counter` 0.1.0 — the A03 kit's own example
//     plugin, staged from its A03 handoff pair (descriptor digest
//     sha256:5a3a1256…, publisher dev-local-publisher). Fixture copy:
//     tests/fixtures/a10-standins/example.word-counter/.
//  2. `example.reading-time` 0.1.0 — a second, distinct package
//     authored and packed standalone by Agent A for this pass with
//     the same kit (archive digest sha256:af3a3059…, same dev
//     publisher fixture). Pair: tests/fixtures/a10-standins/
//     example.reading-time/; its source is preserved in the A10
//     handoff (handoff/A/A10/standin-reading-time/source/).
//
// The smoke itself is the real thing: both staged pairs are
// discovered from a temp staging dir under an env-configured
// deployment policy, installed and enabled through the real admin
// route, and invoked through the A04 gateway into real supervised
// worker processes — the same path a genuine B05 pair would take.
// Harness pattern copied from extensions-package-a04: the REAL
// route handler and record store over an in-memory Payload mock;
// the package runtime is NOT mocked.
import { copyFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'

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

const FIXTURES = join(__dirname, '..', 'fixtures', 'a10-standins')
const STANDINS = [
  { key: 'example.word-counter', archive: 'example.word-counter-0.1.0.repkg' },
  { key: 'example.reading-time', archive: 'example.reading-time-0.1.0.repkg' },
] as const

describe('EXTENSION-PRO A10 — two-package smoke (A-side stand-ins; B05 does not exist)', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a10-standins-'))
    const stagingDir = join(root, 'staging')
    for (const standin of STANDINS) {
      const dir = join(stagingDir, standin.key)
      await mkdir(dir, { recursive: true })
      await copyFile(join(FIXTURES, standin.key, 'descriptor.json'), join(dir, 'descriptor.json'))
      await copyFile(join(FIXTURES, standin.key, standin.archive), join(dir, standin.archive))
    }
    // Deployment policy comes from the environment only — set before
    // the first route call creates the shared runtime.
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

  it('discovers both staged stand-in packages as trusted packages', async () => {
    const res = await post({ action: 'extensions.list' })
    expect(res.status).toBe(200)
    const { extensions } = await res.json()
    for (const standin of STANDINS) {
      const record = extensions.find((entry: any) => entry.key === standin.key)
      expect(record, standin.key).toBeDefined()
      expect(record.source).toBe('trusted-package')
    }
  })

  it('installs and enables both packages through the route', async () => {
    for (const standin of STANDINS) {
      const install = await post({ action: 'extensions.install', key: standin.key })
      expect(install.status, standin.key).toBe(200)
      const enable = await post({ action: 'extensions.enable', key: standin.key })
      expect(enable.status, standin.key).toBe(200)
      expect((await enable.json()).extension.state).toBe('enabled')
    }
  }, 60_000)

  it('invokes a real command in each package worker', async () => {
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

    const text = Array.from({ length: 450 }, () => 'word').join(' ')
    const estimated = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.reading-time',
      command: 'reading-time.estimate',
      siteId: 'site-a',
      body: { text },
    })
    expect(estimated.status).toBe(200)
    const estimatedBody = await estimated.json()
    expect(estimatedBody.status).toBe('accepted')
    expect(estimatedBody.result).toEqual({ words: 450, minutes: 3 })
  }, 60_000)

  it('disabling one package fails its invokes closed and leaves the other running', async () => {
    const disabled = await post({ action: 'extensions.disable', key: 'example.word-counter' })
    expect(disabled.status).toBe(200)
    expect((await disabled.json()).extension.state).toBe('disabled')

    const refused = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.word-counter',
      command: 'word-counter.count',
      siteId: 'site-a',
      body: { text: 'one' },
    })
    expect(refused.status).toBe(503)
    expect((await refused.json()).status).toBe('unavailable')

    const stillRunning = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.reading-time',
      command: 'reading-time.estimate',
      siteId: 'site-a',
      body: { text: 'short text' },
    })
    expect(stillRunning.status).toBe(200)
    expect((await stillRunning.json()).result).toEqual({ words: 2, minutes: 1 })
  }, 60_000)
})
