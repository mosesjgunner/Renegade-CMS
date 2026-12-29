/**
 * EXTENSION-PRO A08-fix — real-PostgreSQL proofs for the B06-rerun
 * repairs:
 *
 *  1. F-04: a workshops-shaped package (budget.externalProvider
 *     false, NO permissions, NO network.egress grant) whose database
 *     endpoint is bound in deployment policy reaches a REAL
 *     PostgreSQL database through the real worker bootstrap — it
 *     speaks the wire protocol itself over node:net and returns
 *     current_database() from the server.
 *  2. Items 3+4: a package's declared workflow binding runs
 *     trigger → job → action end to end on the real stores, and its
 *     declared agent tools mount in the composed runtime — the
 *     approval-always tool's run parks for approval and completes
 *     only after approveRun.
 *
 * Gated on A08FIX_PG_URL naming a *_release_acceptance database.
 * The deployment bindings arrive through RENEGADE_EXTENSION_BINDINGS,
 * exactly as a production deployment would supply them.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import {
  GRANT_CATALOGUE_V1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'
import { extensionWorkflowRunTask } from '../../src/modules/extensions/workflow-tasks'
import { createPayloadWorkflowService } from '../../src/modules/extensions/workflow-service'

const pgUrl = process.env.A08FIX_PG_URL
const PUBLISHER = 'test-publisher'
const CATALOGUE = GRANT_CATALOGUE_V1.map((entry) => entry.key)
const nonce = randomUUID().slice(0, 8)

const pg = (() => {
  if (!pgUrl) return { host: '127.0.0.1', port: 5432, database: '' }
  const url = new URL(pgUrl)
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.replace(/^\//, ''),
  }
})()

const manifestFor = (key: string, overrides: Partial<ExtensionManifest> = {}): ExtensionManifest =>
  ({
    key,
    version: '0.1.0',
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

/* ------------------------------------------------------------------ */
/* Fixture: workshops-shaped package with a wire-protocol PG client    */
/* ------------------------------------------------------------------ */

const workshopsEntry = (manifest: ExtensionManifest) => `
import { createConnection } from 'node:net'
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name,
      version: 1,
      input: {},
      output: {},
      permission,
      dataSensitivity: 'member',
      rateLimit: '600/min',
      idempotency: 'supported',
      approval: 'never',
      timeoutMs: 30000,
      audit: 'required',
      rollback: 'none',
    },
    execute,
  })

const queryDatabase = (input) =>
  new Promise((resolve, reject) => {
    const host = process.env.FIXTURE_PG_HOST
    const port = Number(process.env.FIXTURE_PG_PORT)
    if (!host || !port) {
      reject(new Error('FIXTURE_PG_* did not cross into the worker'))
      return
    }
    const socket = createConnection(port, host)
    let buffer = Buffer.alloc(0)
    let fields = []
    const rows = []
    let phase = 'startup'
    const fail = (error) => {
      socket.destroy()
      reject(error)
    }
    socket.on('error', fail)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 5) return
        const type = String.fromCharCode(buffer[0])
        const length = buffer.readInt32BE(1)
        if (buffer.length < 1 + length) return
        const body = buffer.subarray(5, 1 + length)
        buffer = buffer.subarray(1 + length)
        if (type === 'E') {
          const text = body.toString('utf8')
          fail(new Error('postgres error: ' + text))
          return
        }
        if (type === 'T') {
          const count = body.readInt16BE(0)
          let offset = 2
          fields = []
          for (let i = 0; i < count; i += 1) {
            const end = body.indexOf(0, offset)
            fields.push(body.toString('utf8', offset, end))
            offset = end + 1 + 18
          }
        }
        if (type === 'D') {
          const count = body.readInt16BE(0)
          let offset = 2
          const row = {}
          for (let i = 0; i < count; i += 1) {
            const size = body.readInt32BE(offset)
            offset += 4
            row[fields[i]] = size < 0 ? null : body.toString('utf8', offset, offset + size)
            if (size > 0) offset += size
          }
          rows.push(row)
        }
        if (type === 'Z') {
          if (phase === 'startup') {
            phase = 'query'
            const query = "SELECT current_database() AS db, 'a08fix-marker' AS marker"
            const payload = Buffer.from(query + '\\0', 'utf8')
            const frame = Buffer.alloc(5 + payload.length)
            frame[0] = 81
            frame.writeInt32BE(payload.length + 4, 1)
            payload.copy(frame, 5)
            socket.write(frame)
          } else {
            socket.end()
            resolve(rows[0] ?? {})
            return
          }
        }
      }
    })
    socket.on('connect', () => {
      const params = [
        ['user', String(input.user ?? 'postgres')],
        ['database', String(input.database ?? '')],
        ['application_name', 'a08fix-workshops-fixture'],
      ]
      let size = 8
      for (const [key, value] of params) size += key.length + 1 + value.length + 1
      size += 1
      const frame = Buffer.alloc(size)
      frame.writeInt32BE(size, 0)
      frame.writeInt32BE(196608, 4)
      let offset = 8
      for (const [key, value] of params) {
        offset += frame.write(key + '\\0', offset, 'utf8')
        offset += frame.write(value + '\\0', offset, 'utf8')
      }
      frame[offset] = 0
      socket.write(frame)
    })
  })

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [tool('db.ping', 'db.ping', async (input) => queryDatabase(input ?? {}))],
})
export const manifest = extension.manifest
`

/* ------------------------------------------------------------------ */
/* Fixture: flowtools package (bindings + agent tools)                 */
/* ------------------------------------------------------------------ */

// Package-local grants (flow.*) live in the descriptor's command
// declarations, not in manifest.permissions — manifest permissions
// are catalogue permissions subject to the deployment grant policy
// (the same shape as B's workshops: permissions: []).
const flowManifest = manifestFor('example.flowtools')

const flowEntry = `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name,
      version: 1,
      input: {},
      output: {},
      permission,
      dataSensitivity: 'member',
      rateLimit: '600/min',
      idempotency: 'supported',
      approval: 'never',
      timeoutMs: 30000,
      audit: 'required',
      rollback: 'none',
    },
    execute,
  })
const calls = { guarded: 0 }
export const extension = defineExtension({
  manifest: ${JSON.stringify(flowManifest)},
  tools: [
    tool('example.flowtools.ping', 'flow.ping', async (input) => ({ pong: true, echo: input?.note ?? null })),
    tool('example.flowtools.note', 'flow.note', async (input) => ({ noted: input?.note ?? null })),
    tool('example.flowtools.guarded', 'flow.guarded', async () => {
      calls.guarded += 1
      return { guarded: true, calls: calls.guarded }
    }),
  ],
})
export const manifest = extension.manifest
`

const flowDescriptor = (): ExtensionDescriptorV1 => ({
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: 'example.flowtools',
  versions: {
    release: '0.1.0',
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: '^0.1.0',
    schemaRange: '^1.0.0',
    dataRevision: 1,
  },
  family: 'module',
  publisher: { keyId: PUBLISHER, digest: '' },
  manifest: flowManifest,
  commands: [
    { id: 'flow.ping', kind: 'read', grants: ['flow.ping'], idempotency: 'none' },
    { id: 'flow.note', kind: 'command', grants: ['flow.note'], idempotency: 'supported' },
    { id: 'flow.guarded', kind: 'command', grants: ['flow.guarded'], idempotency: 'supported' },
  ],
  contributions: [],
  propMigrations: [],
  workflows: [
    {
      id: 'example.flowtools.ping-on-event',
      label: 'Ping on event',
      trigger: { kind: 'event', event: 'example.flowtools.ping-requested' },
      action: { kind: 'tool', tool: 'flowtools.ping' },
      grants: ['flow.ping'],
      inputFields: [{ name: 'note', type: 'text', maxLength: 200 }],
      quotaPerMinute: 60,
      timeoutMs: 5_000,
      retry: { maxAttempts: 3, backoffMs: 1_000 },
      notifyOnComplete: true,
    },
    {
      id: 'example.flowtools.guarded-on-manual',
      label: 'Guarded on manual',
      trigger: { kind: 'manual' },
      action: { kind: 'tool', tool: 'flowtools.guarded' },
      grants: ['flow.guarded'],
      inputFields: [],
      quotaPerMinute: 60,
      timeoutMs: 5_000,
      retry: { maxAttempts: 3, backoffMs: 1_000 },
      notifyOnComplete: false,
    },
  ],
  tools: [
    {
      name: 'flowtools.ping',
      version: 1,
      input: { note: 'string?' },
      output: { pong: 'string' },
      command: 'flow.ping',
      permission: 'flow.ping',
      dataSensitivity: 'member',
      rateLimit: '600/min',
      idempotency: 'none',
      approval: 'never',
      timeoutMs: 30_000,
      audit: 'required',
      rollback: 'none',
    },
    {
      name: 'flowtools.guarded',
      version: 1,
      input: {},
      output: { guarded: 'boolean' },
      command: 'flow.guarded',
      permission: 'flow.guarded',
      dataSensitivity: 'member',
      rateLimit: '600/min',
      idempotency: 'supported',
      approval: 'always',
      timeoutMs: 30_000,
      audit: 'required',
      rollback: 'none',
    },
  ],
})

/* ------------------------------------------------------------------ */

describe.skipIf(!pgUrl)('A08-fix PostgreSQL proofs', () => {
  let payload: Payload
  let root = ''
  let siteId = ''
  let memberId = ''

  const runTask = async (runId: string) =>
    (extensionWorkflowRunTask as any).handler({ input: { runId }, req: { payload } })

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A08FIX_PG_URL must name a dedicated *_release_acceptance database.')

    root = await mkdtemp(join(tmpdir(), 'extpro-a08fix-pg-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')

    // Stage the workshops-shaped package.
    const workshopsManifest = manifestFor('example.workshops')
    const workshopsArchive = createExtensionArchive(workshopsManifest, [
      {
        path: 'package.json',
        contents: '{"name":"example-workshops","version":"0.1.0","private":true,"type":"module"}\n',
      },
      { path: 'manifest.json', contents: `${JSON.stringify(workshopsManifest, null, 2)}\n` },
      { path: 'src/index.ts', contents: workshopsEntry(workshopsManifest) },
    ])
    const workshopsDescriptor: ExtensionDescriptorV1 = {
      kind: 'renegade.extension-descriptor',
      protocol: 1,
      plugin: 'example.workshops',
      versions: {
        release: '0.1.0',
        contract: 1,
        sdkRange: '^0.1.0',
        coreRange: '^0.1.0',
        schemaRange: '^1.0.0',
        dataRevision: 1,
      },
      family: 'module',
      publisher: { keyId: PUBLISHER, digest: workshopsArchive.integrity.archive },
      manifest: workshopsManifest,
      commands: [{ id: 'db.ping', kind: 'read', grants: [], idempotency: 'none' }],
      contributions: [],
      propMigrations: [],
    }
    await mkdir(join(stagingDir, 'example.workshops'), { recursive: true })
    await writeFile(
      join(stagingDir, 'example.workshops', 'example.workshops-0.1.0.repkg'),
      serializeExtensionArchive(workshopsArchive),
    )
    await writeFile(
      join(stagingDir, 'example.workshops', 'descriptor.json'),
      `${JSON.stringify(workshopsDescriptor, null, 2)}\n`,
    )

    // Stage the flowtools package.
    const flowArchive = createExtensionArchive(flowManifest, [
      {
        path: 'package.json',
        contents: '{"name":"example-flowtools","version":"0.1.0","private":true,"type":"module"}\n',
      },
      { path: 'manifest.json', contents: `${JSON.stringify(flowManifest, null, 2)}\n` },
      { path: 'src/index.ts', contents: flowEntry },
    ])
    const flowDesc = flowDescriptor()
    flowDesc.publisher.digest = flowArchive.integrity.archive
    await mkdir(join(stagingDir, 'example.flowtools'), { recursive: true })
    await writeFile(
      join(stagingDir, 'example.flowtools', 'example.flowtools-0.1.0.repkg'),
      serializeExtensionArchive(flowArchive),
    )
    await writeFile(
      join(stagingDir, 'example.flowtools', 'descriptor.json'),
      `${JSON.stringify(flowDesc, null, 2)}\n`,
    )

    // Deployment policy through the environment, as production does:
    // the workshops package's database endpoint is BOUND (with its
    // connection coordinates as binding env); flowtools gets nothing.
    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = runtimeDir
    process.env.RENEGADE_EXTENSION_PUBLISHERS = PUBLISHER
    process.env.RENEGADE_EXTENSION_BINDINGS = JSON.stringify({
      'example.workshops': {
        endpoints: [`tcp://${pg.host}:${pg.port}`],
        env: { FIXTURE_PG_HOST: pg.host, FIXTURE_PG_PORT: String(pg.port) },
      },
    })

    payload = await getPayload({ config })

    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `A08-fix Site ${nonce}`,
        slug: `a08fix-${nonce}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: [],
      } as never,
      overrideAccess: true,
    })
    siteId = String(site.id)
    const member = await payload.create({
      collection: 'members',
      data: { displayName: `A08-fix Member ${nonce}`, status: 'active' } as never,
      overrideAccess: true,
    })
    memberId = String(member.id)

    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    const runtime = sharedPackageRuntime()
    if (!runtime) throw new Error('shared package runtime unavailable')
    runtime.registerInto(lifecycle)
    await lifecycle.hydrate()
    lifecycle.reviewPermissions('example.workshops', [], 'a08fix-pg-test')
    lifecycle.reviewPermissions(
      'example.flowtools',
      ['flow.ping', 'flow.note', 'flow.guarded'],
      'a08fix-pg-test',
    )
    lifecycle.install('example.workshops')
    lifecycle.install('example.flowtools')
    // enable() refreshes the record from the store before activating;
    // the queued install writes must be durable first.
    await lifecycle.flushPersistence()
    const workshops = await lifecycle.enable('example.workshops')
    const flowtools = await lifecycle.enable('example.flowtools')
    expect(workshops.state).toBe('enabled')
    expect(flowtools.state).toBe('enabled')
    await lifecycle.flushPersistence()
  }, 300_000)

  afterAll(async () => {
    await sharedPackageRuntime()
      ?.shutdown()
      .catch(() => undefined)
    await payload?.db.destroy?.()
    if (root) await rm(root, { recursive: true, force: true })
  }, 60_000)

  it('F-04: the workshops-shaped package reaches the real database through the bootstrap', async () => {
    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    const runtime = sharedPackageRuntime()!
    runtime.registerInto(lifecycle)
    await lifecycle.hydrate()
    const record = lifecycle.records().find((entry) => entry.manifest.key === 'example.workshops')
    // The B03/B06-rerun shape, asserted so the proof cannot drift:
    // no external provider, no permissions at all — in particular no
    // network.egress catalogue grant anywhere in the picture.
    expect(record?.manifest.budget.externalProvider).toBe(false)
    expect(record?.manifest.permissions).toEqual([])
    expect(CATALOGUE).toContain('network.egress')

    const gateway = new ExtensionActionGateway({ service: lifecycle, runtime })
    const response = await gateway.invoke({
      plugin: 'example.workshops',
      action: 'db.ping',
      site: siteId,
      actor: { id: 'a08fix-pg-test', grants: [] },
      body: { user: 'postgres', database: pg.database },
    })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ db: pg.database, marker: 'a08fix-marker' })
  }, 120_000)

  it('items 3+4: a package binding runs trigger → job → action on the real stores', async () => {
    const workflows = await createPayloadWorkflowService(payload)
    const listed = workflows.listBindings()
    const ping = listed.find((entry) => entry.binding.id === 'example.flowtools.ping-on-event')
    expect(ping?.pluginState).toBe('enabled')

    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.ping-on-event',
      siteId,
      approvedGrants: ['flow.ping'],
      actorId: 'a08fix-pg-test',
    })
    const fired = await workflows.fireEvent({
      event: 'example.flowtools.ping-requested',
      siteId,
      input: { note: 'pg binding', recipientMemberId: memberId },
      idempotencyKey: `a08fix-evt-${nonce}`,
    })
    expect(fired).toHaveLength(1)
    const run = fired[0]!
    expect(run.status).toBe('queued')

    const jobs = await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'extension-workflow-run' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(jobs.docs.some((job: any) => (job.input as any)?.runId === run.id)).toBe(true)

    await runTask(run.id)

    const fresh = await createPayloadWorkflowService(payload)
    const done = await fresh.getRun(run.id)
    expect(done?.status).toBe('completed')
    expect(done?.output).toMatchObject({ pong: true, echo: 'pg binding' })
    expect(done?.activityEventId).toBeTruthy()
    expect(subscription.id).toBeTruthy()
  }, 120_000)

  it('item 4: the approval-always package tool parks, then completes after approval', async () => {
    const workflows = await createPayloadWorkflowService(payload)
    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.guarded-on-manual',
      siteId,
      approvedGrants: ['flow.guarded'],
      actorId: 'a08fix-pg-test',
    })
    const fired = await workflows.fire({
      subscriptionId: subscription.id,
      input: {},
      actorId: 'a08fix-pg-test',
      idempotencyKey: `a08fix-guarded-${nonce}`,
    })
    expect(fired.status).toBe('queued')

    // Execution reaches the approval gate first: the run parks and
    // the package worker is never invoked (the calls counter below
    // proves it — the one call is the post-approval execution).
    await runTask(fired.id)
    const parkedService = await createPayloadWorkflowService(payload)
    const parked = await parkedService.getRun(fired.id)
    expect(parked?.status).toBe('awaiting-approval')

    await workflows.approveRun(fired.id, { by: 'a08fix-pg-test' })
    await runTask(fired.id)

    const fresh = await createPayloadWorkflowService(payload)
    const done = await fresh.getRun(fired.id)
    expect(done?.status).toBe('completed')
    expect(done?.output).toMatchObject({ guarded: true, calls: 1 })
  }, 120_000)
})
