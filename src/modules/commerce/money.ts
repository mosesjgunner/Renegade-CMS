// Browser-safe currency helpers; do not import server-side catalog code here.
export const integerMoney = (value: string) => /^(0|[1-9][0-9]*)$/.test(value)

/**
 * Parse a buyer-entered major-unit amount (e.g. a donation "12.50") into
 * minor units using the currency's own fraction digits — never a hardcoded
 * 100 divisor. Rejects anything that is not a plain non-negative decimal
 * with at most the currency's fraction digits.
 */
export function parseMoneyToMinor(value: string, currency: string): string {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency.')
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  const trimmed = value.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('Enter a valid amount.')
  const [whole, fraction = ''] = trimmed.split('.')
  if (fraction.length > digits)
    throw new Error(`Enter an amount with at most ${digits} decimal places.`)
  const padded = fraction.padEnd(digits, '0')
  const minor = BigInt(whole) * 10n ** BigInt(digits) + (padded ? BigInt(padded) : 0n)
  return minor.toString()
}

export function formatMinorMoney(amountMinor: string, currency: string, locale = 'en-US'): string {
  if (!integerMoney(amountMinor) || !/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid money.')
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency })
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2
  const divisor = 10n ** BigInt(digits)
  const whole = BigInt(amountMinor) / divisor
  const fraction = (BigInt(amountMinor) % divisor).toString().padStart(digits, '0')
  return formatter.format(Number(`${whole}${digits ? `.${fraction}` : ''}`))
}

export function minorMoneyDecimal(amountMinor: string, currency: string): string {
  if (!integerMoney(amountMinor) || !/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid money.')
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  const value = amountMinor.padStart(digits + 1, '0')
  return digits ? `${value.slice(0, -digits)}.${value.slice(-digits)}` : value
}
