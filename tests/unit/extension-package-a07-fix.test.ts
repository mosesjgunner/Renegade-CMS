import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import {
  validateExtensionDescriptorV1,
  validateRecordsFrameV1,
  type ExtensionDescriptorV1,
  type RecordsRequestFrameV1,
} from '../../src/modules/extensions/contract-v1'
import { DESCRIPTOR_SCHEMA_V1 } from '../../src/modules/extensions/contract-v1-schemas'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import {
  attachPackageRecordsChannel,
  InMemoryExtensionRecordsJournal,
  registerPackageRecordDefinitions,
  type PackageRecordsChannel,
} from '../../src/modules/extensions/package-records'
import {
  PackageRuntime,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'
import {
  ExtensionSurfaceService,
  InMemoryCustomRecordStore,
  InMemorySurfacePlacementStore,
  recordDefinition,
  type CustomRecord,
  type CustomRecordStore,
} from '../../src/modules/extensions/surfaces'

/**
 * EXTENSION-PRO A07-fix — the worker-reachable records path answering
 * B05-fix-3's failing fixture (RG record survival):
 *
 * - descriptor-declared record definitions validate against the A07
 *   registry's rules plus the descriptor's declared grants, and the
 *   JSON schema carries the additive `records` section;
 * - declared definitions materialize into the A07 registry;
 * - the records channel enforces the invoke discipline host-side:
 *   effectively-enabled gate, declared-definition gate (undeclared
 *   kinds unreachable), recorded-review ∩ actor grant intersection,
 *   plugin scope from the session, site scope from the bound
 *   context, revision fencing through the A07 store — with every
 *   outcome journaled;
 * - the centerpiece runs B's fixture shape through the REAL host:
 *   an RG-shaped package whose tools persist lists through
 *   `context.records`; worker 1 creates + publishes + reads, the
 *   worker is killed, worker 2 (a fresh process) reads the list
 *   back intact. Disable/enable and a staged upgrade preserve the
 *   records; a worker killed mid-write leaves the old revision or
 *   the new one, never a torn record; a deployment with no channel
 *   attached fails closed.
 *
 * Everything worker-facing below runs real worker processes over
 * the real bootstrap (the A04 harness pattern); nothing is
 * simulator evidence.
 */

const PUBLISHER = 'test-publisher'
const CATALOGUE = [
  'connections.manage',
  'content.read',
  'forms.submission.read',
  'extensions.review',
  'extensions.lifecycle',
  'data.export',
  'data.delete',
  'vault.reference',
  'network.egress',
]

const manifestFor = (
  key: string,
  version: string,
  overrides: Partial<ExtensionManifest> = {},
): ExtensionManifest =>
  ({
    key,
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: [],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: key, versions: [] },
    failureMode: 'degraded',
    dataOwner: key,
    exportOwner: key,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'one supervised worker',
      peak: 'burst',
      separateWorker: true,
      externalProvider: false,
      concurrency: 2,
      degradedMode: 'unavailable',
    },
    ...overrides,
  }) as ExtensionManifest

const descriptorFor = (
  manifest: ExtensionManifest,
  commands: ExtensionDescriptorV1['commands'],
  extras: Partial<ExtensionDescriptorV1> = {},
): ExtensionDescriptorV1 => ({
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: manifest.key,
  versions: {
    release: manifest.version,
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: manifest.compatibleCore,
    schemaRange: manifest.compatibleSchema,
    dataRevision: manifest.configSchema.version,
  },
  family: manifest.family,
  publisher: { keyId: PUBLISHER, digest: `sha256:${'0'.repeat(64)}` },
  manifest,
  commands,
  contributions: [],
  propMigrations: [],
  ...extras,
})

const stagePair = async (
  stagingDir: string,
  descriptor: ExtensionDescriptorV1,
  entrySource: string,
) => {
  const manifest = descriptor.manifest
  const dir = join(stagingDir, manifest.key)
  await mkdir(dir, { recursive: true })
  const files = [
    {
      path: 'package.json',
      contents: `${JSON.stringify(
        {
          name: manifest.key.replace(/\./g, '-'),
          version: manifest.version,
          private: true,
          type: 'module',
        },
        null,
        2,
      )}\n`,
    },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'src/index.ts', contents: entrySource },
  ]
  const archive = createExtensionArchive(manifest, files)
  const repkg = serializeExtensionArchive(archive)
  const bound: ExtensionDescriptorV1 = {
    ...descriptor,
    publisher: { keyId: PUBLISHER, digest: archive.integrity.archive },
  }
  await writeFile(join(dir, `${manifest.key}-${manifest.version}.repkg`), repkg)
  await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(bound, null, 2)}\n`)
  return { descriptor: bound, archiveDigest: archive.integrity.archive, dir }
}

const toolHelper = `
const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name, version: 1, input: {}, output: {}, permission,
      dataSensitivity: 'member', rateLimit: '600/min', idempotency: 'supported',
      approval: 'never', timeoutMs: 30000, audit: 'required', rollback: 'none',
    },
    execute,
  })
`

/* ------------------------------------------------------------------ */
/* The RG-shaped fixture package                                       */
/* ------------------------------------------------------------------ */

const RG = 'example.reading-guide'
const RG_WRITE = 'reading-guide.list.write'
const RG_READ = 'reading-guide.list.read'

const rgCommands: ExtensionDescriptorV1['commands'] = [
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
  { id: 'meta.pid', kind: 'read', grants: [], idempotency: 'none' },
]

const rgRecords: ExtensionDescriptorV1['records'] = [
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
  {
    name: 'event-log',
    version: 1,
    fields: [{ name: 'note', type: 'text', required: true }],
    grants: [],
    readGrants: [],
  },
]

const rgDescriptor = (version: string): ExtensionDescriptorV1 =>
  descriptorFor(manifestFor(RG, version), rgCommands, { records: rgRecords })

/**
 * The RG tools, re-shaped onto the records channel: the same
 * create/publish/read semantics B's package has (a read of a missing
 * or draft list answers `protocol.invalid`), but the records live
 * in host storage through `context.records` instead of worker
 * memory. A records refusal surfaces as the tool's own coded
 * denial, so tests can read the channel's verdict off the invoke.
 */
const rgEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

const guard = async (run) => {
  try {
    return await run()
  } catch (error) {
    return { status: 'invalid', code: error?.code ?? 'protocol.invalid' }
  }
}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.reading-guide.list.create', 'reading-guide.list.create', (input, context) =>
      guard(async () => {
        const saved = await context.records.put('reading-list', String(input.id), {
          title: input.title ?? {},
          status: 'draft',
          entries: input.entries ?? [],
        })
        return { status: 'draft', revision: saved.revision }
      }),
    ),
    tool('example.reading-guide.list.publish', 'reading-guide.list.publish', (input, context) =>
      guard(async () => {
        const existing = await context.records.get('reading-list', String(input.id))
        if (!existing) return { status: 'invalid', code: 'protocol.invalid' }
        const saved = await context.records.put(
          'reading-list',
          String(input.id),
          { ...existing.data, status: 'published' },
          { expectedRevision: existing.revision },
        )
        return { status: 'published', revision: saved.revision }
      }),
    ),
    tool('example.reading-guide.list.read', 'reading-guide.list.read', (input, context) =>
      guard(async () => {
        const found = await context.records.get('reading-list', String(input.id))
        if (!found || found.data.status !== 'published')
          return { status: 'invalid', code: 'protocol.invalid' }
        return {
          status: 'published',
          revision: found.revision,
          title: found.data.title,
          entries: found.data.entries,
        }
      }),
    ),
    tool('meta.pid', 'meta.pid', async () => ({ pid: process.pid })),
  ],
  hooks: {
    onEvent: async (message, context) => {
      await context.records.put('event-log', String(message.event), {
        note: String(message.kind),
      })
    },
  },
})
export const manifest = extension.manifest
`

const OTHER = 'example.other'
const otherDescriptor = (): ExtensionDescriptorV1 =>
  descriptorFor(
    manifestFor(OTHER, '0.1.0'),
    [{ id: 'other.peek', kind: 'read', grants: [], idempotency: 'none' }],
    {},
  )

/** A package that declares NO record definitions tries to read RG's kind. */
const otherEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.other.peek', 'other.peek', async (input, context) => {
      try {
        const found = await context.records.get('reading-list', String(input.id))
        return { status: 'accepted', found: found !== null }
      } catch (error) {
        return { status: 'invalid', code: error?.code ?? 'protocol.invalid' }
      }
    }),
  ],
})
export const manifest = extension.manifest
`

/* ------------------------------------------------------------------ */
/* Descriptor + frame validation                                       */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A07-fix — descriptor record declarations', () => {
  it('accepts the RG-shaped descriptor with record declarations', () => {
    const result = validateExtensionDescriptorV1(rgDescriptor('0.1.0'))
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('keeps pre-amendment descriptors (no records section) valid', () => {
    const descriptor = descriptorFor(manifestFor('example.plain', '0.1.0'), [])
    expect(validateExtensionDescriptorV1(descriptor).ok).toBe(true)
  })

  it('carries the records section in the descriptor JSON schema', () => {
    expect(DESCRIPTOR_SCHEMA_V1.properties).toHaveProperty('records')
  })

  const invalidCases: {
    name: string
    records: unknown
    code: string
  }[] = [
    {
      name: 'an unknown field in a declaration',
      records: [{ name: 'reading-list', version: 1, fields: [], grants: [], bogus: true }],
      code: 'descriptor.malformed',
    },
    {
      name: 'a definition name outside the grammar',
      records: [{ name: 'Reading List', version: 1, fields: [], grants: [] }],
      code: 'descriptor.invalid_id',
    },
    {
      name: 'a non-positive version',
      records: [{ name: 'reading-list', version: 0, fields: [], grants: [] }],
      code: 'descriptor.malformed',
    },
    {
      name: 'a select field without options',
      records: [
        {
          name: 'reading-list',
          version: 1,
          fields: [{ name: 'status', type: 'select' }],
          grants: [],
        },
      ],
      code: 'descriptor.malformed',
    },
    {
      name: 'a duplicated field',
      records: [
        {
          name: 'reading-list',
          version: 1,
          fields: [
            { name: 'title', type: 'text' },
            { name: 'title', type: 'json' },
          ],
          grants: [],
        },
      ],
      code: 'descriptor.conflicting',
    },
    {
      name: 'a duplicated (name, version) pair',
      records: [
        { name: 'reading-list', version: 1, fields: [], grants: [] },
        { name: 'reading-list', version: 1, fields: [], grants: [] },
      ],
      code: 'descriptor.conflicting',
    },
    {
      name: 'a grant the descriptor declares nowhere',
      records: [{ name: 'reading-list', version: 1, fields: [], grants: ['nope.nope'] }],
      code: 'descriptor.undeclared_grant',
    },
    {
      name: 'a read grant the descriptor declares nowhere',
      records: [
        { name: 'reading-list', version: 1, fields: [], grants: [], readGrants: ['nope.nope'] },
      ],
      code: 'descriptor.undeclared_grant',
    },
  ]

  for (const testCase of invalidCases) {
    it(`refuses ${testCase.name} with ${testCase.code}`, () => {
      const descriptor = descriptorFor(manifestFor(RG, '0.1.0'), rgCommands, {
        records: testCase.records as ExtensionDescriptorV1['records'],
      })
      const result = validateExtensionDescriptorV1(descriptor)
      expect(result.ok).toBe(false)
      expect(result.issues.map((entry) => entry.code)).toContain(testCase.code)
    })
  }

  it('accepts one name at two versions (versioned definitions)', () => {
    const descriptor = descriptorFor(manifestFor(RG, '0.1.0'), rgCommands, {
      records: [
        { name: 'reading-list', version: 1, fields: [], grants: [RG_WRITE] },
        {
          name: 'reading-list',
          version: 2,
          fields: [{ name: 'extra', type: 'text' }],
          grants: [RG_WRITE],
        },
      ],
    })
    expect(validateExtensionDescriptorV1(descriptor).ok).toBe(true)
  })

  it('refuses more record definitions than the frozen cap', () => {
    const records = Array.from({ length: 33 }, (_, index) => ({
      name: `kind-${index}`,
      version: 1,
      fields: [],
      grants: [],
    }))
    const descriptor = descriptorFor(manifestFor(RG, '0.1.0'), rgCommands, {
      records: records as ExtensionDescriptorV1['records'],
    })
    const result = validateExtensionDescriptorV1(descriptor)
    expect(result.ok).toBe(false)
    expect(result.issues.map((entry) => entry.code)).toContain('descriptor.oversized')
  })
})

describe('EXTENSION-PRO A07-fix — records frame validation', () => {
  const base = {
    v: 1,
    type: 'records',
    id: 'req-1',
    definition: 'reading-list',
    context: { site: 'site-red', actor: { id: 'editor-red', grants: [RG_WRITE] } },
  }

  it('accepts well-formed frames for every operation', () => {
    expect(validateRecordsFrameV1({ ...base, op: 'get', key: 'list-1' }).ok).toBe(true)
    expect(validateRecordsFrameV1({ ...base, op: 'list' }).ok).toBe(true)
    expect(
      validateRecordsFrameV1({
        ...base,
        op: 'put',
        key: 'list-1',
        data: { title: { en: 'x' } },
        expectedRevision: 0,
      }).ok,
    ).toBe(true)
    expect(validateRecordsFrameV1({ ...base, op: 'remove', key: 'list-1' }).ok).toBe(true)
    expect(
      validateRecordsFrameV1({
        ...base,
        op: 'put',
        key: 'list-1',
        data: {},
        context: { site: 'site-red', actor: null, requestId: 'evt-1' },
      }).ok,
    ).toBe(true)
  })

  it('refuses a frame that names a plugin (scope never crosses in a frame)', () => {
    const result = validateRecordsFrameV1({ ...base, op: 'get', key: 'k', plugin: OTHER })
    expect(result.ok).toBe(false)
    expect(result.issues.map((entry) => entry.code)).toContain('descriptor.malformed')
  })

  it('refuses a frame without a bound context', () => {
    const { context: _context, ...rest } = { ...base, op: 'get', key: 'k' }
    expect(validateRecordsFrameV1(rest).ok).toBe(false)
  })

  it('refuses a put without data and a list with a key', () => {
    expect(validateRecordsFrameV1({ ...base, op: 'put', key: 'k' }).ok).toBe(false)
    expect(validateRecordsFrameV1({ ...base, op: 'list', key: 'k' }).ok).toBe(false)
    expect(validateRecordsFrameV1({ ...base, op: 'delete', key: 'k' }).ok).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* Materialization into the A07 registry                               */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A07-fix — definition materialization', () => {
  it('registers declared definitions into the A07 registry', () => {
    const outcome = registerPackageRecordDefinitions(rgDescriptor('0.1.0'))
    expect(outcome.skipped).toEqual([])
    expect(outcome.registered).toContain('reading-list@1')
    expect(outcome.registered).toContain('event-log@1')
    const definition = recordDefinition(RG, 'reading-list', 1)
    expect(definition?.fields.map((field) => field.name)).toEqual(['title', 'status', 'entries'])
  })

  it('treats identical re-registration as a no-op and reports a conflicting shape', () => {
    const again = registerPackageRecordDefinitions(rgDescriptor('0.1.0'))
    expect(again.skipped).toEqual([])
    const conflicting = descriptorFor(manifestFor('example.clash', '0.1.0'), [], {
      records: [
        {
          name: 'reading-list',
          version: 1,
          fields: [{ name: 'other', type: 'text' }],
          grants: [],
        },
      ],
    })
    // Same (plugin, name, version) as RG's but a different plugin key:
    // registration is per-plugin, so this registers cleanly under its
    // own plugin — the conflict case needs RG's own key.
    expect(registerPackageRecordDefinitions(conflicting).skipped).toEqual([])
    const clash = descriptorFor(manifestFor(RG, '0.1.0'), rgCommands, {
      records: [
        {
          name: 'reading-list',
          version: 1,
          fields: [{ name: 'other', type: 'text' }],
          grants: [RG_WRITE],
        },
      ],
    })
    const outcome = registerPackageRecordDefinitions(clash)
    expect(outcome.registered).toEqual([])
    expect(outcome.skipped).toHaveLength(1)
    expect(outcome.skipped[0].message).toContain('already registered')
  })
})

/* ------------------------------------------------------------------ */
/* The channel, at service level                                       */
/* ------------------------------------------------------------------ */

type ChannelHarness = {
  service: ExtensionLifecycleService
  surfaces: ExtensionSurfaceService
  journal: InMemoryExtensionRecordsJournal
  channel: PackageRecordsChannel
  recordStore: InMemoryCustomRecordStore
}

/**
 * A channel over a real lifecycle service and the in-memory A07
 * stores — no workers. Two catalogue plugins isolate the channel's
 * recorded-review intersection: `catalogued` declares the catalogue
 * grant `content.read` as its definition's read grant but its
 * manifest never requests it (so no review can ever have granted
 * it), while `reviewed` requests it and carries a recorded review.
 */
const CATALOGUED = 'example.catalogued'
const REVIEWED = 'example.reviewed'
const catalogueDescriptorFor = (key: string, definition: string, permissions: string[]) =>
  descriptorFor(
    manifestFor(key, '0.1.0', { permissions }),
    [{ id: 'catalogued.read', kind: 'read', grants: ['content.read'], idempotency: 'none' }],
    {
      records: [
        {
          name: definition,
          version: 1,
          fields: [{ name: 'note', type: 'text', required: true }],
          grants: [],
          readGrants: ['content.read'],
        },
      ],
    },
  )

const makeChannelHarness = async (
  options: { enableRg?: boolean } = {},
): Promise<ChannelHarness> => {
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: CATALOGUE,
      grantCatalogue: CATALOGUE,
    },
    new InMemoryExtensionRecordStore(),
  )
  const rg = rgDescriptor('0.1.0')
  const other = otherDescriptor()
  const cataloguedDescriptor = catalogueDescriptorFor(CATALOGUED, 'catalogued-note', [])
  const reviewedDescriptor = catalogueDescriptorFor(REVIEWED, 'reviewed-note', ['content.read'])
  for (const descriptor of [rg, other, cataloguedDescriptor, reviewedDescriptor]) {
    service.discover({
      manifest: descriptor.manifest,
      source: 'local-deployment',
      trusted: true,
    })
    registerPackageRecordDefinitions(descriptor)
  }
  const descriptors = new Map([
    [RG, rg],
    [OTHER, other],
    [CATALOGUED, cataloguedDescriptor],
    [REVIEWED, reviewedDescriptor],
  ])
  const recordStore = new InMemoryCustomRecordStore()
  const surfaces = new ExtensionSurfaceService({
    lifecycle: service,
    descriptors: () => descriptors,
    placements: new InMemorySurfacePlacementStore(),
    records: recordStore,
  })
  const journal = new InMemoryExtensionRecordsJournal()
  // An idle runtime: the channel attach is all this harness needs of
  // it (discovery stays lazy and unused at service level).
  const runtime = new PackageRuntime({
    stagingDir: join(tmpdir(), 'a07fix-no-staging'),
    runtimeDir: join(tmpdir(), 'a07fix-no-runtime'),
    pinnedPublishers: [PUBLISHER],
  })
  const channel = attachPackageRecordsChannel(runtime, {
    service,
    surfaces,
    descriptors: () => descriptors,
    journal,
  })

  service.install(RG)
  if (options.enableRg !== false) await service.enable(RG)
  service.install(CATALOGUED)
  await service.enable(CATALOGUED)
  // The review precedes install: an unreviewed permission request
  // makes install itself land incompatible (the A02 rule).
  service.reviewPermissions(REVIEWED, ['content.read'])
  service.install(REVIEWED)
  await service.enable(REVIEWED)
  return { service, surfaces, journal, channel, recordStore }
}

const frameFor = (overrides: Record<string, unknown> = {}): RecordsRequestFrameV1 =>
  ({
    v: 1,
    type: 'records',
    id: 'req-1',
    op: 'put',
    definition: 'reading-list',
    key: 'list-1',
    data: { title: { en: 'Survival' }, status: 'draft', entries: [{ id: 'e1' }] },
    context: {
      site: 'site-red',
      actor: { id: 'editor-red', grants: [RG_WRITE, RG_READ] },
      requestId: 'inv-1',
    },
    ...overrides,
  }) as RecordsRequestFrameV1

describe('EXTENSION-PRO A07-fix — the records channel (service level)', () => {
  it('serves put/get/list/remove with revision fencing, journaling every outcome', async () => {
    const harness = await makeChannelHarness()
    const put = await harness.channel.handle(RG, frameFor())
    expect(put.ok).toBe(true)
    expect(put.record).toMatchObject({ key: 'list-1', revision: 1 })

    const stale = await harness.channel.handle(RG, frameFor({ id: 'req-2', expectedRevision: 7 }))
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('records.revision_conflict')

    const fenced = await harness.channel.handle(
      RG,
      frameFor({
        id: 'req-3',
        expectedRevision: 1,
        data: { title: { en: 'Survival' }, status: 'published', entries: [{ id: 'e1' }] },
      }),
    )
    expect(fenced.ok).toBe(true)
    expect(fenced.record?.revision).toBe(2)

    const got = await harness.channel.handle(
      RG,
      frameFor({ id: 'req-4', op: 'get', data: undefined, expectedRevision: undefined }),
    )
    expect(got.ok).toBe(true)
    expect(got.record).toMatchObject({ revision: 2, data: { status: 'published' } })

    const listed = await harness.channel.handle(
      RG,
      frameFor({ id: 'req-5', op: 'list', key: undefined, data: undefined }),
    )
    expect(listed.records?.map((record) => record.key)).toEqual(['list-1'])

    const removed = await harness.channel.handle(
      RG,
      frameFor({ id: 'req-6', op: 'remove', data: undefined }),
    )
    expect(removed).toMatchObject({ ok: true, removed: true })

    const outcomes = harness.journal.entries.map((entry) => entry.outcome)
    expect(outcomes).toEqual([
      'committed',
      'rejected',
      'committed',
      'committed',
      'committed',
      'committed',
    ])
    expect(harness.journal.entries[0]).toMatchObject({
      plugin: RG,
      site: 'site-red',
      actorId: 'editor-red',
      requestId: 'inv-1',
      definition: 'reading-list',
      op: 'put',
    })
  })

  it('refuses undeclared kinds, and hides other sites’ records', async () => {
    const harness = await makeChannelHarness()
    const undeclared = await harness.channel.handle(RG, frameFor({ definition: 'not-declared' }))
    expect(undeclared).toMatchObject({ ok: false, code: 'records.unknown_definition' })

    await harness.channel.handle(RG, frameFor())
    const blueGet = await harness.channel.handle(
      RG,
      frameFor({
        id: 'req-blue',
        op: 'get',
        data: undefined,
        context: {
          site: 'site-blue',
          actor: { id: 'editor-blue', grants: [RG_WRITE, RG_READ] },
        },
      }),
    )
    expect(blueGet).toMatchObject({ ok: true, record: null })
    const blueList = await harness.channel.handle(
      RG,
      frameFor({
        id: 'req-blue-2',
        op: 'list',
        key: undefined,
        data: undefined,
        context: {
          site: 'site-blue',
          actor: { id: 'editor-blue', grants: [RG_WRITE, RG_READ] },
        },
      }),
    )
    expect(blueList.records).toEqual([])
  })

  it('refuses another plugin’s kinds: declarations are per-plugin scope', async () => {
    const harness = await makeChannelHarness()
    harness.service.install(OTHER)
    await harness.service.enable(OTHER)
    const peek = await harness.channel.handle(
      OTHER,
      frameFor({
        op: 'get',
        data: undefined,
        context: { site: 'site-red', actor: { id: 'someone', grants: [] } },
      }),
    )
    expect(peek).toMatchObject({ ok: false, code: 'records.unknown_definition' })
  })

  it('enforces read/write grant separation and the actor intersection', async () => {
    const harness = await makeChannelHarness()
    const writeOnly = { id: 'writer', grants: [RG_WRITE] }
    const read = await harness.channel.handle(
      RG,
      frameFor({
        op: 'get',
        data: undefined,
        context: { site: 'site-red', actor: writeOnly },
      }),
    )
    expect(read).toMatchObject({ ok: false, code: 'protocol.forbidden' })
    const noGrants = await harness.channel.handle(
      RG,
      frameFor({ context: { site: 'site-red', actor: { id: 'nobody', grants: [] } } }),
    )
    expect(noGrants).toMatchObject({ ok: false, code: 'protocol.forbidden' })
    expect(harness.journal.entries.every((entry) => entry.outcome === 'refused')).toBe(true)
  })

  it('enforces the recorded-review intersection for catalogue grants', async () => {
    const harness = await makeChannelHarness()
    const get = (plugin: string, definition: string) =>
      harness.channel.handle(
        plugin,
        frameFor({
          definition,
          op: 'get',
          data: undefined,
          context: {
            site: 'site-red',
            actor: { id: 'reader', grants: ['content.read'] },
          },
        }),
      )
    // The actor holds the grant, but the plugin's manifest never
    // requested it, so no recorded review grants it to the plugin:
    // the channel's intersection refuses. (The lifecycle layer never
    // sees this case — the plugin is enabled and stays enabled,
    // because it requested nothing.)
    expect(await get(CATALOGUED, 'catalogued-note')).toMatchObject({
      ok: false,
      code: 'protocol.forbidden',
    })
    expect(harness.journal.entries.at(-1)).toMatchObject({
      plugin: CATALOGUED,
      outcome: 'refused',
      code: 'protocol.forbidden',
    })
    // Requested in the manifest and covered by a recorded review:
    // the same actor, the same grant — served.
    expect(await get(REVIEWED, 'reviewed-note')).toMatchObject({ ok: true, record: null })
  })

  it('refuses a plugin that is not effectively enabled, and an unknown plugin', async () => {
    const harness = await makeChannelHarness({ enableRg: false })
    const installed = await harness.channel.handle(RG, frameFor())
    expect(installed).toMatchObject({ ok: false, code: 'protocol.unavailable' })
    const unknown = await harness.channel.handle('example.nope', frameFor())
    expect(unknown).toMatchObject({ ok: false, code: 'protocol.invalid' })
  })

  it('runs event-path operations under the plugin’s reviewed authority (actor null)', async () => {
    const harness = await makeChannelHarness()
    const put = await harness.channel.handle(
      RG,
      frameFor({
        definition: 'event-log',
        key: 'evt-1',
        data: { note: 'thing.happened' },
        context: { site: 'site-red', actor: null, requestId: 'evt-1' },
      }),
    )
    expect(put.ok).toBe(true)
    expect(harness.journal.entries.at(-1)).toMatchObject({
      actorId: `plugin:${RG}`,
      outcome: 'committed',
    })
  })

  it('answers a malformed frame with a coded refusal and journals it as refused', async () => {
    const harness = await makeChannelHarness()
    const result = await harness.channel.handle(RG, { type: 'records', op: 'put' })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('descriptor.malformed')
    expect(harness.journal.entries.at(-1)).toMatchObject({
      outcome: 'refused',
      op: 'unknown',
    })
  })

  it('surfaces store validation as a rejected outcome, not a refusal', async () => {
    const harness = await makeChannelHarness()
    const invalid = await harness.channel.handle(RG, frameFor({ data: { status: 'draft' } }))
    expect(invalid).toMatchObject({ ok: false, code: 'records.validation_failed' })
    expect(harness.journal.entries.at(-1)?.outcome).toBe('rejected')
  })
})

/* ------------------------------------------------------------------ */
/* Real workers over the real bootstrap                                */
/* ------------------------------------------------------------------ */

type WorkerHarness = {
  root: string
  runtime: PackageRuntime
  service: ExtensionLifecycleService
  gateway: ExtensionActionGateway
  surfaces: ExtensionSurfaceService
  journal: InMemoryExtensionRecordsJournal
}

const makeWorkerHarness = async (
  options: { attach?: boolean; recordStore?: CustomRecordStore } = {},
): Promise<WorkerHarness> => {
  const root = await mkdtemp(join(tmpdir(), 'a07fix-worker-'))
  const stagingDir = join(root, 'staging')
  const runtimeDir = join(root, 'runtime')
  await mkdir(stagingDir, { recursive: true })
  const rgStaged = await stagePair(
    stagingDir,
    rgDescriptor('0.1.0'),
    rgEntry(manifestFor(RG, '0.1.0')),
  )
  const otherStaged = await stagePair(
    stagingDir,
    otherDescriptor(),
    otherEntry(manifestFor(OTHER, '0.1.0')),
  )
  const policy: ExtensionDeploymentPolicy = {
    stagingDir,
    runtimeDir,
    pinnedPublishers: [PUBLISHER],
    worker: { readTimeoutMs: 5_000, commandTimeoutMs: 5_000, handshakeTimeoutMs: 10_000 },
  }
  const runtime = new PackageRuntime(policy)
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: CATALOGUE,
      grantCatalogue: CATALOGUE,
    },
    new InMemoryExtensionRecordStore(),
  )
  runtime.registerInto(service)
  const descriptors = new Map<string, ExtensionDescriptorV1>([
    [RG, rgStaged.descriptor],
    [OTHER, otherStaged.descriptor],
  ])
  for (const descriptor of descriptors.values()) registerPackageRecordDefinitions(descriptor)
  const surfaces = new ExtensionSurfaceService({
    lifecycle: service,
    descriptors: () => descriptors,
    placements: new InMemorySurfacePlacementStore(),
    records: options.recordStore ?? new InMemoryCustomRecordStore(),
  })
  const journal = new InMemoryExtensionRecordsJournal()
  if (options.attach !== false)
    attachPackageRecordsChannel(runtime, {
      service,
      surfaces,
      descriptors: () => descriptors,
      journal,
    })
  const gateway = new ExtensionActionGateway({ service, runtime })
  service.install(RG)
  await service.enable(RG)
  service.install(OTHER)
  await service.enable(OTHER)
  return { root, runtime, service, gateway, surfaces, journal }
}

const invoke = (
  harness: WorkerHarness,
  plugin: string,
  action: string,
  body: Record<string, unknown>,
  site = 'site-red',
  grants: readonly string[] = [RG_WRITE, RG_READ],
) =>
  harness.gateway.invoke({
    plugin,
    action,
    site,
    actor: { id: 'editor-red', grants: [...grants] },
    body,
  })

const LIST_BODY = {
  id: 'list-survival',
  title: { en: 'Survival' },
  entries: [{ id: 'e1', ref: 'post-a', note: '', status: 'published', titles: { en: 'Post A' } }],
}

describe('EXTENSION-PRO A07-fix — RG-shaped package over the real host (B fixture shape)', () => {
  let harness: WorkerHarness
  let firstPid = 0

  beforeAll(async () => {
    harness = await makeWorkerHarness()
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('worker 1 creates, publishes and reads a list through host records', async () => {
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.status).toBe('accepted')
    expect(created.result).toMatchObject({ status: 'draft', revision: 1 })

    const published = await invoke(harness, RG, 'reading-guide.list.publish', {
      id: 'list-survival',
    })
    expect(published.result).toMatchObject({ status: 'published', revision: 2 })

    const read = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-survival' })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
    expect((read.result as { entries: { id: string }[] }).entries.map((entry) => entry.id)).toEqual(
      ['e1'],
    )

    const pid = await invoke(harness, RG, 'meta.pid', {})
    firstPid = (pid.result as { pid: number }).pid
    expect(firstPid).toBeGreaterThan(0)
  })

  it('worker 2 — a fresh process after a kill — reads the same list back intact', async () => {
    await harness.runtime.restartWorker(RG)
    const pid = await invoke(harness, RG, 'meta.pid', {})
    expect((pid.result as { pid: number }).pid).not.toBe(firstPid)

    const read = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-survival' })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
    expect((read.result as { entries: { id: string }[] }).entries.map((entry) => entry.id)).toEqual(
      ['e1'],
    )
  })

  it('records survive a disable/enable cycle', async () => {
    await harness.service.disable(RG)
    const refused = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-survival' })
    expect(refused.status).toBe('unavailable')
    await harness.service.enable(RG)
    const read = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-survival' })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
  })

  it('records survive a staged upgrade to a new release', async () => {
    const stagingDir = join(harness.root, 'staging')
    await stagePair(stagingDir, rgDescriptor('0.2.0'), rgEntry(manifestFor(RG, '0.2.0')))
    const pointer = await harness.runtime.stageAndActivate(RG)
    expect(pointer.release).toBe('0.2.0')
    const read = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-survival' })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
    expect((read.result as { entries: { id: string }[] }).entries.map((entry) => entry.id)).toEqual(
      ['e1'],
    )
  })

  it('scopes records by site through the real channel (blue cannot see red)', async () => {
    const read = await invoke(
      harness,
      RG,
      'reading-guide.list.read',
      { id: 'list-survival' },
      'site-blue',
    )
    expect(read.result).toMatchObject({ status: 'invalid', code: 'protocol.invalid' })
  })

  it('keeps another plugin’s kinds unreachable through the real channel', async () => {
    const peek = await invoke(harness, OTHER, 'other.peek', { id: 'list-survival' }, 'site-red', [])
    expect(peek.result).toMatchObject({ status: 'invalid', code: 'records.unknown_definition' })
  })

  it('serves event-path records writes under the plugin’s own authority', async () => {
    const delivered = await harness.gateway.deliverEvent(RG, {
      v: 1,
      event: 'evt-42',
      site: 'site-red',
      kind: 'reading-guide.list.published',
      aggregate: 'list-survival',
      revision: 1,
      body: {},
    })
    expect(delivered.delivered).toBe(true)
    const record = await harness.surfaces.getRecord(RG, 'event-log', 'site-red', 'evt-42')
    expect(record?.data).toEqual({ note: 'reading-guide.list.published' })
    expect(
      harness.journal.entries.some(
        (entry) => entry.definition === 'event-log' && entry.actorId === `plugin:${RG}`,
      ),
    ).toBe(true)
  })

  it('journaled the worker’s records operations as committed', async () => {
    const committed = harness.journal.entries.filter(
      (entry) => entry.plugin === RG && entry.outcome === 'committed',
    )
    expect(committed.length).toBeGreaterThanOrEqual(4)
    // The red-site operations are journaled under site-red; the one
    // blue-scoped read is journaled under its own bound site (and
    // served a null record — scope hides existence, it does not
    // refuse the read).
    expect(committed.filter((entry) => entry.site === 'site-red').length).toBeGreaterThanOrEqual(4)
    expect(committed.some((entry) => entry.site === 'site-blue')).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* Worker death mid-write                                              */
/* ------------------------------------------------------------------ */

/** A record store whose next save blocks until the test releases it. */
class GatedRecordStore implements CustomRecordStore {
  private readonly inner = new InMemoryCustomRecordStore()
  private gate: { entered: () => void; released: Promise<void> } | null = null

  arm(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void
    let release!: () => void
    const enteredPromise = new Promise<void>((resolve) => (entered = resolve))
    const releasedPromise = new Promise<void>((resolve) => (release = resolve))
    this.gate = { entered, released: releasedPromise }
    return { entered: enteredPromise, release }
  }

  async loadAll(): Promise<readonly CustomRecord[]> {
    return this.inner.loadAll()
  }

  async save(record: CustomRecord): Promise<CustomRecord> {
    if (this.gate) {
      const gate = this.gate
      this.gate = null
      gate.entered()
      await gate.released
    }
    return this.inner.save(record)
  }

  async remove(id: string): Promise<void> {
    return this.inner.remove(id)
  }

  unavailableReason(): string | null {
    return null
  }
}

describe('EXTENSION-PRO A07-fix — worker death mid-write', () => {
  let harness: WorkerHarness
  const store = new GatedRecordStore()

  beforeAll(async () => {
    harness = await makeWorkerHarness({ recordStore: store })
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('leaves the complete new record, never a torn one, when the worker dies mid-write', async () => {
    const gate = store.arm()
    const pending = invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    // The records put is now in flight host-side (the store save is
    // blocked); kill the worker before the result can return.
    await gate.entered
    await harness.runtime.restartWorker(RG)
    gate.release()
    const response = await pending
    expect(response.status).not.toBe('accepted')

    const record = await harness.surfaces.getRecord(RG, 'reading-list', 'site-red', 'list-survival')
    expect(record).not.toBeNull()
    expect(record?.revision).toBe(1)
    expect(record?.data).toEqual({
      title: { en: 'Survival' },
      status: 'draft',
      entries: LIST_BODY.entries,
    })
  })
})

describe('EXTENSION-PRO A07-fix — no channel attached fails closed', () => {
  let harness: WorkerHarness

  beforeAll(async () => {
    harness = await makeWorkerHarness({ attach: false })
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('answers records calls with records.store_unavailable, never an empty success', async () => {
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.result).toMatchObject({
      status: 'invalid',
      code: 'records.store_unavailable',
    })
  })
})
