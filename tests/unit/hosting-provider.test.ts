import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  HOSTING_MINIMUM_SCOPES,
  HOSTING_POLICIES,
  HOSTING_PROVIDER_KEY,
  HOSTING_SUPPLIER_SELECTION,
  LIVE_HOSTING_SUPPLIERS,
  STANDARD_INSTANCE,
  GOLDEN_IMAGE,
  createLocalHostingSinkAdapter,
  hostingPolicyById,
  hostingSupplierConnectionStatus,
} from '../../src/modules/hosting'
import { CAPABILITY_KEYS } from '../../src/modules/extensions/contracts'
import type { ConnectionRecord } from '../../src/modules/extensions/contracts'
import { runProviderConformance } from '../../src/modules/extensions/conformance'

const now = '2026-12-06T00:00:00.000Z'

const connection = (overrides: Partial<ConnectionRecord> = {}): ConnectionRecord => ({
  id: 'conn-hosting-1',
  siteId: 'site-1',
  providerKey: HOSTING_PROVIDER_KEY,
  externalAccountId: 'local-sink',
  label: 'Local hosting sink',
  status: 'active',
  encryptedSecretRef: null,
  scopes: [...HOSTING_MINIMUM_SCOPES],
  expiresAt: null,
  refreshMetadata: null,
  capabilities: [],
  lastHealthCheckAt: null,
  lastError: null,
  auditEventIds: [],
  ...overrides,
})

describe('hosting capability registration', () => {
  it('registers the hosting capability keys in the closed union', () => {
    expect(CAPABILITY_KEYS).toContain('hosting.instance.provision')
    expect(CAPABILITY_KEYS).toContain('hosting.instance.lifecycle')
  })
})

describe('hosting policy configuration', () => {
  it('defines exactly the three policies on one plane', () => {
    expect(HOSTING_POLICIES.map((policy) => policy.id)).toEqual(['lite', 'unmanaged', 'managed'])
    for (const policy of HOSTING_POLICIES) {
      expect(policy.operatorManages.length).toBeGreaterThan(0)
      expect(policy.customerManages.length).toBeGreaterThan(0)
      expect(policy.supportBoundaryRef).toBe('docs/HOSTING_OPERATIONS.md#support-boundary')
      expect(policy.supportBoundarySummary.length).toBeGreaterThan(0)
    }
  })

  it('states the root posture plainly per policy', () => {
    expect(hostingPolicyById('lite').rootPosture).toBe('not-applicable')
    expect(hostingPolicyById('unmanaged').rootPosture).toBe('available')
    expect(hostingPolicyById('managed').rootPosture).toBe('available-not-needed')
  })

  it('defines one standard instance and one golden image', () => {
    expect(STANDARD_INSTANCE.id).toBe('standard-v1')
    expect(STANDARD_INSTANCE.memoryGb).toBeGreaterThan(0)
    expect(GOLDEN_IMAGE.id).toBe('renegade-golden-v1')
    expect(GOLDEN_IMAGE.excludes.join(' ')).toContain('no customer content')
  })

  it('keeps supplier selection as configuration: NODED primary, UpCloud fallback', () => {
    expect(HOSTING_SUPPLIER_SELECTION.primary).toBe('noded')
    expect(HOSTING_SUPPLIER_SELECTION.fallback).toBe('upcloud')
    expect(HOSTING_SUPPLIER_SELECTION.fallbackTriggers).toEqual([
      'reseller-application-declined',
      'post-application-prices-fail',
      'trial-deploy-fails',
    ])
  })

  it('reports live suppliers honestly: unimplemented, disabled/unverified', () => {
    for (const supplier of LIVE_HOSTING_SUPPLIERS) {
      expect(supplier.adapterImplemented).toBe(false)
    }
    expect(hostingSupplierConnectionStatus('noded', false)).toBe('disabled')
    expect(hostingSupplierConnectionStatus('noded', true)).toBe('unverified')
    expect(hostingSupplierConnectionStatus('upcloud', false)).toBe('disabled')
  })
})

describe('local hosting sink adapter', () => {
  it('passes the full provider conformance kit, including execute and revoke', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'hosting-sink-'))
    const adapter = createLocalHostingSinkAdapter({ targetDir })
    const report = await runProviderConformance(adapter, {
      connection: connection(),
      executePayload: { instanceId: 'conf-1', policyId: 'managed' },
      now,
    })
    expect(report.checks.map((check) => [check.name, check.passed])).toEqual([
      ['contract-version', true],
      ['config-validation', true],
      ['test-success-shape', true],
      ['test-failure-shape', true],
      ['execute-receipt', true],
      ['revoke', true],
      ['revoke-invocation', true],
    ])
    expect(report.passed).toBe(true)
    // The conformance revoke ran after execute: the rendered instance is gone.
    await expect(stat(join(targetDir, 'conf-1'))).rejects.toThrow()
  })

  it('renders the standard instance configuration and returns a typed receipt', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'hosting-sink-'))
    const adapter = createLocalHostingSinkAdapter({ targetDir })
    const receipt = await adapter.execute(
      {
        capability: 'hosting.instance.provision',
        payload: { instanceId: 'site-a', policyId: 'unmanaged' },
        idempotencyKey: 'prov-1',
      },
      connection(),
    )
    expect(receipt).toMatchObject({ providerRef: 'local-sink:site-a', status: 'provisioned' })
    const compose = await readFile(join(targetDir, 'site-a', 'docker-compose.yml'), 'utf8')
    expect(compose).toContain(GOLDEN_IMAGE.id)
    const manifest = JSON.parse(await readFile(join(targetDir, 'site-a', 'instance.json'), 'utf8'))
    expect(manifest).toMatchObject({
      instanceId: 'site-a',
      policyId: 'unmanaged',
      lifecycle: 'running',
      standardInstance: { id: 'standard-v1' },
      supplierSelection: { primary: 'noded', fallback: 'upcloud' },
    })
    const policy = JSON.parse(await readFile(join(targetDir, 'site-a', 'policy.json'), 'utf8'))
    expect(policy.id).toBe('unmanaged')
  })

  it('drives lifecycle start/stop against the rendered instance', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'hosting-sink-'))
    const adapter = createLocalHostingSinkAdapter({ targetDir })
    await adapter.execute(
      {
        capability: 'hosting.instance.provision',
        payload: { instanceId: 'site-b', policyId: 'managed' },
        idempotencyKey: 'prov-2',
      },
      connection(),
    )
    const stopped = await adapter.execute(
      {
        capability: 'hosting.instance.lifecycle',
        payload: { instanceId: 'site-b', action: 'stop' },
        idempotencyKey: 'life-1',
      },
      connection(),
    )
    expect(stopped.status).toBe('stopped')
    await expect(
      adapter.execute(
        {
          capability: 'hosting.instance.lifecycle',
          payload: { instanceId: 'missing', action: 'stop' },
          idempotencyKey: 'life-2',
        },
        connection(),
      ),
    ).rejects.toThrow()
  })

  it('revoke deletes only the instances this connection provisioned', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'hosting-sink-'))
    const adapter = createLocalHostingSinkAdapter({ targetDir })
    const other = connection({ id: 'conn-hosting-2' })
    await adapter.execute(
      {
        capability: 'hosting.instance.provision',
        payload: { instanceId: 'mine', policyId: 'managed' },
        idempotencyKey: 'prov-3',
      },
      connection(),
    )
    await adapter.execute(
      {
        capability: 'hosting.instance.provision',
        payload: { instanceId: 'theirs', policyId: 'managed' },
        idempotencyKey: 'prov-4',
      },
      other,
    )
    await adapter.revoke?.(connection())
    await expect(stat(join(targetDir, 'mine'))).rejects.toThrow()
    await expect(stat(join(targetDir, 'theirs'))).resolves.toBeTruthy()
  })

  it('test() throws a normalizable error on a broken connection', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'hosting-sink-'))
    const adapter = createLocalHostingSinkAdapter({ targetDir })
    await expect(adapter.test(connection({ providerKey: 'conformance.broken' }))).rejects.toThrow()
  })
})
