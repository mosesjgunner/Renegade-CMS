export function refundCurrencyDigits(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('This order has no readable currency.')
  return (
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  )
}

export function operatorRefundMinor(value: string, currency: string) {
  const digits = refundCurrencyDigits(currency)
  const clean = value.trim()
  if (clean.length > 32 || !/^\d+(\.\d+)?$/.test(clean))
    throw new Error('Enter an amount using digits and a decimal point, without a currency symbol.')
  const [whole, fraction = ''] = clean.split('.')
  if (fraction.length > digits)
    throw new Error(
      digits
        ? `Enter at most ${digits} decimal places.`
        : `${currency} does not use decimal places.`,
    )
  const minor = BigInt(whole + fraction.padEnd(digits, '0'))
  if (minor <= 0n) throw new Error('Enter a refund amount greater than zero.')
  return minor.toString()
}

export function operatorMoney(amountMinor: string, currency: string) {
  try {
    const digits = refundCurrencyDigits(currency)
    if (!/^\d+$/.test(String(amountMinor))) return `Amount unavailable (${currency})`
    const value = String(amountMinor).padStart(digits + 1, '0')
    return digits
      ? `${currency} ${value.slice(0, -digits)}.${value.slice(-digits)}`
      : `${currency} ${value}`
  } catch {
    return 'Amount unavailable'
  }
}

export const refundProviderMode = (mode?: string) =>
  mode === 'deterministic-test'
    ? 'Local test processor; no money moves'
    : mode === 'provider-test'
      ? 'Provider sandbox; no real money moves'
      : mode === 'live'
        ? 'Live provider; real money may move'
        : 'Provider mode not available'

const commerceStateLabels: Record<string, string> = {
  authorized: 'Authorized, not captured',
  paid: 'Paid',
  succeeded: 'Provider confirmed',
  fulfilling: 'Fulfillment in progress',
  fulfilled: 'Fulfilled',
  refunded: 'Fully refunded',
  'partially-refunded': 'Partially refunded',
  processing: 'Processing; outcome not confirmed',
  unknown: 'Outcome unknown; verify before retrying',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  'awaiting-approval': 'Awaiting a second operator',
  previewed: 'Requested; outcome not confirmed',
  failed: 'Failed',
  exception: 'Needs operator attention',
}
export const commerceStateLabel = (state: string) => commerceStateLabels[state] ?? state
