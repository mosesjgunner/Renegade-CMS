'use client'

import { useRef, useState } from 'react'
import { classifyCsvAddresses, readAudienceCsv } from '../audience/csv-preview'
import { MAX_CONTACTS_PER_IMPORT, type ContactImportResult } from '../audience/csv-import-contract'
import { MAX_IMPORT_BYTES } from '../core/csv'

export function AudienceCsvPreview({ siteId, onSaved }: { siteId?: string; onSaved: () => void }) {
  const revision = useRef(0)
  const [table, setTable] = useState<ReturnType<typeof readAudienceCsv>>()
  const [column, setColumn] = useState('')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const submitting = useRef(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<ContactImportResult>()
  const rows = table && column ? classifyCsvAddresses(table, column) : []

  const emails = rows.flatMap((row) => (row.status === 'valid' && row.email ? [row.email] : []))

  async function save() {
    if (submitting.current || !siteId || !emails.length || emails.length > MAX_CONTACTS_PER_IMPORT)
      return
    submitting.current = true
    setSaving(true)
    setSaved(undefined)
    setError('')
    try {
      const params = new URLSearchParams({ action: 'import-contacts', siteId })
      const result = await fetch(`/api/admin/audience/crm?${params}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(emails),
      })
      if (!result.ok) throw new Error()
      const receipt = (await result.json()) as ContactImportResult
      if (
        ![receipt.created, receipt.existing, receipt.suppressed, receipt.duplicates].every(
          (count) => Number.isSafeInteger(count) && count >= 0,
        ) ||
        receipt.created + receipt.existing + receipt.suppressed + receipt.duplicates !==
          emails.length
      )
        throw new Error()
      setSaved(receipt)
      onSaved()
    } catch {
      setError('Could not confirm the import. Retry to save any contacts not already in the CRM.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  async function choose(file?: File) {
    const id = ++revision.current
    setSaved(undefined)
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
        The file stays in this browser. Saving sends only the reviewed email addresses to this
        site’s CRM. It does not subscribe anyone or grant permission to send.
      </p>
      <label className="block">
        Choose a CSV file
        <input
          className="block"
          disabled={saving}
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
            disabled={saving}
            value={column}
            onChange={(event) => {
              setSaved(undefined)
              setError('')
              setColumn(event.currentTarget.value)
            }}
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
      {emails.length > MAX_CONTACTS_PER_IMPORT && (
        <p>
          Split the file into batches of {MAX_CONTACTS_PER_IMPORT} unique addresses or fewer to
          save.
        </p>
      )}
      {emails.length > 0 && emails.length <= MAX_CONTACTS_PER_IMPORT && siteId && (
        <button
          type="button"
          className="rounded border border-current px-3 py-2"
          disabled={saving || Boolean(saved)}
          onClick={() => void save()}
        >
          {saving ? 'Saving contacts…' : `Save ${emails.length} CRM contacts to ${siteId}`}
        </button>
      )}
      {saved && (
        <p role="status">
          {saved.created} saved, {saved.existing} already in this CRM, and {saved.suppressed}{' '}
          skipped due to suppression. No subscriptions changed.
        </p>
      )}
    </details>
  )
}
