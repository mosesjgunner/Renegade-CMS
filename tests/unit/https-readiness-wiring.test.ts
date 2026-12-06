import { describe, expect, it } from 'vitest'

import type { DnsProbe, TlsProbe } from '../../src/modules/operations/https-diagnosis'
import type { InstallationReadiness } from '../../src/modules/operations/installation'
import {
  buildHttpsTaskCheck,
  buildSetupTaskChecks,
  evaluateSetupTasksWithHttps,
  parseExpectedPublicAddresses,
  type SetupProviderStatus,
} from '../../src/modules/operations/task-readiness'

const now = new Date('2026-11-19T12:00:00.000Z')
const HOST = 'cms.example.test'
const ORIGIN = `https://${HOST}`

const dnsOk: DnsProbe = async () => ({ ok: true, a: ['203.0.113.10'], aaaa: [] })
const tlsOk: TlsProbe = async () => ({ ok: true })

const httpsConfig = {
  publicOrigin: ORIGIN,
  expectedAddresses: ['203.0.113.10'],
  proxy: { proxyMode: 'direct' as const, trustedProxyHops: 1 },
}

describe('parseExpectedPublicAddresses', () => {
  it('parses a comma/space separated list and drops blanks', () => {
    expect(parseExpectedPublicAddresses('203.0.113.10, 2001:db8::10 192.0.2.1')).toEqual([
      '203.0.113.10',
      '2001:db8::10',
      '192.0.2.1',
    ])
    expect(parseExpectedPublicAddresses(undefined)).toEqual([])
    expect(parseExpectedPublicAddresses(' , ')).toEqual([])
  })
})

describe('buildHttpsTaskCheck', () => {
  it('reports an honest not-run (never a pass) when no expected addresses are configured', async () => {
    const check = await buildHttpsTaskCheck(
      { ...httpsConfig, expectedAddresses: [] },
      { dnsProbe: dnsOk, tlsProbe: tlsOk },
      now,
    )
    expect(check.taskId).toBe('setup.https')
    expect(check.outcome).toBe('not-run')
    expect(check.reason).toContain('EXPECTED_PUBLIC_ADDRESSES')
    expect(check.diagnostics).toMatchObject({ expectedAddressesConfigured: false })
  })

  it('reports not-run when no HTTPS configuration is supplied at all', async () => {
    const check = await buildHttpsTaskCheck(undefined, { dnsProbe: dnsOk, tlsProbe: tlsOk }, now)
    expect(check.outcome).toBe('not-run')
  })

  it('surfaces a diagnosed DNS mismatch as a blocking fail check', async () => {
    const check = await buildHttpsTaskCheck(
      httpsConfig,
      {
        dnsProbe: async () => ({ ok: true, a: ['192.0.2.99'], aaaa: [] }),
        tlsProbe: tlsOk,
      },
      now,
    )
    expect(check.outcome).toBe('fail')
    expect(check.reason).toContain('do not include this host')
    expect(check.diagnostics?.codes).toContain('DNS_ADDRESS_MISMATCH')
  })

  it('surfaces a wrong-origin configuration as a blocking fail check', async () => {
    const check = await buildHttpsTaskCheck(
      { ...httpsConfig, publicOrigin: 'http://cms.example.test' },
      { dnsProbe: dnsOk, tlsProbe: tlsOk },
      now,
    )
    expect(check.outcome).toBe('fail')
    expect(check.diagnostics?.codes).toContain('ORIGIN_INVALID')
  })

  it('passes only when the diagnosis is ready', async () => {
    const check = await buildHttpsTaskCheck(httpsConfig, { dnsProbe: dnsOk, tlsProbe: tlsOk }, now)
    expect(check.outcome).toBe('pass')
  })
})

describe('setup task evaluation with the HTTPS check wired in', () => {
  const readiness: InstallationReadiness = {
    ready: true,
    database: 'connected',
    migrationState: 'applied',
    appliedMigrations: 10,
    totalMigrations: 10,
    pendingMigrations: [],
    installationState: 'complete',
  }
  const providers: Record<string, SetupProviderStatus> = {
    database: {
      name: 'PostgreSQL Database',
      type: 'required',
      status: 'validated',
      message: 'Connected and operational',
    },
    storage: {
      name: 'Media Storage',
      type: 'required',
      status: 'validated',
      message: 'Local media storage directory verified.',
    },
  }
  const byId = (tasks: Awaited<ReturnType<typeof evaluateSetupTasksWithHttps>>) =>
    Object.fromEntries(tasks.map((task) => [task.taskId, task]))

  it('evaluates a diagnosed HTTPS failure as a failed setup.https task', async () => {
    const tasks = byId(
      await evaluateSetupTasksWithHttps({
        readiness,
        providers,
        https: httpsConfig,
        httpsDeps: {
          dnsProbe: async () => ({ ok: true, a: ['192.0.2.99'], aaaa: [] }),
          tlsProbe: tlsOk,
        },
        now,
      }),
    )
    expect(tasks['setup.https'].state).toBe('failed')
    expect(tasks['setup.https'].reason).toContain('do not include this host')
  })

  it('leaves setup.https not-started (not verified) when expected addresses are unconfigured', async () => {
    const tasks = byId(
      await evaluateSetupTasksWithHttps({
        readiness,
        providers,
        https: { ...httpsConfig, expectedAddresses: [] },
        httpsDeps: { dnsProbe: dnsOk, tlsProbe: tlsOk },
        now,
      }),
    )
    expect(tasks['setup.https'].state).toBe('not-started')
    expect(tasks['setup.https'].reason).toContain('EXPECTED_PUBLIC_ADDRESSES')
  })

  it('verifies setup.https when the diagnosis passes', async () => {
    const tasks = byId(
      await evaluateSetupTasksWithHttps({
        readiness,
        providers,
        https: httpsConfig,
        httpsDeps: { dnsProbe: dnsOk, tlsProbe: tlsOk },
        now,
      }),
    )
    expect(tasks['setup.https'].state).toBe('verified')
  })

  it('buildSetupTaskChecks includes a supplied https check verbatim', () => {
    const checks = buildSetupTaskChecks({
      readiness,
      providers,
      httpsCheck: {
        taskId: 'setup.https',
        outcome: 'fail',
        reason: 'fixture failure',
        checkedAt: now.toISOString(),
      },
      now,
    })
    expect(checks.find((check) => check.taskId === 'setup.https')).toMatchObject({
      outcome: 'fail',
      reason: 'fixture failure',
    })
  })
})
