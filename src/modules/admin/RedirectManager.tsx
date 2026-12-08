'use client'

import { useEffect, useState } from 'react'

import {
  ConfirmDestructive,
  DisabledWithReason,
  FieldError,
  FormStatusSummary,
  SaveStateIndicator,
  fieldAriaProps,
  type FormProblem,
} from './forms'
import { saveHttpError, useSaveState } from './forms/useSaveState'
import { operatorPalette } from './operator-palette'
import {
  EmptyState,
  ErrorState,
  SaveStateNote,
  SectionHeader,
  StatusPill,
  WorkspaceHeader,
} from './primitives'

type PublicRedirectItem = {
  id: string
  fromPath: string
  toPath: string
  statusCode: string
  match: string
  preserveQuery?: boolean
  enabled?: boolean
  hitCount: number
}

export default function RedirectManager() {
  const [rules, setRules] = useState<PublicRedirectItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  // Form State
  const [editingId, setEditingId] = useState<string | null>(null)
  const [fromPath, setFromPath] = useState('')
  const [toPath, setToPath] = useState('')
  const [statusCode, setStatusCode] = useState('301')
  const [match, setMatch] = useState('exact')
  const [deleteStatus, setDeleteStatus] = useState('')
  const [dirty, setDirty] = useState(false)
  const [problems, setProblems] = useState<FormProblem[]>([])
  const { state: saveState, save, reset: resetSave, isSaving: saving } = useSaveState()

  // Import State
  const [importText, setImportText] = useState('')
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [importErrors, setImportErrors] = useState<string[]>([])
  const [importing, setImporting] = useState(false)

  const loadRules = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/redirects')
      const data = await res.json()
      if (res.ok) {
        setRules(data.rules || [])
      } else {
        setError(data.error || 'Failed to load redirect rules.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network failure.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    fetch('/api/admin/redirects')
      .then((res) => {
        if (!res.ok) {
          throw new Error('Failed to load redirect rules.')
        }
        return res.json()
      })
      .then((data) => {
        if (!active) return
        setRules(data.rules || [])
        setError(null)
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Network failure.')
      })
      .finally(() => {
        if (!active) return
        setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (saving || loading) return
    const fields = [
      { label: 'From Path (Source)', fieldId: 'redirect-fromPath', value: fromPath },
      { label: 'To Path (Target)', fieldId: 'redirect-toPath', value: toPath },
    ]
    const nextProblems: FormProblem[] = fields
      .filter((field) => !field.value.trim())
      .map((field) => ({
        kind: 'input',
        label: field.label,
        fieldId: field.fieldId,
        message: 'Enter a path on this site, starting with /.',
      }))
    setProblems(nextProblems)
    const first = nextProblems[0]
    if (first?.kind === 'input') {
      requestAnimationFrame(() => document.getElementById(first.fieldId)?.focus())
      return
    }
    const outcome = await save(async () => {
      const response = await fetch('/api/admin/redirects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId || undefined,
          fromPath,
          toPath,
          statusCode,
          match,
        }),
      })
      const data = await response.json().catch(() => null)
      if (response.status === 403)
        throw saveHttpError(403, 'Check your sign-in and site access before retrying.')
      if (!response.ok)
        throw saveHttpError(
          response.status,
          typeof data?.error === 'string' ? data.error : 'Could not save this redirect.',
        )
      if (
        !data?.rule?.id ||
        (editingId ? data.updated !== true || data.rule.id !== editingId : data.created !== true)
      )
        throw new Error(
          'The server did not confirm the redirect. Check the list before sending it again.',
        )
    })
    if (!outcome.ok) return
    setDirty(false)
    setFromPath('')
    setToPath('')
    setEditingId(null)
    void loadRules()
  }

  const handleDelete = async (rule: PublicRedirectItem) => {
    setDeleteStatus('')
    const response = await fetch(`/api/admin/redirects?id=${encodeURIComponent(rule.id)}`, {
      method: 'DELETE',
    })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw new Error(data.error || 'Could not delete this redirect.')
    }
    setDeleteStatus(`Redirect from ${rule.fromPath} deleted.`)
    setRules((previous) => previous.filter((item) => item.id !== rule.id))
    document.getElementById('redirect-list-heading')?.focus()
  }

  const handleEdit = (rule: PublicRedirectItem) => {
    setProblems([])
    setEditingId(rule.id)
    setFromPath(rule.fromPath)
    setToPath(rule.toPath)
    setStatusCode(rule.statusCode)
    setMatch(rule.match)
    setDirty(false)
    resetSave()
  }

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!importText.trim()) return
    setImporting(true)
    setImportStatus(null)
    setImportErrors([])

    try {
      const res = await fetch('/api/admin/redirects/import', {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv' },
        body: importText,
      })
      const data = await res.json()
      if (res.ok) {
        setImportStatus(
          `${data.success ? 'Import complete' : data.partial ? 'Import partially completed' : 'Import failed'}: ${data.created} created, ${data.updated} updated, ${data.skipped} skipped.`,
        )
        setImportErrors(data.errors || [])
        if (data.success) setImportText('')
        void loadRules()
      } else {
        setImportStatus(`Import failed: ${data.error || 'Check CSV/JSON formatting'}`)
        setImportErrors(data.parseErrors || [])
      }
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : 'Import request failed.')
    } finally {
      setImporting(false)
    }
  }

  const filteredRules = rules.filter(
    (r) =>
      r.fromPath.toLowerCase().includes(search.toLowerCase()) ||
      r.toPath.toLowerCase().includes(search.toLowerCase()),
  )

  const fieldError = (fieldId: string) =>
    problems.find((problem) => problem.kind === 'input' && problem.fieldId === fieldId)?.message
  const clearProblem = (fieldId: string) =>
    setProblems((current) =>
      current.filter((problem) => problem.kind !== 'input' || problem.fieldId !== fieldId),
    )
  return (
    <div
      style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto', fontFamily: 'sans-serif' }}
    >
      <WorkspaceHeader
        title="Redirects"
        purpose="Manage canonical 301/302/307/308 redirects, import CSV/JSON rules, detect circular loops, and track hit counts."
      />

      {/* Save / Edit Form */}
      <section
        style={{
          background: '#f8fafc',
          padding: '16px',
          borderRadius: '8px',
          border: '1px solid #e2e8f0',
          marginBottom: '24px',
        }}
      >
        <SectionHeader>
          {editingId ? 'Edit Redirect Rule' : 'Create New Redirect Rule'}
        </SectionHeader>
        {saveState.status !== 'idle' ? (
          <SaveStateIndicator state={saveState} />
        ) : dirty ? (
          <SaveStateNote state="dirty">Unsaved changes</SaveStateNote>
        ) : null}
        <FormStatusSummary problems={problems} />
        <form
          noValidate
          onSubmit={handleSave}
          style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}
        >
          <div style={{ flex: '1 1 200px' }}>
            <label
              htmlFor="redirect-fromPath"
              style={{
                display: 'block',
                fontSize: '12px',
                fontWeight: '600',
                color: '#475569',
                marginBottom: '4px',
              }}
            >
              From Path (Source)
            </label>
            <input
              type="text"
              disabled={loading || saving}
              placeholder="/old-path"
              {...fieldAriaProps('redirect-fromPath', {
                hint: true,
                error: fieldError('redirect-fromPath'),
              })}
              value={fromPath}
              onChange={(e) => {
                setFromPath(e.target.value)
                clearProblem('redirect-fromPath')
                setDirty(true)
                resetSave()
              }}
              required
              style={{
                width: '100%',
                padding: '8px',
                borderRadius: '4px',
                border: '1px solid #cbd5e1',
              }}
            />
            <p id="redirect-fromPath-hint" className="text-xs mt-1">
              Required. The old path on this site, for example /old-path.
            </p>
            {fieldError('redirect-fromPath') && (
              <FieldError fieldId="redirect-fromPath" message={fieldError('redirect-fromPath')!} />
            )}
          </div>
          <div style={{ flex: '1 1 200px' }}>
            <label
              htmlFor="redirect-toPath"
              style={{
                display: 'block',
                fontSize: '12px',
                fontWeight: '600',
                color: '#475569',
                marginBottom: '4px',
              }}
            >
              To Path (Target)
            </label>
            <input
              type="text"
              disabled={loading || saving}
              placeholder="/new-path"
              {...fieldAriaProps('redirect-toPath', {
                hint: true,
                error: fieldError('redirect-toPath'),
              })}
              value={toPath}
              onChange={(e) => {
                setToPath(e.target.value)
                clearProblem('redirect-toPath')
                setDirty(true)
                resetSave()
              }}
              required
              style={{
                width: '100%',
                padding: '8px',
                borderRadius: '4px',
                border: '1px solid #cbd5e1',
              }}
            />
            <p id="redirect-toPath-hint" className="text-xs mt-1">
              Required. Use the final destination path, not a full URL.
            </p>
            {fieldError('redirect-toPath') && (
              <FieldError fieldId="redirect-toPath" message={fieldError('redirect-toPath')!} />
            )}
          </div>
          <div style={{ width: '110px' }}>
            <label
              htmlFor="redirect-statusCode"
              style={{
                display: 'block',
                fontSize: '12px',
                fontWeight: '600',
                color: '#475569',
                marginBottom: '4px',
              }}
            >
              HTTP Status
            </label>
            <select
              disabled={loading || saving}
              id="redirect-statusCode"
              value={statusCode}
              onChange={(e) => {
                setStatusCode(e.target.value)
                setDirty(true)
                resetSave()
              }}
              style={{
                width: '100%',
                padding: '8px',
                borderRadius: '4px',
                border: '1px solid #cbd5e1',
              }}
            >
              <option value="301">301 Permanent</option>
              <option value="302">302 Found</option>
              <option value="307">307 Temporary</option>
              <option value="308">308 Permanent</option>
            </select>
          </div>
          <div style={{ width: '110px' }}>
            <label
              htmlFor="redirect-match"
              style={{
                display: 'block',
                fontSize: '12px',
                fontWeight: '600',
                color: '#475569',
                marginBottom: '4px',
              }}
            >
              Match Type
            </label>
            <select
              disabled={loading || saving}
              id="redirect-match"
              value={match}
              onChange={(e) => {
                setMatch(e.target.value)
                setDirty(true)
                resetSave()
              }}
              style={{
                width: '100%',
                padding: '8px',
                borderRadius: '4px',
                border: '1px solid #cbd5e1',
              }}
            >
              <option value="exact">Exact</option>
              <option value="prefix">Prefix</option>
              <option value="regex">Regex</option>
            </select>
          </div>
          <div>
            <DisabledWithReason
              disabled={saving || loading}
              reason={saving ? 'Waiting for the server.' : 'Loading existing redirect rules.'}
            >
              <button
                type="submit"
                style={{
                  padding: '8px 16px',
                  background: '#2563eb',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '4px',
                  fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                {saving ? 'Saving...' : editingId ? 'Update Rule' : 'Add Rule'}
              </button>
            </DisabledWithReason>
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  setProblems([])
                  setEditingId(null)
                  setFromPath('')
                  setToPath('')
                  setDirty(false)
                  resetSave()
                }}
                style={{
                  marginLeft: '8px',
                  padding: '8px 12px',
                  background: '#cbd5e1',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Import / Export Workspace */}
      <section
        style={{
          background: '#ffffff',
          padding: '16px',
          borderRadius: '8px',
          border: '1px solid #e2e8f0',
          marginBottom: '24px',
        }}
      >
        <SectionHeader>Bulk CSV / JSON Import &amp; Export</SectionHeader>
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
          <form onSubmit={handleImportSubmit} style={{ flex: '1 1 400px' }}>
            <textarea
              rows={3}
              placeholder="Paste CSV (fromPath,toPath,statusCode,match) or JSON rules array..."
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              style={{
                width: '100%',
                padding: '8px',
                borderRadius: '4px',
                border: '1px solid #cbd5e1',
                fontFamily: 'monospace',
                fontSize: '12px',
              }}
            />
            <div style={{ marginTop: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                type="submit"
                disabled={importing || !importText.trim()}
                style={{
                  padding: '6px 14px',
                  background: '#059669',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '4px',
                  fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                {importing ? 'Importing...' : 'Import Rules'}
              </button>
              {importStatus && (
                <span role="status" style={{ fontSize: '13px', color: '#334155' }}>
                  {importStatus}
                </span>
              )}
            </div>
            {importErrors.length > 0 && (
              <ul role="alert">
                {importErrors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            )}
          </form>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              justifyContent: 'center',
            }}
          >
            <a
              href="/api/admin/redirects/export?format=csv"
              download
              style={{
                display: 'inline-block',
                padding: '8px 14px',
                background: '#3b82f6',
                color: '#fff',
                textDecoration: 'none',
                borderRadius: '4px',
                textAlign: 'center',
                fontWeight: '600',
                fontSize: '13px',
              }}
            >
              Export CSV Rules
            </a>
            <a
              href="/api/admin/redirects/export?format=json"
              download
              style={{
                display: 'inline-block',
                padding: '8px 14px',
                background: '#475569',
                color: '#fff',
                textDecoration: 'none',
                borderRadius: '4px',
                textAlign: 'center',
                fontWeight: '600',
                fontSize: '13px',
              }}
            >
              Export JSON Rules
            </a>
          </div>
        </div>
      </section>

      {/* Rules Table */}
      <section>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '12px',
          }}
        >
          <h2
            id="redirect-list-heading"
            tabIndex={-1}
            style={{ fontSize: '18px', fontWeight: '600', margin: 0 }}
          >
            Active Redirect Rules ({filteredRules.length})
          </h2>
          <input
            type="text"
            aria-label="Search redirect paths"
            placeholder="Search from or to path..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              padding: '6px 12px',
              borderRadius: '4px',
              border: '1px solid #cbd5e1',
              width: '250px',
            }}
          />
        </div>

        <p role="status">{deleteStatus}</p>
        {loading ? (
          <p role="status">Loading rules...</p>
        ) : error ? (
          <ErrorState message={error} onRetry={() => void loadRules()} />
        ) : filteredRules.length === 0 ? (
          <EmptyState>
            {rules.length === 0
              ? 'No redirect rules yet. Add the first one above.'
              : `No rules match “${search}”. Try a different search.`}
          </EmptyState>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                textAlign: 'left',
                background: '#fff',
                border: '1px solid #e2e8f0',
                borderRadius: '6px',
                overflow: 'hidden',
              }}
            >
              <thead>
                <tr
                  style={{
                    background: '#f1f5f9',
                    borderBottom: '1px solid #e2e8f0',
                    fontSize: '13px',
                    color: '#475569',
                  }}
                >
                  <th style={{ padding: '10px 12px' }}>Source (fromPath)</th>
                  <th style={{ padding: '10px 12px' }}>Target (toPath)</th>
                  <th style={{ padding: '10px 12px' }}>Status</th>
                  <th style={{ padding: '10px 12px' }}>Match</th>
                  <th style={{ padding: '10px 12px' }}>Hits</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRules.map((rule) => (
                  <tr key={rule.id} style={{ borderBottom: '1px solid #f1f5f9', fontSize: '14px' }}>
                    <td
                      style={{
                        padding: '10px 12px',
                        fontFamily: 'monospace',
                        color: '#0f172a',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {rule.fromPath}
                    </td>
                    <td
                      style={{
                        padding: '10px 12px',
                        fontFamily: 'monospace',
                        color: '#2563eb',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {rule.toPath}
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <StatusPill tone={rule.enabled === false ? 'neutral' : 'success'}>
                        {rule.statusCode}
                        {rule.enabled === false ? ' · off' : ''}
                      </StatusPill>
                    </td>
                    <td
                      style={{
                        padding: '10px 12px',
                        fontSize: '13px',
                        color: operatorPalette.light.muted,
                      }}
                    >
                      {rule.match}
                    </td>
                    <td
                      style={{
                        padding: '10px 12px',
                        fontSize: '13px',
                        color: operatorPalette.light.muted,
                      }}
                    >
                      {rule.hitCount || 0}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                      <button
                        disabled={saving}
                        onClick={() => handleEdit(rule)}
                        style={{
                          padding: '4px 8px',
                          background: '#e2e8f0',
                          border: 'none',
                          borderRadius: '4px',
                          marginRight: '6px',
                          cursor: 'pointer',
                          fontSize: '12px',
                        }}
                      >
                        Edit
                      </button>
                      <ConfirmDestructive
                        triggerLabel="Delete"
                        disabled={saving}
                        scope={`Redirect from ${rule.fromPath}`}
                        consequence={`Visitors to this path will no longer be sent to ${rule.toPath} by this rule.`}
                        confirmLabel="Delete redirect"
                        onConfirm={() => handleDelete(rule)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
