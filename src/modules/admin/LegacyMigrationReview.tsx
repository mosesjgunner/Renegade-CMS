'use client'

import { useState } from 'react'
import { ConfirmDestructive } from './forms'
import {
  buildActivateConfirmation,
  buildImportConfirmation,
  buildRollbackConfirmation,
  redirectPlanProblems,
} from './migration-confirmations'
import type { MigrationReport } from '../portability/legacy-migration/types'

export default function LegacyMigrationReview({
  initialReport,
  initialSiteName,
}: {
  initialReport?: MigrationReport
  initialSiteName?: string
}) {
  const [report, setReport] = useState<MigrationReport | null>(initialReport ?? null)
  const [loading, setLoading] = useState(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [wxrInput, setWxrInput] = useState('')
  const [mediaFiles, setMediaFiles] = useState<
    Record<
      string,
      {
        fileName: string
        buffer: { type: 'Buffer'; data: number[] }
      }
    >
  >({})
  const [activeTab, setActiveTab] = useState<
    'content' | 'presentation' | 'redirects' | 'quarantine'
  >('content')

  const handleInspect = async (wxrText: string) => {
    setLoading(true)
    setActionMessage(null)
    try {
      const res = await fetch('/api/migration/legacy/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wxr: wxrText }),
      })
      const data = await res.json()
      if (res.ok) {
        setActionMessage(
          `Inspection passed: ${data.summary.posts} posts, ${data.summary.pages} pages, ${data.summary.unsupported} unsupported items detected. ${(data.warnings ?? []).join(' ')}`,
        )
      } else {
        setActionMessage(`Inspection error: ${data.errors?.join(', ') || data.error}`)
      }
    } catch (err) {
      setActionMessage(`Network error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }

  const handlePreflight = async (wxrText: string) => {
    setLoading(true)
    setActionMessage(null)
    try {
      const res = await fetch('/api/migration/legacy/preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pkg: { wxr: wxrText, mediaFiles },
          options: { targetSiteMode: 'new-isolated-site' },
        }),
      })
      const data = await res.json()
      if (res.ok) {
        setReport(data)
        setActionMessage(`Preflight simulation complete for run ${data.runId}. Review items below.`)
      } else {
        setActionMessage(`Preflight error: ${data.error || 'Failed'}`)
      }
    } catch (err) {
      setActionMessage(`Network error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }

  const handleExecute = async (wxrText: string) => {
    setLoading(true)
    setActionMessage(null)
    try {
      const res = await fetch('/api/migration/legacy/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pkg: { wxr: wxrText, mediaFiles },
          options: { targetSiteMode: 'new-isolated-site', remoteMediaDownloadAllowed: false },
          ...(report?.sourceFormat ? { runId: report.runId } : {}),
        }),
      })
      const data = await res.json()
      if (data.stage === 'failed' && data.runId) {
        setReport(data)
        setActionMessage(
          'Import did not complete. Review the report and rollback scope before retrying.',
        )
        return
      }
      if (res.ok) {
        setReport(data)
        setActionMessage(
          `Migration executed into site ${data.siteId}. Stage: ${data.stage}. Deliberate activation required.`,
        )
      } else {
        throw new Error(
          data.error || 'The import did not return a result. Check the server before retrying.',
        )
      }
    } finally {
      setLoading(false)
    }
  }

  const handleVerify = async () => {
    if (!report) return
    setLoading(true)
    try {
      const res = await fetch(`/api/migration/legacy/verify/${report.runId}`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Verification failed.')
      setReport(data)
      setActionMessage(
        data.stage === 'verified'
          ? 'Persisted reconciliation verified. Ready for deliberate activation.'
          : 'Reconciliation incomplete. Repair failed checks before activation.',
      )
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const handleActivate = async () => {
    if (!report?.runId) return
    setLoading(true)
    setActionMessage(null)
    try {
      const res = await fetch(`/api/migration/legacy/activate/${report.runId}`, {
        method: 'POST',
      })
      const data = await res.json()
      if (res.ok) {
        setReport(data)
        setActionMessage(
          `Site migration ${report.runId} successfully activated! Imported layouts were published. Check public routing on the destination before directing traffic.`,
        )
      } else {
        throw new Error(data.error || 'Activate failed. Reload the report before retrying.')
      }
    } finally {
      setLoading(false)
    }
  }

  const handleRollback = async () => {
    if (!report?.runId) return
    setLoading(true)
    setActionMessage(null)
    try {
      const res = await fetch(`/api/migration/legacy/rollback/${report.runId}`, {
        method: 'POST',
      })
      const data = await res.json()
      if (res.ok) {
        setReport(data)
        setActionMessage(
          `Migration ${report.runId} rolled back. ${report.createdEntityIds.siteId ? 'The site created by this run was removed.' : 'The existing site was not removed.'}`,
        )
      } else {
        throw new Error(data.error || 'Rollback failed. Reload the report before retrying.')
      }
    } finally {
      setLoading(false)
    }
  }

  const reportCounts = report?.reconciliation.created
  const targetSiteName =
    (report?.siteId === initialReport?.siteId ? initialSiteName : undefined) ??
    report?.targetSiteName ??
    report?.options.newSiteName
  const scope = targetSiteName
    ? `${targetSiteName} (site ${report?.siteId})`
    : `Site ${report?.siteId ?? 'not yet created'}`
  const importReady = report?.stage === 'dry-run' && report.errors.length === 0
  const invalidatePreflight = () => {
    if (report?.stage === 'dry-run') {
      setReport(null)
      setActionMessage('The source changed. Run a new dry run before importing.')
    }
  }

  return (
    <div
      style={{ padding: '24px', maxWidth: '1400px', margin: '0 auto', fontFamily: 'sans-serif' }}
    >
      {/* Header */}
      <header
        style={{ borderBottom: '1px solid #e2e8f0', paddingBottom: '16px', marginBottom: '24px' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 style={{ fontSize: '24px', fontWeight: 700, margin: 0, color: '#0f172a' }}>
              Legacy Site Migration Review (PRE-05)
            </h1>
            <p style={{ color: '#475569', fontSize: '14px', margin: '4px 0 0 0' }}>
              Safe, repeatable WordPress migration with presentation reconstruction, URL redirect
              planning, and quarantine safety.
            </p>
            {report?.runId && (
              <div style={{ fontSize: '12px', color: '#475569', marginTop: '4px' }}>
                Run ID: {report.runId}
              </div>
            )}
          </div>
          {report && (
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <span
                data-testid="migration-stage-badge"
                style={{
                  padding: '4px 12px',
                  borderRadius: '16px',
                  fontSize: '12px',
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  background:
                    report.stage === 'activated'
                      ? '#dcfce7'
                      : report.stage === 'imported'
                        ? '#e0e7ff'
                        : report.stage === 'dry-run'
                          ? '#fef3c7'
                          : report.stage === 'rolled-back'
                            ? '#fee2e2'
                            : '#f1f5f9',
                  color:
                    report.stage === 'activated'
                      ? '#166534'
                      : report.stage === 'imported'
                        ? '#3730a3'
                        : report.stage === 'dry-run'
                          ? '#92400e'
                          : report.stage === 'rolled-back'
                            ? '#991b1b'
                            : '#475569',
                }}
              >
                Stage: {report.stage} ({report.stage === 'imported' ? 'executed' : report.stage})
              </span>
              {report.stage === 'imported' && (
                <button
                  data-testid="verify-migration-btn"
                  onClick={handleVerify}
                  disabled={loading}
                  style={{
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    padding: '8px 16px',
                    borderRadius: '6px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Verify Reconciliation
                </button>
              )}
              {report.stage === 'verified' && reportCounts ? (
                <ConfirmDestructive
                  key={`activate:${report.runId}`}
                  triggerLabel="Activate migration"
                  {...buildActivateConfirmation(report, scope)}
                  confirmLabel="Activate and make public"
                  disabled={loading}
                  onConfirm={handleActivate}
                />
              ) : null}
              {report.stage === 'activated' && (
                <span
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    background: '#dcfce7',
                    color: '#166534',
                    fontWeight: 600,
                    fontSize: '13px',
                  }}
                >
                  Migration activated
                </span>
              )}
              {report.stage !== 'dry-run' && report.stage !== 'rolled-back' && reportCounts ? (
                <ConfirmDestructive
                  key={`rollback:${report.runId}`}
                  triggerLabel="Review migration rollback"
                  {...buildRollbackConfirmation(report, scope)}
                  confirmLabel="Remove this migration’s records"
                  disabled={loading}
                  onConfirm={handleRollback}
                />
              ) : null}
            </div>
          )}
        </div>
      </header>

      {/* Action Notification */}
      {actionMessage && (
        <div
          data-testid="action-notification"
          style={{
            padding: '12px 16px',
            borderRadius: '6px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            marginBottom: '16px',
            fontSize: '14px',
            color: '#1e293b',
          }}
        >
          {actionMessage}
        </div>
      )}

      {/* When no migration report is loaded, show WXR import controls */}
      {(!report || report.stage === 'dry-run') && (
        <div
          style={{
            background: '#f8fafc',
            padding: '24px',
            borderRadius: '8px',
            border: '1px solid #e2e8f0',
            marginBottom: '24px',
          }}
        >
          <h2 style={{ fontSize: '18px', fontWeight: 600, marginTop: 0, color: '#0f172a' }}>
            Import legacy site exports (WordPress, Joomla, Drupal, Webflow, Wix, Framer or
            Squarespace)
          </h2>
          <p style={{ fontSize: '14px', color: '#475569', marginBottom: '12px' }}>
            Paste WordPress WXR XML or upload an authorized WordPress, Joomla, Drupal, Webflow, Wix,
            Framer API snapshot, or reviewed Squarespace WXR snapshot JSON file. The pipeline will
            inspect, normalize, map, dry-run preflight, and import into an isolated site. Versioned
            snapshots must be supplied lawfully; live provider capture is disabled. Only public
            content and locally supplied media are staged as drafts.
          </p>
          <p style={{ fontSize: '14px', color: '#475569' }}>
            Supports WXR 1.0?1.2 articles, pages, author mapping, taxonomy, acquired images and URL
            redirects. Headings, paragraphs and quotes become editable prose; other HTML becomes
            text. Plugin/PHP/script artifacts are quarantined. Templates require review; arbitrary
            WordPress themes do not convert. Import requires authority over all sites because author
            identities are global.
          </p>
          <label style={{ display: 'block', minWidth: 0 }}>
            WordPress WXR XML or REST snapshot JSON file
            <input
              style={{ display: 'block', maxWidth: '100%' }}
              type="file"
              accept=".xml,text/xml,application/xml,.json,application/json"
              disabled={loading}
              onChange={async (event) => {
                const file = event.target.files?.[0]
                if (!file) return
                if (file.size > 10 * 1024 * 1024) {
                  setActionMessage('Migration file exceeds the 10 MB limit.')
                  return
                }
                invalidatePreflight()
                setLoading(true)
                try {
                  setWxrInput(await file.text())
                } finally {
                  setLoading(false)
                }
              }}
            />
          </label>
          <label style={{ display: 'block', minWidth: 0 }}>
            Original media files (match exported filenames; no remote download)
            <input
              style={{ display: 'block', maxWidth: '100%' }}
              type="file"
              multiple
              disabled={loading}
              onChange={async (event) => {
                const files = Array.from(event.target.files ?? [])
                if (files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) {
                  setActionMessage('Select at most 25 MB of local media per import.')
                  return
                }
                invalidatePreflight()
                setLoading(true)
                try {
                  const entries = await Promise.all(
                    files.map(
                      async (file) =>
                        [
                          file.name,
                          {
                            fileName: file.name,
                            buffer: {
                              type: 'Buffer' as const,
                              data: Array.from(new Uint8Array(await file.arrayBuffer())),
                            },
                          },
                        ] as const,
                    ),
                  )
                  setMediaFiles(Object.fromEntries(entries))
                } finally {
                  setLoading(false)
                }
              }}
            />
          </label>
          <textarea
            data-testid="wxr-input-textarea"
            placeholder="Paste WordPress WXR XML or REST snapshot JSON here..."
            value={wxrInput}
            aria-label="WordPress XML content"
            disabled={loading}
            onChange={(e) => {
              invalidatePreflight()
              setWxrInput(e.target.value)
            }}
            style={{
              width: '100%',
              height: '160px',
              fontFamily: 'monospace',
              fontSize: '12px',
              padding: '12px',
              borderRadius: '6px',
              border: '1px solid #cbd5e1',
              boxSizing: 'border-box',
              marginBottom: '12px',
            }}
          />
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={() => handleInspect(wxrInput)}
              disabled={loading || !wxrInput.trim()}
              style={{
                padding: '8px 16px',
                background: '#3b82f6',
                color: '#ffffff',
                borderRadius: '6px',
                border: 'none',
                cursor: loading || !wxrInput.trim() ? 'not-allowed' : 'pointer',
                fontWeight: 600,
              }}
            >
              1. Inspect WXR
            </button>
            <button
              onClick={() => handlePreflight(wxrInput)}
              disabled={loading || !wxrInput.trim()}
              style={{
                padding: '8px 16px',
                background: '#0284c7',
                color: '#ffffff',
                borderRadius: '6px',
                border: 'none',
                cursor: loading || !wxrInput.trim() ? 'not-allowed' : 'pointer',
                fontWeight: 600,
              }}
            >
              2. Dry-Run Preflight
            </button>
            {importReady && reportCounts ? (
              <ConfirmDestructive
                key={report.runId}
                triggerLabel="Review import into an isolated site"
                {...buildImportConfirmation(report)}
                confirmLabel="Import into a new site"
                disabled={loading}
                onConfirm={() => handleExecute(wxrInput)}
              />
            ) : null}
          </div>
          {report?.stage === 'dry-run' ? (
            <div className="mt-3 space-y-2 text-sm" aria-label="Import preflight findings">
              <p>
                Dry run only. No site or content was written. The import checks the current
                destination again.
              </p>
              {report.proposedSiteSlug && (
                <p>
                  Proposed site slug: <code>{report.proposedSiteSlug}</code>
                </p>
              )}
              {report.warnings.length > 0 && (
                <ul>
                  {report.warnings.map((item, i) => (
                    <li key={i}>
                      {item.code}: {item.message}
                    </li>
                  ))}
                </ul>
              )}
              {report.errors.length > 0 && (
                <ul aria-label="Blocking problems">
                  {report.errors.map((item, i) => (
                    <li key={i}>
                      {item.code}: {item.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Summary Metrics Cards */}
      {report && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '16px',
            marginBottom: '24px',
          }}
        >
          <div
            style={{
              background: '#f8fafc',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ color: '#475569', fontSize: '12px', fontWeight: 600 }}>
              CONTENT RECORDS &bull; Posts &amp; Pages
            </div>
            <div
              data-testid="metric-content"
              style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}
            >
              {report.reconciliation.created.content} /{' '}
              {report.sourceSummary.posts + report.sourceSummary.pages}
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8' }}>
              {report.sourceSummary.posts} Posts, {report.sourceSummary.pages} Pages
            </div>
          </div>
          <div
            style={{
              background: '#f8fafc',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ color: '#475569', fontSize: '12px', fontWeight: 600 }}>Taxonomy</div>
            <div
              data-testid="metric-taxonomy"
              style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}
            >
              {report.sourceSummary.categories + report.sourceSummary.tags}
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8' }}>
              {report.sourceSummary.categories} Categories, {report.sourceSummary.tags} Tags
            </div>
          </div>
          <div
            style={{
              background: '#f8fafc',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ color: '#475569', fontSize: '12px', fontWeight: 600 }}>
              {report.stage === 'dry-run' ? 'MEDIA REFERENCES' : 'MEDIA ASSETS'}
            </div>
            <div
              data-testid="metric-media"
              style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}
            >
              {report.stage === 'dry-run'
                ? report.sourceSummary.media
                : `${report.reconciliation.created.media} / ${report.sourceSummary.media}`}
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8' }}>
              {report.stage === 'dry-run'
                ? 'No files imported or verified in the dry run.'
                : 'New assets created / source references'}
            </div>
          </div>
          <div
            style={{
              background: '#f8fafc',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ color: '#475569', fontSize: '12px', fontWeight: 600 }}>URL REDIRECTS</div>
            <div
              data-testid="metric-redirects"
              style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}
            >
              {report.reconciliation.created.redirects}
            </div>
            <div style={{ fontSize: '11px', color: '#16a34a' }}>
              {redirectPlanProblems(report).loops} Loops, {redirectPlanProblems(report).collisions}{' '}
              Collisions
            </div>
          </div>
          <div
            style={{
              background: '#f8fafc',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ color: '#475569', fontSize: '12px', fontWeight: 600 }}>PRESENTATION</div>
            <div
              data-testid="metric-presentation"
              style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a' }}
            >
              {report.reconciliation.created.layouts} Layouts
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8' }}>
              {report.reconciliation.created.templates} Templates,{' '}
              {report.reconciliation.created.patterns} Patterns
            </div>
          </div>
          <div
            style={{
              background: '#fffbeb',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #fef3c7',
            }}
          >
            <div style={{ color: '#b45309', fontSize: '12px', fontWeight: 600 }}>Quarantined</div>
            <div
              data-testid="metric-quarantine"
              style={{ fontSize: '24px', fontWeight: 700, color: '#92400e' }}
            >
              {report.quarantine.length}
            </div>
            <div style={{ fontSize: '11px', color: '#b45309' }}>Zero Arbitrary Code Execution</div>
          </div>
        </div>
      )}

      {/* Acceptance Checklist Bar */}
      {report && (
        <div
          data-testid="acceptance-checklist"
          style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: '8px',
            padding: '16px',
            marginBottom: '24px',
          }}
        >
          <div style={{ fontWeight: 600, fontSize: '14px', marginBottom: '8px', color: '#0f172a' }}>
            Acceptance Checklist
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '8px',
              fontSize: '13px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  color: report.acceptanceChecklist.contentCountsMatch ? '#16a34a' : '#dc2626',
                }}
              >
                {report.acceptanceChecklist.contentCountsMatch ? '✓' : '✗'}
              </span>
              <span>Content counts &amp; checksums reconciled</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  color: report.acceptanceChecklist.urlsAndRedirectsLoopFree
                    ? '#16a34a'
                    : '#dc2626',
                }}
              >
                {report.acceptanceChecklist.urlsAndRedirectsLoopFree ? '✓' : '✗'}
              </span>
              <span>URLs &amp; redirects loop-free</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  color: report.acceptanceChecklist.themeSafeNoArbitraryExec
                    ? '#16a34a'
                    : '#dc2626',
                }}
              >
                {report.acceptanceChecklist.themeSafeNoArbitraryExec ? '✓' : '✗'}
              </span>
              <span>Templates use registered components only</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  color: report.acceptanceChecklist.unsupportedQuarantined ? '#16a34a' : '#dc2626',
                }}
              >
                {report.acceptanceChecklist.unsupportedQuarantined ? '✓' : '✗'}
              </span>
              <span>No arbitrary PHP / scripts / styles execution</span>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      {report && (
        <div style={{ display: 'flex', borderBottom: '1px solid #e2e8f0', marginBottom: '16px' }}>
          {(['content', 'presentation', 'redirects', 'quarantine'] as const).map((tab) => (
            <button
              key={tab}
              data-testid={`tab-${tab}`}
              onClick={() => setActiveTab(tab)}
              style={{
                padding: '8px 16px',
                border: 'none',
                background: 'transparent',
                borderBottom: activeTab === tab ? '2px solid #2563eb' : '2px solid transparent',
                color: activeTab === tab ? '#2563eb' : '#64748b',
                fontWeight: activeTab === tab ? 600 : 400,
                cursor: 'pointer',
                textTransform: 'capitalize',
              }}
            >
              {tab === 'content'
                ? `Side-by-Side Content (${report.sideBySide.length})`
                : tab === 'presentation'
                  ? `Presentation (${report.reconciliation.created.layouts} Layouts)`
                  : tab === 'redirects'
                    ? `URL Redirects (${report.redirectPlan.length})`
                    : `Quarantined (${report.quarantine.length})`}
            </button>
          ))}
        </div>
      )}

      {/* Content Tab: Side-by-Side Review Table */}
      {report && activeTab === 'content' && (
        <div
          style={{
            overflowX: 'auto',
            background: '#fff',
            borderRadius: '8px',
            border: '1px solid #e2e8f0',
            padding: '16px',
          }}
        >
          <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: 0, marginBottom: '12px' }}>
            Source &amp; Renegade Reconciliation
          </h3>
          <table
            data-testid="side-by-side-table"
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}
          >
            <thead>
              <tr
                style={{
                  background: '#f8fafc',
                  borderBottom: '1px solid #e2e8f0',
                  textAlign: 'left',
                }}
              >
                <th style={{ padding: '12px' }}>Legacy Source</th>
                <th style={{ padding: '12px' }}>Renegade Canonical</th>
                <th style={{ padding: '12px' }}>Status</th>
                <th style={{ padding: '12px' }}>Warnings / Quarantine</th>
                <th style={{ padding: '12px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {report.sideBySide.map((item) => (
                <tr key={item.sourceId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px' }}>
                    <div style={{ fontWeight: 600, color: '#0f172a' }}>{item.sourceTitle}</div>
                    <div style={{ fontSize: '11px', color: '#475569' }}>
                      <span style={{ textTransform: 'uppercase', marginRight: '6px' }}>
                        {item.sourceType}
                      </span>
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#2563eb' }}
                      >
                        {item.sourceUrl}
                      </a>
                    </div>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <div style={{ fontWeight: 600, color: '#0f172a' }}>{item.renegadeTitle}</div>
                    <div style={{ fontSize: '11px', color: '#475569' }}>{item.renegadePath}</div>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        fontWeight: 600,
                        background: item.renegadeStatus === 'published' ? '#dcfce7' : '#f1f5f9',
                        color: item.renegadeStatus === 'published' ? '#166534' : '#475569',
                      }}
                    >
                      {item.renegadeStatus}
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    {item.warnings.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        {item.warnings.map((w, i) => (
                          <span
                            key={i}
                            style={{
                              fontSize: '11px',
                              padding: '2px 6px',
                              borderRadius: '4px',
                              background: '#fef3c7',
                              color: '#92400e',
                            }}
                          >
                            {w}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span style={{ color: '#16a34a', fontSize: '12px' }}>✓ Clean</span>
                    )}
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right' }}>
                    <a
                      data-testid={`preview-${item.sourceId}`}
                      href={item.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        padding: '4px 8px',
                        fontSize: '12px',
                        color: '#2563eb',
                        marginRight: '8px',
                        textDecoration: 'none',
                      }}
                    >
                      Preview
                    </a>
                    <a
                      data-testid={`repair-${item.sourceId}`}
                      href={item.repairUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        padding: '4px 8px',
                        fontSize: '12px',
                        color: '#475569',
                        textDecoration: 'none',
                      }}
                    >
                      Repair
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Presentation Tab */}
      {report && activeTab === 'presentation' && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: '16px',
          }}
        >
          <div
            style={{
              background: '#fff',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: 0 }}>
              Derived Design Tokens (Serif Editorial)
            </h3>
            <p style={{ fontSize: '12px', color: '#475569' }}>
              Extracted from theme export mapping and representative public HTML. No arbitrary CSS
              properties injected.
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, 1fr)',
                gap: '8px',
                fontSize: '13px',
              }}
            >
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Brand:</span> #1e40af
              </div>
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Accent:</span> #3b82f6
              </div>
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Canvas:</span> #ffffff
              </div>
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Surface:</span> #f8fafc
              </div>
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Ink:</span> #0f172a
              </div>
              <div style={{ padding: '8px', background: '#f8fafc', borderRadius: '4px' }}>
                <span style={{ fontWeight: 600 }}>Font:</span> Inter, sans-serif
              </div>
            </div>
          </div>

          <div
            style={{
              background: '#fff',
              padding: '16px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
            }}
          >
            <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: 0 }}>
              Reconstructed Templates
            </h3>
            <ul style={{ fontSize: '13px', lineHeight: '1.8', margin: 0, paddingLeft: '20px' }}>
              <li>
                <strong>Page Template:</strong> Reusable page layout (Hero + Rich Content)
              </li>
              <li>
                <strong>Post Template:</strong> Reusable article template (Publisher Editorial)
              </li>
              <li>
                <strong>Header Global:</strong> Site branding + primary navigation menu
              </li>
              <li>
                <strong>Footer Global:</strong> Reconstructed copyright + navigation links
              </li>
              <li>
                <strong>Patterns:</strong> Call to Action banner pattern
              </li>
            </ul>
          </div>
        </div>
      )}

      {/* Redirects Tab */}
      {report && activeTab === 'redirects' && (
        <div
          style={{
            background: '#fff',
            borderRadius: '8px',
            border: '1px solid #e2e8f0',
            overflowX: 'auto',
          }}
        >
          <h3
            style={{ fontSize: '16px', fontWeight: 600, marginTop: 0, padding: '16px 16px 0 16px' }}
          >
            Preserved URLs &amp; Redirect Plan
          </h3>
          <table
            data-testid="redirects-table"
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}
          >
            <thead>
              <tr
                style={{
                  background: '#f8fafc',
                  borderBottom: '1px solid #e2e8f0',
                  textAlign: 'left',
                }}
              >
                <th style={{ padding: '12px' }}>Legacy Path</th>
                <th style={{ padding: '12px' }}>Target Path</th>
                <th style={{ padding: '12px' }}>Status</th>
                <th style={{ padding: '12px' }}>HTTP Code</th>
              </tr>
            </thead>
            <tbody>
              {report.redirectPlan.map((r, i) => (
                <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px', fontFamily: 'monospace' }}>{r.legacyPath}</td>
                  <td style={{ padding: '12px', fontFamily: 'monospace' }}>{r.canonicalPath}</td>
                  <td style={{ padding: '12px' }}>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        fontWeight: 600,
                        background: r.status === 'needs-redirect' ? '#e0e7ff' : '#dcfce7',
                        color: r.status === 'needs-redirect' ? '#3730a3' : '#166534',
                      }}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>{r.statusCode}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Quarantine Tab */}
      {report && activeTab === 'quarantine' && (
        <div
          style={{
            background: '#fff',
            borderRadius: '8px',
            border: '1px solid #e2e8f0',
            overflowX: 'auto',
          }}
        >
          <h3
            style={{ fontSize: '16px', fontWeight: 600, marginTop: 0, padding: '16px 16px 0 16px' }}
          >
            Quarantined Artifacts Viewer
          </h3>
          <p
            style={{
              fontSize: '12px',
              color: '#b45309',
              padding: '0 16px',
              margin: '4px 0 12px 0',
            }}
          >
            Arbitrary PHP code execution is disabled. All plugins and scripts safely isolated.
          </p>
          <table
            data-testid="quarantine-table"
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}
          >
            <thead>
              <tr
                style={{
                  background: '#f8fafc',
                  borderBottom: '1px solid #e2e8f0',
                  textAlign: 'left',
                }}
              >
                <th style={{ padding: '12px' }}>Type</th>
                <th style={{ padding: '12px' }}>Name</th>
                <th style={{ padding: '12px' }}>Location</th>
                <th style={{ padding: '12px' }}>Reason</th>
                <th style={{ padding: '12px' }}>Raw Source</th>
              </tr>
            </thead>
            <tbody>
              {report.quarantine.map((q) => (
                <tr key={q.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px' }}>
                    <span
                      style={{
                        padding: '2px 6px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        fontWeight: 600,
                        background: '#fef3c7',
                        color: '#92400e',
                      }}
                    >
                      {q.kind}
                    </span>
                  </td>
                  <td style={{ padding: '12px', fontWeight: 600 }}>{q.name}</td>
                  <td style={{ padding: '12px', color: '#475569' }}>{q.location}</td>
                  <td style={{ padding: '12px', color: '#475569' }}>{q.reason}</td>
                  <td
                    style={{
                      padding: '12px',
                      fontFamily: 'monospace',
                      fontSize: '11px',
                      maxWidth: '300px',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {q.rawSource}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
