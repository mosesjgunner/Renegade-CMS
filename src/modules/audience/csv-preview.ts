import { parseCsv, type CsvTable } from '../core/csv'
import { normalizeEmailAddress } from './email-address'

export const readAudienceCsv = (csv: string) => parseCsv(csv.replace(/^\uFEFF/, ''))

type CsvAddress = {
  record: number
  status: 'valid' | 'duplicate' | 'invalid'
  email?: string
}

/** One disposition per logical CSV record. A valid address is not consent. */
export function classifyCsvAddresses(table: CsvTable, emailColumn?: string): CsvAddress[] {
  const column = emailColumn ?? table.headers.find((header) => header.toLowerCase() === 'email')
  if (!column || !table.headers.includes(column))
    throw new Error(
      emailColumn ? 'Choose an email column from this file.' : 'CSV requires an email column.',
    )
  const seen = new Set<string>()
  return table.rows.map((row, index) => {
    const record = index + 2
    let email: string
    try {
      email = normalizeEmailAddress(row[column] ?? '')
    } catch {
      return { record, status: 'invalid' }
    }
    if (seen.has(email)) return { record, status: 'duplicate', email }
    seen.add(email)
    return { record, status: 'valid', email }
  })
}
