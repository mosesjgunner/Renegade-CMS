/* eslint-disable @typescript-eslint/no-explicit-any */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { beforeAll, describe, expect, it } from 'vitest'

import { AgentToolRuntime } from '@/modules/extensions/agent-runtime'
import { ExtensionLifecycleService } from '@/modules/extensions/lifecycle'
import { extensionTestEnvironment } from '@/modules/extensions/sdk'

/**
 * RC4-12 #75 — independent extension proof.
 *
 * A fixture extension that depends ONLY on the published
 * `@renegade/extension-sdk` package (installed from an `npm pack`
 * tarball into a temp dir, offline-capable because the SDK bundle has
 * zero runtime dependencies) is validated by the SDK CLI, loaded into
 * the real ExtensionLifecycleService, enabled, and its tool is called
 * through the real AgentToolRuntime. An ungranted-permission variant
 * must be refused.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const packageDir = join(repoRoot, 'packages', 'extension-sdk')

const run = (command: string, args: string[], cwd: string) =>
  spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
  })

describe('independent extension on the SDK package (RC4-12)', () => {
  let fixtureDir = ''
  let cliPath = ''
  let manifestPath = ''

  beforeAll(() => {
    // Build the SDK package (skip only when dist is already fresh).
    const distEntry = join(packageDir, 'dist', 'index.js')
    const stale =
      !existsSync(distEntry) ||
      statSync(distEntry).mtimeMs <
        Math.max(
          ...['src/index.ts', 'src/cli.ts', 'src/archive.ts', 'scripts/build.mjs'].map(
            (file) => statSync(join(packageDir, file)).mtimeMs,
          ),
        )
    if (stale) execFileSync('npm', ['run', 'build'], { cwd: packageDir, stdio: 'inherit' })

    const pack = run('npm', ['pack', '--silent'], packageDir)
    expect(pack.status).toBe(0)
    const tarball = join(packageDir, pack.stdout.trim().split('\n').at(-1)!)
    expect(existsSync(tarball)).toBe(true)

    fixtureDir = mkdtempSync(join(tmpdir(), 'rc412-fixture-extension-'))
    writeFileSync(
      join(fixtureDir, 'package.json'),
      JSON.stringify({
        name: 'fixture-extension',
        version: '1.0.0',
        type: 'module',
        private: true,
      }),
    )
    const install = run('npm', ['install', '--ignore-scripts', tarball], fixtureDir)
    expect(install.status, install.stderr).toBe(0)
    cliPath = join(fixtureDir, 'node_modules', '@renegade', 'extension-sdk', 'dist', 'cli.js')
    expect(existsSync(cliPath)).toBe(true)

    // The fixture extension: manifest + tool authored with ONLY the SDK.
    writeFileSync(
      join(fixtureDir, 'index.mjs'),
      `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

export const extension = defineExtension({
  manifest: {
    key: 'fixture.echo',
    version: '1.0.0',
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: ['tools.fixture'],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: 'fixture.echo', versions: [] },
    failureMode: 'degraded',
    dataOwner: 'fixture.echo',
    exportOwner: 'fixture.echo',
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
  },
  tools: [
    defineExtensionTool({
      manifest: {
        name: 'fixture.echo',
        version: 1,
        input: { text: 'string' },
        output: { echoed: 'string' },
        permission: 'tools.fixture',
        dataSensitivity: 'public',
        rateLimit: '60/min',
        idempotency: 'none',
        approval: 'never',
        timeoutMs: 5000,
        audit: 'required',
        rollback: 'none',
      },
      execute: async (input) => ({ echoed: String(input.text ?? '') }),
    }),
  ],
})
`,
    )
    manifestPath = join(fixtureDir, 'manifest.json')
  }, 120_000)

  it('CLI validate accepts the fixture manifest and rejects an incompatible variant', async () => {
    const fixture = await import(pathToFileURL(join(fixtureDir, 'index.mjs')).href)
    writeFileSync(manifestPath, JSON.stringify(fixture.extension.manifest, null, 2))
    const ok = run('node', [cliPath, 'validate', manifestPath], fixtureDir)
    expect(ok.status, ok.stderr).toBe(0)

    const badPath = join(fixtureDir, 'manifest-incompatible.json')
    writeFileSync(
      badPath,
      JSON.stringify({ ...fixture.extension.manifest, compatibleCore: '^99.0.0' }, null, 2),
    )
    const bad = run('node', [cliPath, 'validate', badPath], fixtureDir)
    expect(bad.status).not.toBe(0)
    expect(bad.stderr).toContain('incompatible')
  })

  it('fixture extension enables and its tool is callable through AgentToolRuntime', async () => {
    const fixture = await import(pathToFileURL(join(fixtureDir, 'index.mjs')).href)
    const environment = extensionTestEnvironment()
    const runtime = new AgentToolRuntime({})
    const lifecycle = new ExtensionLifecycleService({
      coreVersion: environment.coreVersion,
      schemaVersion: environment.schemaVersion,
      grantedPermissions: ['tools.fixture'],
      now: environment.now,
    })
    lifecycle.attachToolRuntime(runtime)
    lifecycle.discover({
      manifest: fixture.extension.manifest,
      source: 'local-deployment',
      trusted: true,
      tools: fixture.extension.tools,
    })
    lifecycle.reviewPermissions('fixture.echo', ['tools.fixture'])
    expect(lifecycle.install('fixture.echo').state).toBe('installed')
    expect((await lifecycle.enable('fixture.echo')).state).toBe('enabled')
    expect(runtime.hasTool('fixture.echo')).toBe(true)
    const result = await runtime.invoke(
      { id: 'run-fixture', agentId: 'agent-fixture', status: 'running', toolCalls: [] },
      'fixture.echo',
      { text: 'independent' },
      ['tools.fixture'],
    )
    expect(result.run.status).toBe('completed')
    expect(result.run.toolCalls.at(-1)?.output).toEqual({ echoed: 'independent' })
    await lifecycle.disable('fixture.echo')
    expect(runtime.hasTool('fixture.echo')).toBe(false)
  })

  it('scope failure: an ungranted permission refuses activation', async () => {
    const fixture = await import(pathToFileURL(join(fixtureDir, 'index.mjs')).href)
    const environment = extensionTestEnvironment()
    const lifecycle = new ExtensionLifecycleService({
      coreVersion: environment.coreVersion,
      schemaVersion: environment.schemaVersion,
      grantedPermissions: [],
      now: environment.now,
    })
    lifecycle.discover({
      manifest: fixture.extension.manifest,
      source: 'local-deployment',
      trusted: true,
      tools: fixture.extension.tools,
    })
    const record = lifecycle.install('fixture.echo')
    expect(record.state).not.toBe('installed')
    expect(record.diagnostics.join('\n')).toContain('permission denied: tools.fixture')
    expect((await lifecycle.enable('fixture.echo')).state).not.toBe('enabled')
  })
})
