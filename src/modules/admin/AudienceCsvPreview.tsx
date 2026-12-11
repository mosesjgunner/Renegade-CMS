'use client'

import { useRef, useState } from 'react'
import { classifyCsvAddresses, readAudienceCsv } from '../audience/csv-preview'
import { MAX_IMPORT_BYTES } from '../core/csv'

export function AudienceCsvPreview() {
  const revision = useRef(0)
  const [table, setTable] = useState<ReturnType<typeof readAudienceCsv>>()
  const [column, setColumn] = useState('')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const rows = table && column ? classifyCsvAddresses(table, column) : []

  async function choose(file?: File) {
    const id = ++revision.current
    setTable(undefined)
    setColumn('')
    setError('')
    setReading(false)
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      setError('Choose a CSV file no larger than 5 MiB.')
      return
    }
    setReading(true)
    try {
      const parsed = readAudienceCsv(await file.text())
      if (id !== revision.current) return
      setTable(parsed)
      setColumn(parsed.headers.find((header) => header.toLowerCase() === 'email') ?? '')
    } catch (cause) {
      if (id === revision.current)
        setError(cause instanceof Error ? cause.message : 'Could not open this CSV.')
    } finally {
      if (id === revision.current) setReading(false)
    }
  }

  return (
    <details className="my-4 space-y-3 rounded border border-current/25 p-4">
      <summary className="cursor-pointer font-semibold">Preview contacts from CSV</summary>
      <p>
        The file stays in this browser. This preview does not save contacts or grant permission to
        send.
      </p>
      <label className="block">
        Choose a CSV file
        <input
          className="block"
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => void choose(event.currentTarget.files?.[0])}
        />
      </label>
      {reading && <p role="status">Reading CSV…</p>}
      {error && <p role="alert">{error}</p>}
      {table && (
        <label className="block">
          Email column
          <select
            className="block"
            value={column}
            onChange={(event) => setColumn(event.currentTarget.value)}
          >
            <option value="">Choose a column</option>
            {table.headers.map((header) => (
              <option key={header} value={header}>
                {header}
              </option>
            ))}
          </select>
        </label>
      )}
      {table && column && (
        <p role="status">
          {rows.length} contact records. {rows.filter((row) => row.status === 'valid').length}{' '}
          unique addresses for review, {rows.filter((row) => row.status === 'duplicate').length}{' '}
          duplicates, and {rows.filter((row) => row.status === 'invalid').length} invalid addresses.
          None are eligible to send from this preview.
        </p>
      )}
    </details>
  )
}
