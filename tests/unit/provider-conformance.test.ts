import { describe, expect, it } from 'vitest'

import type { BtcpayFetch } from '../../src/modules/commerce/adapters'
import { createBtcpayProviderAdapter } from '../../src/modules/commerce/btcpay-provider-adapter'
import type { ConnectionRecord } from '../../src/modules/extensions/contracts'
import { runProviderConformance } from '../../src/modules/extensions/conformance'
import {
  developmentEmailAdapter,
  localFilesystemAdapter,
} from '../../src/modules/extensions/reference-adapters'

const now = '2026-12-05T00:00:00.000Z'
const connection = (providerKey: string): ConnectionRecord => ({
  id: `conn-${providerKey}`,
  siteId: 'site-1',
  providerKey,
  externalAccountId: 'acct-1',
  label: providerKey,
  status: 'active',
  encryptedSecretRef: null,
  scopes: [],
  expiresAt: null,
  refreshMetadata: null,
  capabilities: [],
  lastHealthCheckAt: null,
  lastError: null,
  auditEventIds: [],
})

describe('provider conformance kit', () => {
  it('passes the development email reference adapter with a recorded revoke waiver', async () => {
    const report = await runProviderConformance(developmentEmailAdapter, {
      connection: connection('email.development'),
      revokeWaiverJustification:
        'Development sink holds no remote session; disconnect is a local credential purge.',
      now,
    })
    expect(report.passed).toBe(true)
    expect(report.checks.map((check) => check.name)).toContain('revoke')
  })

  it('fails an adapter whose revoke waiver has no recorded justification', async () => {
    const report = await runProviderConformance(developmentEmailAdapter, {
      connection: connection('email.development'),
      now,
    })
    expect(report.passed).toBe(false)
    expect(report.checks.find((check) => check.name === 'revoke')?.passed).toBe(false)
  })

  it('refuses a mismatched expected contract version', async () => {
    const report = await runProviderConformance(developmentEmailAdapter, {
      connection: connection('email.development'),
      expectedContractVersion: 99,
      revokeWaiverJustification: 'n/a',
      now,
    })
    expect(report.passed).toBe(false)
    expect(report.checks).toHaveLength(1)
    expect(report.checks[0].name).toBe('contract-version')
  })

  it('storage reference adapter actually persists the object it reports stored', async () => {
    const report = await runProviderConformance(localFilesystemAdapter, {
      connection: connection('storage.local-filesystem'),
      executePayload: { objectKey: 'conformance/obj-1', contents: 'hello-bytes' },
      revokeWaiverJustification: 'Local filesystem reference adapter has no remote side to revoke.',
      now,
    })
    expect(report.passed).toBe(true)
    expect(localFilesystemAdapter.readObject('conformance/obj-1')).toBe('hello-bytes')
  })

  it('passes the real BTCPay adapter wrapped as a ProviderAdapter against a local stub', async () => {
    const requests: string[] = []
    const fetchFn: BtcpayFetch = async (url, init) => {
      requests.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.includes('/rates'))
        return {
          ok: true,
          status: 200,
          json: async () => [{ currencyPair: 'BTC_USD', rate: '50000' }],
        }
      if (url.endsWith('/invoices') && init?.method === 'POST')
        return { ok: true, status: 200, json: async () => ({ id: 'inv-conformance-1' }) }
      if (url.includes('/payment-methods'))
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              paymentMethodId: 'BTC-CHAIN',
              destination: 'bc1qconformance',
              paymentLink: 'bitcoin:bc1qconformance',
            },
          ],
        }
      if (url.includes('/invoices/inv-conformance-1'))
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'Settled', additionalStatus: 'None' }),
        }
      return { ok: false, status: 404, json: async () => ({}) }
    }
    const adapter = createBtcpayProviderAdapter({
      serverUrl: 'https://btcpay.example',
      storeId: 'store-1',
      apiKey: 'test-key',
      fetchFn,
    })
    const report = await runProviderConformance(adapter, {
      connection: connection('payments.btcpay'),
      executePayload: {
        intentId: 'intent-1',
        amountMinor: '2500',
        currency: 'USD',
        buyerConfirmedConversion: true,
      },
      revokeWaiverJustification:
        'BTCPay Greenfield API keys are revoked by the merchant on their own server; Renegade disconnect is a local credential purge.',
      now,
    })
    expect(report.passed).toBe(true)
    expect(requests.some((entry) => entry.includes('/rates'))).toBe(true)
    expect(requests.some((entry) => entry.includes('POST') && entry.includes('/invoices'))).toBe(
      true,
    )
    const receipt = await adapter.execute(
      {
        capability: 'crypto.payment.verify',
        payload: { invoiceId: 'inv-conformance-1' },
        idempotencyKey: 'verify-1',
      },
      connection('payments.btcpay'),
    )
    expect(receipt).toMatchObject({
      providerRef: 'inv-conformance-1',
      status: 'confirmed',
      rawStatus: 'Settled',
    })
  })
})
