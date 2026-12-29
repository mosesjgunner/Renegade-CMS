import { execFile } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'
import {
  dependencyClosure,
  deriveModuleDependencies,
  exportModuleProfile,
  parseModuleProfileExport,
  planModuleProfile,
  preflightModuleProfile,
  resolveSiteModules,
} from '../../src/modules/module-adapter'
import {
  createMemoryProfileStore,
  runModuleApplyJob,
  type ModuleApplyEffects,
} from '../../src/modules/module-apply'
import {
  readModuleProfileFile,
  resolveEnabledModules,
  writeModuleProfileFile,
} from '../../src/modules/module-profile-file'
import type { ModuleId } from '../../src/modules/module-registry'

const execFileAsync = promisify(execFile)

const testEnv = {
  DATABASE_URL: 'postgresql://renegade:renegade@127.0.0.1:54329/a05_unit',
  PAYLOAD_SECRET: 'a05-unit-secret-value-0123456789abcdef',
  APP_URL: 'http://localhost:3000',
}

const fullRegistrations = () => registeredPayloadDomains(loadConfig(testEnv as never))

const okEffects = (): ModuleApplyEffects & { calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    backup: async () => {
      calls.push('backup')
      return { ref: 'backup-1' }
    },
    restart: async () => {
      calls.push('restart')
    },
    readinessProbe: async () => {
      calls.push('probe')
      return { ok: true, detail: 'ready' }
    },
  }
}

describe('A05 module adapter: dependency derivation from executable registrations', () => {
  it('derives cross-module edges from relationship fields in the composed registrations', () => {
    const { edges } = deriveModuleDependencies(fullRegistrations())
    const byFrom = new Map<string, Set<string>>()
    for (const edge of edges) {
      if (!byFrom.has(edge.from)) byFrom.set(edge.from, new Set())
      byFrom.get(edge.from)!.add(edge.to)
    }
    // Grounded in the A00/A05 static probe of this HEAD's registrations.
    expect(byFrom.get('monetization')).toContain('commerce')
    expect(byFrom.get('newsletter')).toEqual(new Set(['crm', 'forms', 'notifications']))
    expect(byFrom.get('forms')).toContain('crm')
    expect(byFrom.get('crm')).toContain('social')
  })

  it('computes a cycle-safe transitive closure', () => {
    const deps = new Map<ModuleId, Set<ModuleId>>([
      ['forms', new Set<ModuleId>(['crm'])],
      ['crm', new Set<ModuleId>(['forms', 'events'])],
      ['events', new Set<ModuleId>()],
    ])
    const closure = dependencyClosure(new Set<ModuleId>(['forms']), deps)
    expect([...closure].sort()).toEqual(['crm', 'events', 'forms'])
  })

  it('newsletter closure follows the real registration graph transitively', () => {
    const { dependencies } = deriveModuleDependencies(fullRegistrations())
    const closure = dependencyClosure(new Set<ModuleId>(['newsletter']), dependencies)
    for (const id of [
      'crm',
      'forms',
      'notifications',
      'events',
      'social',
      'media-studio',
      'sources',
    ])
      expect(closure.has(id as ModuleId)).toBe(true)
    expect(closure.has('newsletter')).toBe(true)
  })
})

describe('A05 module adapter: requested vs registered, diff, migration/restart, affected sites', () => {
  it('shows drift: newsletter requested but floor running', () => {
    const plan = planModuleProfile({
      full: fullRegistrations(),
      current: new Set(),
      requested: new Set<ModuleId>(['newsletter']),
      sites: [
        { id: 'site-a', name: 'Site A' },
        { id: 'site-b', name: 'Site B' },
      ],
    })
    const newsletter = plan.modules.find((entry) => entry.id === 'newsletter')!
    expect(newsletter.requestedState).toBe('enabled')
    expect(newsletter.registeredState).toBe('unregistered')
    expect(newsletter.effectiveState).toBe('drift')
    expect(newsletter.missingDependencies.sort()).toEqual(
      expect.arrayContaining(['crm', 'forms', 'notifications']),
    )
    expect(plan.diff.addedModules).toEqual(['newsletter'])
    expect(plan.diff.addedCollections).toHaveLength(15)
    expect(plan.diff.addedCollections).toContain('subscribers')
    expect(plan.diff.addedTasks).toHaveLength(4)
    expect(plan.restartRequired).toBe(true)
    // Tables for every module already exist: migrations cover the full
    // schema regardless of profile, so a profile change is registration
    // only and never requires a new migration.
    expect(plan.migrationRequired).toBe(false)
    expect(plan.migrationReason).toContain('registration')
    // Deployment-scoped: every site is affected by a module change.
    expect(plan.affectedSites.map((site) => site.id).sort()).toEqual(['site-a', 'site-b'])
    expect(plan.affectedSites.every((site) => site.impact === 'gains-features')).toBe(true)
  })

  it('shows no drift and no restart when requested equals the running profile', () => {
    const plan = planModuleProfile({
      full: fullRegistrations(),
      current: new Set<ModuleId>(['events']),
      requested: new Set<ModuleId>(['events']),
    })
    const events = plan.modules.find((entry) => entry.id === 'events')!
    expect(events.registeredState).toBe('registered')
    expect(events.effectiveState).toBe('registered')
    expect(plan.diff.addedModules).toEqual([])
    expect(plan.diff.removedModules).toEqual([])
    expect(plan.restartRequired).toBe(false)
  })

  it('reports fields that would be pruned when a dependency module is off', () => {
    const plan = planModuleProfile({
      full: fullRegistrations(),
      current: new Set(),
      requested: new Set<ModuleId>(['monetization']),
    })
    const monetization = plan.modules.find((entry) => entry.id === 'monetization')!
    expect(monetization.missingDependencies).toContain('commerce')
    expect(monetization.prunedFields.length).toBeGreaterThan(0)
    expect(monetization.prunedFields.every((field) => field.targets.length > 0)).toBe(true)
  })
})

describe('A05 module adapter: preflight failures', () => {
  it('fails on an unknown module id with a diagnostic, without throwing', () => {
    const plan = planModuleProfile({
      full: fullRegistrations(),
      current: new Set(),
      requestedRaw: 'events,bogus-module',
    })
    const errors = preflightModuleProfile(plan)
    expect(errors.some((entry) => entry.code === 'unknown-module')).toBe(true)
    expect(plan.requested).toEqual(['events'])
  })

  it('fails when the requested profile is missing dependency-closure members', () => {
    const plan = planModuleProfile({
      full: fullRegistrations(),
      current: new Set(),
      requested: new Set<ModuleId>(['newsletter']),
    })
    const errors = preflightModuleProfile(plan)
    expect(errors.some((entry) => entry.code === 'missing-dependencies')).toBe(true)
    const accepted = preflightModuleProfile(plan, { acceptMissingDependencies: true })
    expect(accepted.some((entry) => entry.code === 'missing-dependencies')).toBe(false)
  })

  it('fails on incompatible schema: a manifest slug missing from the composed registrations', () => {
    const full = fullRegistrations()
    const tampered = {
      ...full,
      collections: full.collections.filter((collection) => collection.slug !== 'subscribers'),
    }
    const plan = planModuleProfile({
      full: tampered as never,
      current: new Set(),
      requested: new Set<ModuleId>(['newsletter']),
    })
    const errors = preflightModuleProfile(plan)
    expect(
      errors.some(
        (entry) => entry.code === 'schema-incompatible' && entry.message.includes('subscribers'),
      ),
    ).toBe(true)
  })
})

describe('A05 site preferences: restrict-only, tenant isolation', () => {
  it('a site restriction removes a registered feature for that site only', () => {
    const result = resolveSiteModules(new Set<ModuleId>(['newsletter', 'commerce']), {
      'site-a': { restrict: ['newsletter'] },
      'site-b': {},
    })
    expect(result.sites['site-a'].effective).toEqual(['commerce'])
    expect(result.sites['site-b'].effective.sort()).toEqual(['commerce', 'newsletter'])
    expect(result.diagnostics).toEqual([])
  })

  it('a site preference cannot enable an unregistered module (no created authority)', () => {
    const result = resolveSiteModules(new Set<ModuleId>(['events']), {
      'site-a': { enable: ['social'] },
    })
    expect(result.sites['site-a'].effective).toEqual(['events'])
    expect(result.sites['site-a'].denied).toEqual([
      expect.objectContaining({
        module: 'social',
        reason: expect.stringContaining('not registered'),
      }),
    ])
  })

  it('an ordinary tenant’s restriction never leaks into a peer site', () => {
    const result = resolveSiteModules(new Set<ModuleId>(['newsletter', 'forms', 'crm']), {
      'site-a': { restrict: ['newsletter', 'forms', 'crm'] },
      'site-b': { restrict: ['forms'] },
    })
    expect(result.sites['site-a'].effective).toEqual([])
    expect(result.sites['site-b'].effective.sort()).toEqual(['crm', 'newsletter'])
  })
})

describe('A05 exportable profile config', () => {
  it('exports deterministically and round-trips', () => {
    const a = exportModuleProfile(new Set<ModuleId>(['newsletter', 'events']))
    const b = exportModuleProfile(new Set<ModuleId>(['events', 'newsletter']))
    expect(a).toBe(b)
    const parsed = JSON.parse(a) as { version: number; modules: string[]; env: string }
    expect(parsed.version).toBe(1)
    expect(parsed.modules).toEqual(['events', 'newsletter'])
    expect(parsed.env).toBe('RENEGADE_MODULES=events,newsletter')
    expect([...parseModuleProfileExport(a)].sort()).toEqual(['events', 'newsletter'])
  })

  it('rejects an unsupported export version and unknown module ids', () => {
    expect(() => parseModuleProfileExport('{"version":2,"modules":[]}')).toThrow(/version/)
    expect(() => parseModuleProfileExport('{"version":1,"modules":["nope"]}')).toThrow(
      /Unknown RENEGADE_MODULES/,
    )
  })
})

describe('A05 profile file + boot resolution', () => {
  it('round-trips a profile file and resolves it when RENEGADE_MODULES is unset', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'a05-profile-'))
    const file = path.join(dir, 'module-profile.json')
    await writeModuleProfileFile(file, {
      version: 1,
      modules: ['events'],
      updatedAt: '2026-12-26T00:00:00.000Z',
      updatedBy: 'unit-test',
    })
    expect((await readModuleProfileFile(file))?.modules).toEqual(['events'])
    expect([...resolveEnabledModules({ RENEGADE_MODULE_PROFILE_FILE: file })]).toEqual(['events'])
  })

  it('an explicit RENEGADE_MODULES wins over the profile file; no file means floor', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'a05-profile-'))
    const file = path.join(dir, 'module-profile.json')
    await writeModuleProfileFile(file, {
      version: 1,
      modules: ['events'],
      updatedAt: '2026-12-26T00:00:00.000Z',
      updatedBy: 'unit-test',
    })
    expect([
      ...resolveEnabledModules({ RENEGADE_MODULE_PROFILE_FILE: file, RENEGADE_MODULES: 'sources' }),
    ]).toEqual(['sources'])
    expect([
      ...resolveEnabledModules({ RENEGADE_MODULE_PROFILE_FILE: path.join(dir, 'absent.json') }),
    ]).toEqual([])
    expect([...resolveEnabledModules({})]).toEqual([])
  })

  it('a malformed profile file fails loud instead of silently booting floor', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'a05-profile-'))
    const file = path.join(dir, 'module-profile.json')
    await writeFile(file, '{"version":1,"modules":["bogus"]}', 'utf8')
    expect(() => resolveEnabledModules({ RENEGADE_MODULE_PROFILE_FILE: file })).toThrow(
      /Unknown RENEGADE_MODULES/,
    )
  })
})

describe('A05 operator apply job', () => {
  const baseInput = () => ({
    full: fullRegistrations(),
    actor: { id: 'operator-1', isOperator: true },
  })

  it('refuses a non-operator actor before any write', async () => {
    const store = createMemoryProfileStore(null)
    const effects = okEffects()
    const record = await runModuleApplyJob({
      ...baseInput(),
      store,
      effects,
      requestedRaw: 'events',
      actor: { id: 'site-admin-1', isOperator: false },
    })
    expect(record.status).toBe('refused')
    expect(effects.calls).toEqual([])
    expect(await store.read()).toBeNull()
  })

  it('fails preflight on missing dependencies and writes nothing', async () => {
    const store = createMemoryProfileStore(null)
    const effects = okEffects()
    const record = await runModuleApplyJob({
      ...baseInput(),
      store,
      effects,
      requestedRaw: 'newsletter',
    })
    expect(record.status).toBe('preflight-failed')
    expect(record.diagnostics.some((entry) => entry.code === 'missing-dependencies')).toBe(true)
    expect(effects.calls).toEqual([])
    expect(await store.read()).toBeNull()
  })

  it('applies an approved profile: backup, write, restart, readiness probe', async () => {
    const store = createMemoryProfileStore(null)
    const effects = okEffects()
    const record = await runModuleApplyJob({
      ...baseInput(),
      store,
      effects,
      requestedRaw: 'events',
    })
    expect(record.status).toBe('applied')
    expect(effects.calls).toEqual(['backup', 'restart', 'probe'])
    expect(record.after).toEqual(['events'])
    expect((await store.read())?.modules).toEqual(['events'])
    const journal = await store.readJournal()
    expect(journal?.status).toBe('applied')
  })

  it('rolls back when the readiness probe fails after restart', async () => {
    const store = createMemoryProfileStore({
      version: 1,
      modules: ['sources'],
      updatedAt: '2026-12-26T00:00:00.000Z',
      updatedBy: 'earlier-apply',
    })
    const effects = okEffects()
    effects.readinessProbe = async (profile) => {
      effects.calls.push('probe')
      return profile.modules.includes('events')
        ? { ok: false, detail: 'readiness timeout' }
        : { ok: true, detail: 'ready' }
    }
    const record = await runModuleApplyJob({
      ...baseInput(),
      store,
      effects,
      requestedRaw: 'events',
    })
    expect(record.status).toBe('rolled-back')
    expect((await store.read())?.modules).toEqual(['sources'])
    expect(record.steps.map((step) => step.name)).toContain('rollback')
  })

  it('rolls back when the controlled restart itself throws (unsuccessful restart)', async () => {
    const store = createMemoryProfileStore(null)
    const effects = okEffects()
    let thrown = false
    effects.restart = async () => {
      effects.calls.push('restart')
      if (!thrown) {
        thrown = true
        throw new Error('supervisor refused restart')
      }
    }
    const record = await runModuleApplyJob({
      ...baseInput(),
      store,
      effects,
      requestedRaw: 'events',
    })
    expect(record.status).toBe('rolled-back')
    expect(await store.read()).toBeNull()
  })
})

describe('A05 CLI apply path (self-host)', () => {
  it('apply writes the profile file, show reports it, unknown module is refused', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'a05-cli-'))
    const file = path.join(dir, 'module-profile.json')
    const env = {
      ...process.env,
      DATABASE_URL: testEnv.DATABASE_URL,
      PAYLOAD_SECRET: testEnv.PAYLOAD_SECRET,
      APP_URL: testEnv.APP_URL,
    }
    const run = (args: string[]) =>
      execFileAsync('npx', ['tsx', 'src/scripts/module-profile.ts', ...args], {
        cwd: path.resolve(__dirname, '../..'),
        env,
        timeout: 120_000,
      })

    const applied = await run(['apply', '--profile-file', file, '--modules', 'events'])
    expect(applied.stdout).toContain('applied')
    const written = JSON.parse(await readFile(file, 'utf8')) as { modules: string[] }
    expect(written.modules).toEqual(['events'])

    const shown = await run(['show', '--profile-file', file])
    expect(shown.stdout).toContain('events')

    await expect(
      run(['apply', '--profile-file', file, '--modules', 'bogus']),
    ).rejects.toMatchObject({
      code: 1,
    })
    const after = JSON.parse(await readFile(file, 'utf8')) as { modules: string[] }
    expect(after.modules).toEqual(['events'])
  }, 300_000)
})
