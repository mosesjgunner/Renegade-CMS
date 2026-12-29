/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A06: the Extension Center over the real admin route.
//
// Harness: the same mock-Payload pattern as extensions-lifecycle /
// integrations-admin-api — the REAL route handler, the REAL lifecycle
// service and record store, the REAL module adapter and apply job.
// Two seams are fixture-backed, and only those:
//  - '@/modules/payload-domains' returns registrations whose collection
//    slugs are the REAL registry manifests' slugs (fields stubbed empty,
//    so dependency edges derive empty here; the edge truth over real
//    registrations is proven by the A05 suite). This seam exists because
//    the real registrar graph imports Payload runtime exports the mock
//    does not provide.
//  - the presentation theme modules return a small fixed theme set;
//    the real theme discovery is exercised by the browser spec against
//    the built server.
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'

const pools = new Map<string, any[]>()

const matchesWhere = (doc: any, where: any): boolean => {
  if (!where) return true
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    if (condition && typeof condition === 'object' && 'equals' in condition)
      return String(doc[field]) === String(condition.equals)
    if (condition && typeof condition === 'object' && 'in' in condition)
      return (condition.in as unknown[]).map(String).includes(String(doc[field]))
    return true
  })
}

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner' } })),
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

vi.mock('@/modules/payload-domains', async () => {
  const { OPTIONAL_MODULES } = await import('../../src/modules/module-registry')
  return {
    registeredPayloadDomains: () => ({
      collections: OPTIONAL_MODULES.flatMap((entry) =>
        entry.collections.map((slug) => ({ slug, fields: [] })),
      ),
      globals: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.globals ?? []).map((slug) => ({ slug, fields: [] })),
      ),
      tasks: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.tasks ?? []).map((slug) => ({ slug, fields: [] })),
      ),
    }),
  }
})

vi.mock('@/modules/presentation/packages', () => ({
  discoverThemes: async () => [
    {
      directory: 'broken-theme',
      compatible: false,
      error: 'Asset integrity mismatch. Reinstall the package.',
    },
    {
      directory: 'good-theme',
      compatible: true,
      digest: 'sha256:good',
      package: {
        id: 'good',
        version: '2.0.0',
        label: 'Good Theme',
        renderer: 'neutral-starter',
        renegade: '^1.0.0',
        tokens: {},
        assets: [],
        migrations: [],
      },
    },
  ],
}))

vi.mock('@/modules/presentation/registry', () => ({
  themes: {
    'neutral-starter': {
      id: 'neutral-starter',
      label: 'Neutral starter',
      version: '1.0.0',
      renegade: '^1.0.0',
      integrity: { source: 'bundled', release: 'test-release' },
    },
  },
}))

vi.mock('@/modules/presentation/contracts', () => ({
  RENEGADE_PRESENTATION_VERSION: '1.1.0',
}))

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const centerList = async () => {
  const res = await post({ action: 'center.list' })
  return { res, body: await res.json() }
}

const asOperator = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } } as any)
const asSiteAdmin = () =>
  mockPayload.auth.mockResolvedValue({
    user: { id: 'admin-2', role: 'administrator', authorizedSiteIds: ['site-1'] },
  } as any)
const asSubscriber = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'user-1', role: 'subscriber' } } as any)

describe('A06 Extension Center — unified catalog from the real registries', () => {
  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
    pools.set('merchant-connections', [
      {
        id: 'm1',
        site: 'site-1',
        providerKey: 'stripe',
        label: 'Stripe',
        status: 'active',
        credentialReference: 'vault://do-not-leak-this-reference',
      },
    ])
  })

  it('lists modules, extensions, connectors and themes with truthful fields', async () => {
    const { res, body } = await centerList()
    expect(res.status).toBe(200)
    expect(body.canOperate).toBe(true)

    const modules = body.items.filter((item: any) => item.kind === 'module')
    expect(modules.map((item: any) => item.key)).toContain('newsletter')
    const newsletter = modules.find((item: any) => item.key === 'newsletter')
    // RENEGADE_MODULES=all in the test env: requested == registered.
    expect(newsletter.effectiveState).toBe('registered')
    expect(newsletter.drift).toBe(false)

    const extensions = body.items.filter((item: any) => item.kind === 'extension')
    expect(extensions.map((item: any) => item.key)).toEqual(
      expect.arrayContaining([
        'example.health-check',
        'email.development',
        'storage.local-filesystem',
      ]),
    )
    const email = extensions.find((item: any) => item.key === 'email.development')
    expect(email.source).toBe('local-deployment')
    expect(email.candidateVersion).toBe('1.0.0')
    expect(email.grantDiff.entries).toEqual([
      expect.objectContaining({ permission: 'connections.manage', state: 'not-reviewed' }),
    ])
    expect(email.budget.concurrency).toBe(2)

    const connectors = body.items.filter((item: any) => item.kind === 'connector')
    const stripe = connectors.find((item: any) => item.providerKey === 'stripe')
    expect(stripe.hasVaultReference).toBe(true)
    expect(JSON.stringify(body)).not.toContain('vault://do-not-leak-this-reference')

    const themes = body.items.filter((item: any) => item.kind === 'theme')
    expect(themes.map((item: any) => item.key)).toEqual(
      expect.arrayContaining(['neutral-starter', 'theme-package:broken-theme']),
    )
    const broken = themes.find((item: any) => item.key === 'theme-package:broken-theme')
    expect(broken.compatible).toBe(false)
    expect(broken.error).toContain('integrity')

    expect(body.grantCatalogue.map((entry: any) => entry.key)).toContain('extensions.lifecycle')
    expect(body.deploymentPolicy).toContain('connections.manage')
    expect(body.modulePlan.restartRequired).toBe(false)
  })
})

describe('A06 Extension Center — server-side authority per role', () => {
  beforeEach(() => {
    pools.clear()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('site admin can read the center but every deployment mutation is denied server-side with reason and recovery', async () => {
    asSiteAdmin()
    const { res, body } = await centerList()
    expect(res.status).toBe(200)
    expect(body.canOperate).toBe(false)

    for (const action of [
      { action: 'extensions.review', key: 'email.development', approved: ['connections.manage'] },
      { action: 'extensions.install', key: 'example.health-check' },
      { action: 'extensions.enable', key: 'example.health-check' },
      { action: 'extensions.uninstall', key: 'example.health-check' },
      { action: 'center.modules.apply', modules: 'newsletter' },
    ]) {
      const denied = await post(action)
      expect(denied.status, action.action).toBe(403)
      const denial = await denied.json()
      expect(denial.error, action.action).toContain('operator-only')
      expect(denial.reason, action.action).toContain('deployment-scoped')
      expect(denial.recovery, action.action).toContain('global owner')
    }

    // The denial is audited, and nothing was installed by the attempts.
    const audit = pools.get('integration-audit-events') ?? []
    expect(audit.some((doc) => doc.outcome === 'denied')).toBe(true)
    const list = await post({ action: 'extensions.list' })
    const example = (await list.json()).extensions.find(
      (item: any) => item.key === 'example.health-check',
    )
    expect(example.state).toBe('compatible')
  })

  it('unauthorized users are refused the center and every mutation', async () => {
    asSubscriber()
    expect((await post({ action: 'center.list' })).status).toBe(403)
    expect((await post({ action: 'extensions.install', key: 'example.health-check' })).status).toBe(
      403,
    )
    expect((await post({ action: 'center.modules.plan', modules: 'newsletter' })).status).toBe(403)
  })
})

describe('A06 Extension Center — lifecycle flows through the center', () => {
  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('grant diff → recorded review → staged install → enable, with audit history and state after refresh', async () => {
    // Install before review: refused by the lifecycle, nothing granted.
    const early = await post({ action: 'extensions.install', key: 'email.development' })
    expect((await early.json()).extension.state).toBe('incompatible')

    const reviewed = await post({
      action: 'extensions.review',
      key: 'email.development',
      approved: ['connections.manage'],
    })
    expect((await reviewed.json()).extension.grantedPermissions).toEqual(['connections.manage'])

    const installed = await post({ action: 'extensions.install', key: 'email.development' })
    expect((await installed.json()).extension.state).toBe('installed')

    const enabled = await post({ action: 'extensions.enable', key: 'email.development' })
    expect((await enabled.json()).extension.state).toBe('enabled')

    // State after refresh: a fresh center.list rebuilds the service from
    // the store and still reports the truth, including the audit trail.
    const { body } = await centerList()
    const email = body.items.find(
      (item: any) => item.kind === 'extension' && item.key === 'email.development',
    )
    expect(email.state).toBe('enabled')
    expect(email.currentVersion).toBe('1.0.0')
    expect(email.grantDiff.allGranted).toBe(true)
    expect(email.audit.map((entry: any) => entry.action)).toEqual(
      expect.arrayContaining(['extension.reviewed', 'extension.installed', 'extension.enabled']),
    )
  })

  it('configure validates against the manifest schema, persists, and disable deletes nothing', async () => {
    await post({
      action: 'extensions.review',
      key: 'storage.local-filesystem',
      approved: ['connections.manage'],
    })
    await post({ action: 'extensions.install', key: 'storage.local-filesystem' })
    await post({ action: 'extensions.enable', key: 'storage.local-filesystem' })

    const configured = await post({
      action: 'extensions.configure',
      key: 'storage.local-filesystem',
      config: { root: '/srv/files', public: false },
    })
    expect(configured.status).toBe(200)

    const disabled = await post({ action: 'extensions.disable', key: 'storage.local-filesystem' })
    expect((await disabled.json()).extension.state).toBe('disabled')

    // The record — the extension's data — is still in the store, config intact.
    const stored = (pools.get('extension-records') ?? []).find(
      (doc) => doc.key === 'storage.local-filesystem',
    )
    expect(stored).toBeTruthy()
    expect(stored.config).toEqual({ root: '/srv/files', public: false })
    expect(stored.installedVersion).toBe('1.0.0')

    const { body } = await centerList()
    const item = body.items.find(
      (entry: any) => entry.kind === 'extension' && entry.key === 'storage.local-filesystem',
    )
    expect(item.state).toBe('disabled')
    expect(item.config).toEqual({ root: '/srv/files', public: false })
    expect(item.capabilities).toEqual([])
  })

  it('configure rejects a config the manifest schema forbids, with reason and recovery', async () => {
    // example.health-check declares additionalProperties: false.
    const res = await post({
      action: 'extensions.configure',
      key: 'example.health-check',
      config: { bogus: 1 },
    })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.reason).toContain('bogus')
    expect(body.recovery).toContain('config schema')
  })

  it('export stamps the record; uninstall choices are checked against the manifest policy', async () => {
    await post({ action: 'extensions.install', key: 'example.health-check' })

    const exported = await post({ action: 'extensions.export', key: 'example.health-check' })
    expect(exported.status).toBe(200)
    const bundle = (await exported.json()).export
    expect(bundle.format).toBe('renegade-extension-export')
    expect(bundle.key).toBe('example.health-check')

    // The example's policy is retain: asking for delete is refused with
    // a reason and a recovery, and the extension survives the attempt.
    const wrongMode = await post({
      action: 'extensions.uninstall',
      key: 'example.health-check',
      mode: 'delete',
      confirmDelete: true,
    })
    expect(wrongMode.status).toBe(422)
    const wrongBody = await wrongMode.json()
    expect(wrongBody.reason).toContain('retain')
    expect(wrongBody.recovery).toContain('retain')
    expect(
      (pools.get('extension-records') ?? []).some((doc) => doc.key === 'example.health-check'),
    ).toBe(true)

    const removed = await post({ action: 'extensions.uninstall', key: 'example.health-check' })
    expect(removed.status).toBe(200)
    expect((await removed.json()).requiredAction).toBe('retain')
  })

  it('rollback of a local deployment is blocked with a reason and a recovery', async () => {
    const res = await post({ action: 'extensions.rollback', key: 'example.health-check' })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.reason).toContain('previous release pointer')
    expect(body.recovery).toContain('Redeploy')
  })
})

describe('A06 Extension Center — native module profiles', () => {
  const originalProfileFile = process.env.RENEGADE_MODULE_PROFILE_FILE

  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
    delete process.env.RENEGADE_MODULE_PROFILE_FILE
  })

  afterAll(() => {
    if (originalProfileFile === undefined) delete process.env.RENEGADE_MODULE_PROFILE_FILE
    else process.env.RENEGADE_MODULE_PROFILE_FILE = originalProfileFile
  })

  it('plans a profile change against the registry', async () => {
    const res = await post({ action: 'center.modules.plan', modules: 'newsletter' })
    expect(res.status).toBe(200)
    const body = await res.json()
    const newsletter = body.plan.modules.find((entry: any) => entry.id === 'newsletter')
    expect(newsletter.requestedState).toBe('enabled')
    expect(body.export).toContain('RENEGADE_MODULES=')
  })

  it('exports a profile config and refuses unknown module ids', async () => {
    const ok = await post({ action: 'center.modules.export', modules: 'newsletter,forms' })
    expect(ok.status).toBe(200)
    expect((await ok.json()).export).toContain('"version": 1')
    const bad = await post({ action: 'center.modules.export', modules: 'bogus-module' })
    expect(bad.status).toBe(422)
    expect((await bad.json()).reason).toContain('bogus-module')
  })

  it('apply is blocked with reason and recovery when no profile file is configured', async () => {
    const res = await post({ action: 'center.modules.apply', modules: 'newsletter' })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.reason).toContain('RENEGADE_MODULE_PROFILE_FILE')
    expect(body.recovery).toContain('modules:profile')
  })

  it('apply writes the managed profile through the A05 job, and rollback restores the previous one', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'a06-profile-'))
    const profilePath = path.join(dir, 'module-profile.json')
    process.env.RENEGADE_MODULE_PROFILE_FILE = profilePath

    const applied = await post({ action: 'center.modules.apply', modules: 'newsletter' })
    expect(applied.status).toBe(200)
    const record = (await applied.json()).record
    expect(record.status).toBe('applied')
    expect(record.after).toEqual(['newsletter'])
    const written = JSON.parse(await readFile(profilePath, 'utf8'))
    expect(written.modules).toEqual(['newsletter'])

    const appliedSecond = await post({ action: 'center.modules.apply', modules: 'forms' })
    expect(appliedSecond.status).toBe(200)

    const rolledBack = await post({ action: 'center.modules.rollback' })
    expect(rolledBack.status).toBe(200)
    const restoredBody = await rolledBack.json()
    expect(restoredBody.restored.modules).toEqual(['newsletter'])

    // The staged profile is what center.list now reports as requested:
    // newsletter is requested but not registered in this process (the
    // running profile is the test env's), so the Center shows drift.
    const { body } = await centerList()
    const newsletter = body.items.find(
      (item: any) => item.kind === 'module' && item.key === 'newsletter',
    )
    expect(newsletter.requestedState).toBe('enabled')
    expect(body.modulePlan.profileFileConfigured).toBe(true)
  })
})
