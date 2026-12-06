import type { ConnectionRecord, ProviderAdapter, ProviderContract } from '../extensions/contracts'
import {
  createBtcpayAdapter,
  mapBtcpayStatus,
  type BtcpayAdapter,
  type BtcpayConfig,
} from './adapters'

/**
 * RC4-12 (#73): wraps the real BTCPay Greenfield adapter (adapters.ts) in
 * the extension ProviderAdapter contract so it runs through the same
 * conformance kit, connection runtime, and capability registry as every
 * other provider. No commerce internals change: settlement truth still
 * comes only from querying the merchant's own BTCPay Server.
 */
export const BTCPAY_PROVIDER_KEY = 'payments.btcpay' as const

export const btcpayProviderContract: ProviderContract = {
  key: BTCPAY_PROVIDER_KEY,
  version: '1.0.0',
  family: 'provider',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides: ['payments.checkout.one_time', 'crypto.payment.verify'],
  requires: [],
  permissions: ['connections.manage'],
  configSchema: { version: 1, jsonSchema: { type: 'object' } },
  migrations: { owner: BTCPAY_PROVIDER_KEY, versions: [] },
  failureMode: 'fail-closed',
  dataOwner: 'renegade',
  exportOwner: 'renegade',
  retention: 'shared-policy-required',
  uninstall: 'retain',
  budget: {
    baseline: 'negligible',
    peak: 'one request',
    separateWorker: false,
    externalProvider: true,
    concurrency: 2,
    degradedMode: 'capability unavailable; canonical records remain readable',
  },
  group: 'Payments & Support',
  contractVersion: 1,
  authorization: { modes: ['configuration'], minimumScopes: [] },
  rateLimits: { idempotency: 'supported' },
  ownership: {
    canonicalData: 'renegade',
    remoteData: 'provider',
    portability: 'export canonical references; never remote secrets',
  },
  // BTCPay Greenfield API keys are revoked by the merchant on their own
  // server; this adapter holds no remote session to revoke. Disconnect is
  // local (credential purge by the connection runtime).
  disconnect: {
    revokeRemote: false,
    preserveCanonicalData: true,
    callbackOwner: BTCPAY_PROVIDER_KEY,
  },
}

export function createBtcpayProviderAdapter(
  config: BtcpayConfig,
  inner: BtcpayAdapter = createBtcpayAdapter(config),
): ProviderAdapter {
  const requireConnection = (connection: ConnectionRecord) => {
    if (connection.providerKey !== BTCPAY_PROVIDER_KEY)
      throw new Error(
        `connection providerKey ${connection.providerKey} does not match ${BTCPAY_PROVIDER_KEY}`,
      )
  }
  return {
    contract: btcpayProviderContract,
    async test(connection) {
      requireConnection(connection)
      // A real probe: the merchant's server must answer a rates query.
      await inner.getFiatRate('USD')
      return {
        capabilities: btcpayProviderContract.provides.map((key) => ({
          key,
          support: 'supported' as const,
          observedAt: new Date().toISOString(),
        })),
      }
    },
    async execute({ capability, payload }, connection) {
      requireConnection(connection)
      if (capability === 'payments.checkout.one_time') {
        const quote = await inner.quoteInvoiceAmount({
          amountMinor: String(payload.amountMinor ?? ''),
          currency: String(payload.currency ?? 'USD'),
          now: new Date().toISOString(),
          buyerConfirmedConversion: payload.buyerConfirmedConversion === true,
        })
        const invoice = await inner.createInvoice({
          intentId: String(payload.intentId ?? ''),
          exactAmountAtomic: quote.exactAmountAtomic,
          expiresAt: String(payload.expiresAt ?? new Date(Date.now() + 900_000).toISOString()),
          buyerEmail: payload.buyerEmail ? String(payload.buyerEmail) : undefined,
        })
        if (!invoice.reference)
          throw new Error('BTCPay invoice is missing its reference; no receipt can be issued.')
        return {
          providerRef: invoice.reference,
          status: invoice.state,
          rawStatus: invoice.state,
          observedAt: new Date().toISOString(),
        }
      }
      if (capability === 'crypto.payment.verify') {
        const invoiceId = String(payload.invoiceId ?? '')
        if (!invoiceId) throw new Error('crypto.payment.verify requires payload.invoiceId')
        const status = await inner.getInvoiceStatus(invoiceId)
        const mapped = mapBtcpayStatus(status)
        return {
          providerRef: invoiceId,
          status: mapped.state,
          rawStatus: status.status,
          observedAt: new Date().toISOString(),
        }
      }
      throw new Error(`unsupported capability: ${capability}`)
    },
  }
}
