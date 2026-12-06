import type { ConnectionRecord, ProviderAdapter, ProviderReceipt } from './contracts'
import { EXTENSION_CONTRACT_VERSION, normalizeProviderError } from './contracts'

export type ProviderConformanceCheck = {
  name: string
  passed: boolean
  detail: string
}
export type ProviderConformanceReport = {
  providerKey: string
  contractVersion: number
  passed: boolean
  checks: readonly ProviderConformanceCheck[]
}
export type ProviderConformanceOptions = {
  connection: ConnectionRecord
  /** The contractVersion the caller expects; a mismatch is refused. */
  expectedContractVersion?: number
  /**
   * Recorded justification required when the contract declares
   * disconnect.revokeRemote === false (no remote revoke will ever run).
   */
  revokeWaiverJustification?: string
  /** Payload for the execute() probe; defaults to an empty object. */
  executePayload?: Record<string, unknown>
  now?: string
}

const isReceipt = (value: unknown): value is ProviderReceipt =>
  Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as ProviderReceipt).providerRef === 'string' &&
      (value as ProviderReceipt).providerRef.length > 0 &&
      typeof (value as ProviderReceipt).status === 'string' &&
      typeof (value as ProviderReceipt).observedAt === 'string',
  )

/**
 * Runs the provider-adapter conformance kit against one adapter. Every check
 * is recorded — a failed check never throws out of the kit, it lands in the
 * report. Adapters that cannot pass do not get wired to production callers.
 */
export async function runProviderConformance(
  adapter: ProviderAdapter,
  options: ProviderConformanceOptions,
): Promise<ProviderConformanceReport> {
  const checks: ProviderConformanceCheck[] = []
  const record = (name: string, passed: boolean, detail: string) =>
    checks.push({ name, passed, detail })
  const connection = options.connection
  const now = options.now ?? new Date().toISOString()

  // Contract version is read and enforced, not assumed.
  const expected = options.expectedContractVersion ?? EXTENSION_CONTRACT_VERSION
  record(
    'contract-version',
    adapter.contract.contractVersion === expected,
    adapter.contract.contractVersion === expected
      ? `contractVersion ${adapter.contract.contractVersion} matches expected ${expected}.`
      : `contractVersion ${adapter.contract.contractVersion} does not match expected ${expected}; adapter refused.`,
  )
  if (adapter.contract.contractVersion !== expected) {
    return {
      providerKey: adapter.contract.key,
      contractVersion: adapter.contract.contractVersion,
      passed: false,
      checks,
    }
  }

  // Config validation: a connection for a different provider / missing the
  // contract's minimum scopes must be rejected by shape, before any call.
  const badScopes = connection.scopes.filter(
    (scope) => !adapter.contract.authorization.minimumScopes.includes(scope),
  )
  record(
    'config-validation',
    connection.providerKey === adapter.contract.key &&
      adapter.contract.authorization.minimumScopes.every((scope) =>
        connection.scopes.includes(scope),
      ) &&
      badScopes.length === 0,
    connection.providerKey !== adapter.contract.key
      ? `connection providerKey ${connection.providerKey} does not match contract ${adapter.contract.key}.`
      : 'connection matches the contract key and carries every minimum scope.',
  )

  // test(): success shape.
  let testOk = false
  try {
    const result = await adapter.test(connection)
    testOk = Array.isArray(result.capabilities)
    record(
      'test-success-shape',
      testOk,
      testOk ? 'test() returned a capabilities list.' : 'test() returned no capabilities list.',
    )
  } catch (error) {
    record(
      'test-success-shape',
      false,
      `test() threw on a valid connection: ${normalizeProviderError(error).message}`,
    )
  }

  // test(): failure shape — a broken transport must surface a normalized error.
  const brokenConnection: ConnectionRecord = {
    ...connection,
    providerKey: 'conformance.broken',
    externalAccountId: '__conformance_broken__',
    encryptedSecretRef: 'conformance:invalid',
  }
  try {
    const result = await adapter.test(brokenConnection)
    // Adapters whose test ignores the connection entirely cannot be proven
    // to fail; that is recorded, not silently passed.
    record(
      'test-failure-shape',
      false,
      `test() accepted a deliberately broken connection (${result.capabilities.length} capabilities); failure shape unproven.`,
    )
  } catch (error) {
    const normalized = normalizeProviderError(error)
    record(
      'test-failure-shape',
      typeof normalized.code === 'string' && typeof normalized.retryable === 'boolean',
      `test() failure normalized to code ${normalized.code}.`,
    )
  }

  // execute(): typed receipt.
  if (testOk && adapter.contract.provides.length) {
    try {
      const receipt = await adapter.execute(
        {
          capability: adapter.contract.provides[0],
          payload: options.executePayload ?? {},
          idempotencyKey: `conformance-${adapter.contract.key}`,
        },
        connection,
      )
      record(
        'execute-receipt',
        isReceipt(receipt),
        isReceipt(receipt)
          ? `execute() returned receipt ${receipt.providerRef} (${receipt.status}).`
          : 'execute() did not return a typed ProviderReceipt.',
      )
    } catch (error) {
      const normalized = normalizeProviderError(error)
      record(
        'execute-receipt',
        false,
        `execute() threw instead of returning a receipt: ${normalized.code}: ${normalized.message}`,
      )
    }
  } else {
    record(
      'execute-receipt',
      false,
      'skipped: test() did not succeed or contract provides nothing.',
    )
  }

  // Revoke discipline: required when the contract says disconnect revokes
  // remotely; an explicit recorded justification is required when it does not.
  if (adapter.contract.disconnect.revokeRemote) {
    record(
      'revoke',
      typeof adapter.revoke === 'function',
      typeof adapter.revoke === 'function'
        ? 'revoke() is implemented, as revokeRemote requires.'
        : 'contract declares revokeRemote but the adapter implements no revoke().',
    )
    if (typeof adapter.revoke === 'function') {
      try {
        await adapter.revoke(connection)
        record('revoke-invocation', true, `revoke() ran for connection ${connection.id} at ${now}.`)
      } catch (error) {
        record(
          'revoke-invocation',
          false,
          `revoke() threw: ${normalizeProviderError(error).message}`,
        )
      }
    }
  } else {
    record(
      'revoke',
      Boolean(options.revokeWaiverJustification?.trim()),
      options.revokeWaiverJustification?.trim()
        ? `revokeRemote is false; recorded justification: ${options.revokeWaiverJustification.trim()}`
        : 'revokeRemote is false and no justification was recorded; the missing remote revoke is unjustified.',
    )
  }

  return {
    providerKey: adapter.contract.key,
    contractVersion: adapter.contract.contractVersion,
    passed: checks.every((check) => check.passed),
    checks,
  }
}
