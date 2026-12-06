export type SecurityWarningInput = {
  ownerPasskeyCount: number
  unusedRecoveryCodes: number
  failedAuthLast24h: number
}

export type SecurityWarning = {
  id: 'owner-passkeys' | 'recovery-codes' | 'failed-auth'
  message: string
}

/**
 * Pure derivation of the Security Center warning strip (#66). Kept free of
 * I/O so the thresholds are unit-testable and the component stays a renderer.
 */
export function deriveSecurityWarnings(input: SecurityWarningInput): SecurityWarning[] {
  const warnings: SecurityWarning[] = []
  if (input.ownerPasskeyCount < 2) {
    warnings.push({
      id: 'owner-passkeys',
      message:
        'The installation owner has fewer than two passkeys. Add a second passkey so losing one device does not lock you out.',
    })
  }
  if (input.unusedRecoveryCodes <= 0) {
    warnings.push({
      id: 'recovery-codes',
      message:
        'No unused recovery codes remain. Generate a new set so a lost passkey device is not the end of access.',
    })
  }
  if (input.failedAuthLast24h >= 5) {
    warnings.push({
      id: 'failed-auth',
      message: `${input.failedAuthLast24h} failed sign-in events in the last 24 hours. Review the event log below for a possible attack.`,
    })
  }
  return warnings
}
