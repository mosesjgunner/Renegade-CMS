import { describe, expect, it } from 'vitest'

import { AgentToolRuntime } from '../../src/modules/extensions/agent-runtime'
import type { ExtensionManifest, ToolManifest } from '../../src/modules/extensions/contracts'
import { ExtensionLifecycleService } from '../../src/modules/extensions/lifecycle'
import { defineExtension, extensionTestEnvironment } from '../../src/modules/extensions/sdk'
import { PACKAGE_CORE_VERSION, PACKAGE_SCHEMA_VERSION } from '../../src/modules/packages/contracts'

const manifest = (
  key: `${string}.${string}`,
  overrides: Partial<ExtensionManifest> = {},
): ExtensionManifest => ({
  key,
  version: '1.0.0',
  family: 'module',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides: [],
  requires: [],
  permissions: [],
  configSchema: { version: 1, jsonSchema: {} },
  migrations: { owner: key, versions: [] },
  failureMode: 'degraded',
  dataOwner: key,
  exportOwner: key,
  retention: 'module-owned',
  uninstall: 'retain',
  budget: {
    baseline: 'none',
    peak: 'none',
    separateWorker: false,
    externalProvider: false,
    concurrency: 1,
    degradedMode: 'unavailable',
  },
  ...overrides,
})

const echoTool: {
  manifest: ToolManifest
  execute: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
} = {
  manifest: {
    name: 'fixture.echo',
    version: 1,
    input: { text: 'string' },
    output: { echoed: 'string' },
    permission: 'tools.echo',
    dataSensitivity: 'public',
    rateLimit: '60/min',
    idempotency: 'none',
    approval: 'never',
    timeoutMs: 5000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async (input) => ({ echoed: String(input.text ?? '') }),
}

describe('defineExtension validation (RC4-12 #75)', () => {
  it('backfills the contract version for a valid manifest', () => {
    const definition = defineExtension({ manifest: manifest('example.valid') })
    expect(definition.manifest.contractVersion).toBe(1)
  })

  it('throws with the validator issues for an invalid version', () => {
    expect(() =>
      defineExtension({ manifest: manifest('example.bad', { version: 'not-semver' }) }),
    ).toThrow(/Invalid extension manifest/)
    expect(() =>
      defineExtension({ manifest: manifest('example.bad', { version: 'not-semver' }) }),
    ).toThrow(/invalid extension version/)
  })

  it('throws for an invalid compatibility range', () => {
    expect(() =>
      defineExtension({ manifest: manifest('example.bad', { compatibleCore: 'banana' }) }),
    ).toThrow(/invalid compatibleCore range/)
  })
})

describe('extensionTestEnvironment (RC4-12 #75)', () => {
  it('derives versions from the package contract constants', () => {
    const environment = extensionTestEnvironment()
    expect(environment.coreVersion).toBe(PACKAGE_CORE_VERSION)
    expect(environment.schemaVersion).toBe(PACKAGE_SCHEMA_VERSION)
  })
})

describe('extension tool registration (RC4-12 #75)', () => {
  const setup = async () => {
    const runtime = new AgentToolRuntime({})
    const lifecycle = new ExtensionLifecycleService({
      coreVersion: PACKAGE_CORE_VERSION,
      schemaVersion: PACKAGE_SCHEMA_VERSION,
      grantedPermissions: ['fixture.access'],
      now: () => '2026-08-29T00:00:00.000Z',
    })
    lifecycle.attachToolRuntime(runtime)
    const definition = defineExtension({
      manifest: manifest('example.tools', { permissions: ['fixture.access'] }),
      tools: [echoTool],
    })
    lifecycle.discover({
      manifest: definition.manifest,
      source: 'local-deployment',
      trusted: true,
      tools: definition.tools,
    })
    lifecycle.reviewPermissions('example.tools', ['fixture.access'])
    lifecycle.install('example.tools')
    return { runtime, lifecycle }
  }
  const run = { id: 'run-1', agentId: 'agent-1', status: 'running' as const, toolCalls: [] }

  it('registers tools on enable so they are callable through the runtime', async () => {
    const { runtime, lifecycle } = await setup()
    expect(runtime.hasTool('fixture.echo')).toBe(false)
    expect((await lifecycle.enable('example.tools')).state).toBe('enabled')
    expect(runtime.hasTool('fixture.echo')).toBe(true)
    const result = await runtime.invoke(run, 'fixture.echo', { text: 'hello' }, ['tools.echo'])
    expect(result.run.status).toBe('completed')
    expect(result.run.toolCalls.at(-1)?.output).toEqual({ echoed: 'hello' })
  })

  it('unregisters tools on disable so later calls are denied', async () => {
    const { runtime, lifecycle } = await setup()
    await lifecycle.enable('example.tools')
    await lifecycle.disable('example.tools')
    expect(runtime.hasTool('fixture.echo')).toBe(false)
    const result = await runtime.invoke(run, 'fixture.echo', { text: 'hello' }, ['tools.echo'])
    expect(result.run.status).toBe('denied')
    expect(result.run.toolCalls.at(-1)?.status).toBe('denied')
  })

  it('unregisters tools on uninstall', async () => {
    const { runtime, lifecycle } = await setup()
    await lifecycle.enable('example.tools')
    await lifecycle.uninstall('example.tools')
    expect(runtime.hasTool('fixture.echo')).toBe(false)
  })
})
