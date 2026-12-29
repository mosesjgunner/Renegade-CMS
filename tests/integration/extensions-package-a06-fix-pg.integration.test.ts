/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A06-fix — F-07 against REAL PostgreSQL: the same
// staged-upgrade sequence as the route suite, composed the way the
// route composes it per request (createExtensionLifecycleService +
// PackageRuntime.registerInto + hydrate) but over the REAL
// PayloadExtensionRecordStore on a migrations-built database, so the
// candidate review and the previous-release stash are proven to
// survive as rows — an in-memory store would hide a mapping break in
// exactly the two fields this pass adds.
//
// Requires a disposable, migrations-built database; the suite is
// skipped unless A06FIX_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A06FIX_PG_URL=postgresql://postgres@127.0.0.1:54347/a06fix_release_acceptance \
//   DATABASE_URL=$A06FIX_PG_URL npx vitest run tests/integration/extensions-package-a06-fix-pg.integration.test.ts
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import {
  extensionManifestDigest,
  type ExtensionLifecycleService,
} from '../../src/modules/extensions/lifecycle'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import {
  PackageRuntime,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'

const pgUrl = process.env.A06FIX_PG_URL
const PUBLISHER = 'test-publisher'
const KEY = 'example.ledger'

const manifestFor = (version: string): ExtensionManifest =>
  ({
    key: KEY,
    name: 'Ledger',
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: ['content.read'],
    configSchema: {
      version: 1,
      jsonSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { memo: { type: 'string' } },
      },
    },
    migrations: { owner: KEY, versions: [] },
    failureMode: 'degraded',
    dataOwner: KEY,
    exportOwner: KEY,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'one supervised worker',
      peak: 'one supervised worker',
      separateWorker: true,
      externalProvider: false,
      concurrency: 4,
      degradedMode: 'unavailable',
    },
  }) as ExtensionManifest

const entryFor = (manifest: ExtensionManifest) => `
import { readFile, writeFile } from 'node:fs/promises'
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name, version: 1, input: {}, output: {}, permission,
      dataSensitivity: 'member', rateLimit: '600/min', idempotency: 'supported',
      approval: 'never', timeoutMs: 30000, audit: 'required', rollback: 'none',
    },
    execute,
  })

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.ledger.read', 'content.read', async () => {
      let note = null
      try {
        note = await readFile('note.txt', 'utf8')
      } catch {
        note = null
      }
      return { release: '${manifest.version}', note }
    }),
    tool('example.ledger.write', 'content.read', async (input) => {
      await writeFile('note.txt', String(input.note ?? ''), 'utf8')
      return { release: '${manifest.version}', note: String(input.note ?? '') }
    }),
  ],
})
export const manifest = extension.manifest
`

const stagePair = async (stagingDir: string, version: string) => {
  const manifest = manifestFor(version)
  const dir = join(stagingDir, KEY)
  await mkdir(dir, { recursive: true })
  const files = [
    {
      path: 'package.json',
      contents: `${JSON.stringify({ name: 'example-ledger', version, private: true, type: 'module' }, null, 2)}\n`,
    },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'src/index.ts', contents: entryFor(manifest) },
  ]
  const archive = createExtensionArchive(manifest as never, files)
  await rm(join(dir, `${KEY}-0.1.0.repkg`), { force: true })
  await rm(join(dir, `${KEY}-0.2.0.repkg`), { force: true })
  await writeFile(join(dir, `${KEY}-${version}.repkg`), serializeExtensionArchive(archive))
  const descriptor: ExtensionDescriptorV1 = {
    kind: 'renegade.extension-descriptor',
    protocol: 1,
    plugin: KEY,
    versions: {
      release: version,
      contract: 1,
      sdkRange: '^0.1.0',
      coreRange: '^0.1.0',
      schemaRange: '^1.0.0',
      dataRevision: 1,
    },
    family: 'module',
    publisher: { keyId: PUBLISHER, digest: archive.integrity.archive },
    manifest,
    commands: [
      { id: 'ledger.read', kind: 'read', grants: [], idempotency: 'none' },
      { id: 'ledger.write', kind: 'command', grants: ['content.read'], idempotency: 'required' },
    ],
    contributions: [],
    propMigrations: [],
  } as ExtensionDescriptorV1
  await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(descriptor, null, 2)}\n`)
  return manifest
}

describe.skipIf(!pgUrl)('A06-fix PostgreSQL — staged upgrade over the real record store', () => {
  let payload: Payload
  let root: string
  let stagingDir: string
  let runtime: PackageRuntime
  let manifestP: ExtensionManifest
  let manifestP1: ExtensionManifest

  /** One request's composition: fresh service, register, hydrate. */
  const openService = async (): Promise<ExtensionLifecycleService> => {
    const service = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    runtime.registerInto(service)
    await service.hydrate()
    return service
  }

  const storedRecord = async () =>
    (await new PayloadExtensionRecordStore(payload).loadAll()).find(
      (record) => record.manifest.key === KEY,
    )

  const invoke = async (
    service: ExtensionLifecycleService,
    command: string,
    body: Record<string, unknown> = {},
    key?: string,
  ) => {
    const gateway = new ExtensionActionGateway({ service, runtime })
    return gateway.invoke({
      plugin: KEY,
      action: command,
      site: 'site-a',
      actor: { id: 'operator-1', grants: ['content.read'] },
      body,
      ...(key ? { key } : {}),
    })
  }

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A06FIX_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })
    root = await mkdtemp(join(tmpdir(), 'a06fix-pg-'))
    stagingDir = join(root, 'staging')
    manifestP = await stagePair(stagingDir, '0.1.0')
    manifestP1 = manifestFor('0.2.0')
    const policy: ExtensionDeploymentPolicy = {
      stagingDir,
      runtimeDir: join(root, 'runtime'),
      pinnedPublishers: [PUBLISHER],
    }
    runtime = new PackageRuntime(policy)
    await new PayloadExtensionRecordStore(payload).remove(KEY).catch(() => undefined)
  }, 180_000)

  afterAll(async () => {
    await runtime?.shutdown()
    await new PayloadExtensionRecordStore(payload).remove(KEY).catch(() => undefined)
    if (root) await rm(root, { recursive: true, force: true })
  }, 60_000)

  it('installs P, records data in the worker and config on the record', async () => {
    const service = await openService()
    service.reviewPermissions(KEY, ['content.read'], 'operator-1')
    service.install(KEY)
    const enabled = await service.enable(KEY)
    expect(enabled.state).toBe('enabled')
    await service.flushPersistence()

    const written = await invoke(service, 'ledger.write', { note: 'alpha' }, 'pg-write-alpha')
    expect(written.status).toBe('accepted')
    const read = await invoke(service, 'ledger.read')
    expect(read.result).toEqual({ release: '0.1.0', note: 'alpha' })

    service.configure(KEY, { memo: 'keep-me' })
    await service.flushPersistence()
    const stored = await storedRecord()
    expect(stored?.installedVersion).toBe('0.1.0')
    expect(stored?.config).toEqual({ memo: 'keep-me' })
  }, 120_000)

  it('staging P+1, the upgrade refuses before review and disable→enable never bricks', async () => {
    await stagePair(stagingDir, '0.2.0')
    const service = await openService()
    const record = service.records().find((entry) => entry.manifest.key === KEY)!
    expect(record.state).toBe('enabled')
    expect(record.manifest.version).toBe('0.1.0')
    expect(record.updatedVersion).toBe('0.2.0')
    expect(record.candidateDigest).toBe(extensionManifestDigest(manifestP1))

    let activations = 0
    const refused = await service.upgradeStagedCandidate(KEY, async () => {
      activations += 1
      return runtime.stageAndActivate(KEY)
    })
    expect(activations).toBe(0)
    expect(refused.diagnostics.join(' ')).toContain('permission not reviewed: content.read')
    expect((await runtime.pointers(KEY)).previous).toBeNull()

    const disabled = await service.disable(KEY)
    expect(disabled.state).toBe('disabled')
    await service.flushPersistence()
    const reopened = await openService()
    const enabled = await reopened.enable(KEY)
    expect(enabled.state).toBe('enabled')
    const read = await invoke(reopened, 'ledger.read')
    expect(read.result).toEqual({ release: '0.1.0', note: 'alpha' })
  }, 120_000)

  it('the candidate review persists as a row; the upgrade then promotes P+1 on the same data', async () => {
    const service = await openService()
    service.reviewPermissions(KEY, ['content.read'], 'operator-1')
    await service.flushPersistence()

    // The review is a database fact, bound to the staged digest, and
    // the installed release's binding is a separate fact beside it.
    const stored = await storedRecord()
    expect(stored?.candidateReview?.digest).toBe(extensionManifestDigest(manifestP1))
    expect(stored?.candidateReview?.permissionsReviewed).toEqual(['content.read'])
    expect(stored?.approvedDigest).toBe(extensionManifestDigest(manifestP))
    expect(stored?.state).toBe('enabled')

    const upgraded = await service.upgradeStagedCandidate(KEY, () => runtime.stageAndActivate(KEY))
    expect(upgraded.installedVersion).toBe('0.2.0')
    expect(upgraded.approvedDigest).toBe(extensionManifestDigest(manifestP1))
    expect(upgraded.previousRelease?.manifest.version).toBe('0.1.0')
    await service.flushPersistence()

    const pointers = await runtime.pointers(KEY)
    expect(pointers.current?.release).toBe('0.2.0')
    expect(pointers.previous?.release).toBe('0.1.0')

    const reopened = await openService()
    const record = reopened.records().find((entry) => entry.manifest.key === KEY)!
    expect(record.state).toBe('enabled')
    expect(record.config).toEqual({ memo: 'keep-me' })
    const read = await invoke(reopened, 'ledger.read')
    expect(read.result).toEqual({ release: '0.2.0', note: null })
    const written = await invoke(reopened, 'ledger.write', { note: 'beta' }, 'pg-write-beta')
    expect(written.status).toBe('accepted')
  }, 120_000)

  it('rollback restores P on the same data, with the stash persisted for the return trip', async () => {
    const service = await openService()
    const pointer = await runtime.rollback(KEY)
    expect(pointer.release).toBe('0.1.0')
    const rolled = await service.notePackageRollback(KEY, pointer.release)
    expect(rolled.installedVersion).toBe('0.1.0')
    expect(rolled.manifest.version).toBe('0.1.0')
    expect(rolled.approvedDigest).toBe(extensionManifestDigest(manifestP))
    await service.flushPersistence()

    const stored = await storedRecord()
    expect(stored?.previousRelease?.manifest.version).toBe('0.2.0')
    expect(stored?.config).toEqual({ memo: 'keep-me' })

    const reopened = await openService()
    const read = await invoke(reopened, 'ledger.read')
    expect(read.result).toEqual({ release: '0.1.0', note: 'alpha' })

    const disabled = await reopened.disable(KEY)
    expect(disabled.state).toBe('disabled')
    await reopened.flushPersistence()
    const cycled = await openService()
    const enabled = await cycled.enable(KEY)
    expect(enabled.state).toBe('enabled')
    const reread = await invoke(cycled, 'ledger.read')
    expect(reread.result).toEqual({ release: '0.1.0', note: 'alpha' })
  }, 120_000)
})
