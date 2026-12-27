'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { isLocalRepairHref } from '../public/rendered-audit-repair'

import { SOURCE_LABELS, type LaunchFindingView, type LaunchReport } from '../site-health/contracts'
import {
  DetailContainer,
  EmptyState,
  ErrorState,
  SectionHeader,
  StatusPill,
  WorkspaceHeader,
} from './primitives'

/**
 * SITE-03 CX-03 — Site Health / launch control center.
 *
 * One customer-facing surface over the engines that already exist:
 * the quality findings store, the DISC-05 rendered audit, indexing,
 * publish state, canonical forms, starter provenance and the HTTPS
 * diagnosis. Launch blockers are listed with the page they affect
 * and a link to the surface that owns the repair; by the quality
 * contract they cannot be acknowledged away from here (or anywhere)
 * — they clear when the problem is fixed and a re-check no longer
 * finds it. Advisory findings can be acknowledged with a reason.
 */

const severityTone = (finding: LaunchFindingView) =>
  finding.severity === 'publication_blocking'
    ? 'danger'
    : finding.severity === 'warning'
      ? 'warning'
      : 'neutral'

const severityLabel = (finding: LaunchFindingView) =>
  finding.severity === 'publication_blocking'
    ? 'Launch blocker'
    : finding.severity.replace(/_/g, ' ')

function FindingRow({
  finding,
  onAcknowledged,
}: {
  finding: LaunchFindingView
  onAcknowledged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'ignore' | 'waive'>('ignore')
  const [reason, setReason] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const blocking = finding.severity === 'publication_blocking'
  const acknowledged = finding.status === 'ignored' || finding.status === 'waived'

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/admin/site-health/issues/${encodeURIComponent(finding.id)}/acknowledge`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            reason,
            ...(mode === 'waive' && expiresAt
              ? { expiresAt: new Date(expiresAt).toISOString() }
              : {}),
          }),
        },
      )
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        setError(body.error || 'Acknowledge failed.')
        return
      }
      setOpen(false)
      onAcknowledged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Acknowledge failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      style={{
        padding: '14px 16px',
        background: '#fff',
        border: '1px solid #e2e8f0',
        borderLeft: blocking ? '4px solid #dc2626' : '1px solid #e2e8f0',
        borderRadius: '6px',
      }}
    >
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <StatusPill tone={severityTone(finding)}>{severityLabel(finding)}</StatusPill>
        <span style={{ fontSize: '12px', color: '#64748b' }}>
          {SOURCE_LABELS[finding.source]}
          {finding.uncertain ? ' · evidence uncertain' : ''}
          {acknowledged ? ` · acknowledged (${finding.status})` : ''}
        </span>
        {finding.route ? (
          <span style={{ fontSize: '12px', color: '#475569', fontFamily: 'monospace' }}>
            {finding.route}
          </span>
        ) : null}
      </div>
      <p style={{ margin: '8px 0 4px', fontSize: '14px', color: '#0f172a' }}>{finding.message}</p>
      {finding.remediation ? (
        <p style={{ margin: '0 0 4px', fontSize: '13px', color: '#334155' }}>
          <strong>Fix:</strong> {finding.remediation}
        </p>
      ) : null}
      {finding.ignoredReason ? (
        <p style={{ margin: '0 0 4px', fontSize: '13px', color: '#64748b' }}>
          <strong>Acknowledged because:</strong> {finding.ignoredReason}
        </p>
      ) : null}
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginTop: '8px' }}>
        {isLocalRepairHref(finding.repairUrl) ? (
          <a href={finding.repairUrl} style={{ fontSize: '13px', fontWeight: 600 }}>
            Go to the repair →
          </a>
        ) : null}
        {blocking ? (
          <span style={{ fontSize: '12px', color: '#991b1b' }}>
            Launch blockers clear only when the problem is fixed and a re-check no longer finds it —
            they cannot be acknowledged away.
          </span>
        ) : acknowledged ? null : (
          <button
            onClick={() => setOpen((value) => !value)}
            style={{
              fontSize: '12px',
              padding: '4px 10px',
              border: '1px solid #cbd5e1',
              background: '#f8fafc',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
          >
            {open ? 'Cancel' : 'Acknowledge with a reason'}
          </button>
        )}
      </div>
      {open && !blocking ? (
        <div
          style={{
            marginTop: '10px',
            padding: '10px',
            background: '#f8fafc',
            borderRadius: '6px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <label style={{ fontSize: '13px' }}>
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value as 'ignore' | 'waive')}
              style={{ marginLeft: '8px' }}
            >
              <option value="ignore">This is a false positive (ignore)</option>
              <option value="waive">Accept this for now (owner waiver)</option>
            </select>
          </label>
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why is this finding acceptable or wrong? This is recorded."
            rows={2}
            style={{ width: '100%', fontSize: '13px' }}
          />
          {mode === 'waive' ? (
            <label style={{ fontSize: '13px' }}>
              Waiver expires
              <input
                type="date"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                style={{ marginLeft: '8px' }}
              />
            </label>
          ) : null}
          {error ? <ErrorState message={error} /> : null}
          <button
            onClick={() => void submit()}
            disabled={busy || !reason.trim() || (mode === 'waive' && !expiresAt)}
            style={{
              alignSelf: 'flex-start',
              padding: '6px 14px',
              background: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              fontWeight: 600,
              cursor: 'pointer',
              fontSize: '13px',
            }}
          >
            {busy ? 'Recording…' : 'Record acknowledgement'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default function LaunchControlCenter() {
  const [report, setReport] = useState<LaunchReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/site-health')
      const body = (await res.json().catch(() => ({}))) as LaunchReport & { error?: string }
      if (!res.ok) {
        setError(body.error || 'The launch report could not be loaded.')
        return
      }
      setError(null)
      setReport(body)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The launch report could not be loaded.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const runChecks = async () => {
    setRunning(true)
    try {
      const res = await fetch('/api/admin/site-health/run', { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as {
        report?: LaunchReport
        error?: string
      }
      if (!res.ok || !body.report) {
        setError(body.error || 'The launch checks could not run.')
        return
      }
      setError(null)
      setReport(body.report)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The launch checks could not run.')
    } finally {
      setRunning(false)
    }
  }

  const stateBanner =
    report?.state === 'blocked'
      ? {
          background: '#fef2f2',
          border: '1px solid #fca5a5',
          color: '#991b1b',
          text: `Not ready to launch — ${report.counts.blocking} launch blocker${report.counts.blocking === 1 ? '' : 's'} to fix.`,
        }
      : report?.state === 'attention'
        ? {
            background: '#fffbeb',
            border: '1px solid #f59e0b',
            color: '#92400e',
            text: `Nearly there — no launch blockers, but ${report.counts.advisoriesOpen} advisor${report.counts.advisoriesOpen === 1 ? 'y' : 'ies'} and the checklist below still need attention.`,
          }
        : report
          ? {
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              color: '#166534',
              text: 'No launch blockers and no open advisories. The automated checks pass — they cover only part of what makes a site good, so give the pages themselves a final read before you announce.',
            }
          : null

  return (
    <div
      style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto', fontFamily: 'sans-serif' }}
    >
      <WorkspaceHeader
        title="Site Health & Launch"
        purpose="One preflight for going live — and the same surface for day-two health afterwards. It gathers the quality findings, rendered audit, indexing state, forms and publish state that already exist, and adds the launch checks none of them owned."
        actions={
          <button
            data-primary-task
            onClick={() => void runChecks()}
            disabled={running}
            style={{
              padding: '10px 20px',
              background: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              fontWeight: '600',
              cursor: 'pointer',
              fontSize: '14px',
            }}
          >
            {running ? 'Running launch checks…' : 'Run launch checks'}
          </button>
        }
      />
      {error ? (
        <div style={{ marginBottom: '16px' }}>
          <ErrorState message={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {!report && !error ? (
        <EmptyState>Loading the launch report…</EmptyState>
      ) : report ? (
        <>
          {stateBanner ? (
            <div
              style={{
                marginBottom: '16px',
                padding: '12px 16px',
                borderRadius: '8px',
                fontSize: '14px',
                background: stateBanner.background,
                border: stateBanner.border,
                color: stateBanner.color,
              }}
            >
              <strong>{stateBanner.text}</strong>{' '}
              <span>
                {report.mode === 'live'
                  ? 'This site has published pages, so this is its post-launch health view.'
                  : 'Nothing is published yet — this is the pre-launch checklist.'}{' '}
                {report.lastPreflightAt
                  ? `Launch checks last ran ${new Date(report.lastPreflightAt).toLocaleString()}.`
                  : 'The launch checks have not run yet — run them to check starter content, forms and draft privacy.'}
              </span>
            </div>
          ) : null}

          <SectionHeader>Launch checklist</SectionHeader>
          <DetailContainer>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <tbody>
                {report.checks.map((check) => (
                  <tr key={check.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '8px', fontWeight: 600 }}>{check.label}</td>
                    <td style={{ padding: '8px' }}>
                      <StatusPill
                        tone={
                          check.state === 'pass'
                            ? 'success'
                            : check.state === 'attention'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {check.state}
                      </StatusPill>
                    </td>
                    <td style={{ padding: '8px', color: '#334155' }}>{check.detail}</td>
                    <td style={{ padding: '8px' }}>
                      {check.repairUrl ? <a href={check.repairUrl}>Open settings</a> : null}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td style={{ padding: '8px', fontWeight: 600 }}>Sitemap & robots</td>
                  <td style={{ padding: '8px' }}>
                    <StatusPill tone={report.indexing.robotsDisallowsAll ? 'warning' : 'success'}>
                      {report.indexing.robotsDisallowsAll ? 'crawlers blocked' : 'open'}
                    </StatusPill>
                  </td>
                  <td style={{ padding: '8px', color: '#334155' }}>{report.indexing.note}</td>
                  <td style={{ padding: '8px' }}>
                    <a href={report.indexing.centerUrl}>Indexing Center</a>
                  </td>
                </tr>
                <tr>
                  <td style={{ padding: '8px', fontWeight: 600 }}>Domain & HTTPS</td>
                  <td style={{ padding: '8px' }}>
                    <StatusPill
                      tone={
                        report.domain.state === 'observed-ok'
                          ? 'success'
                          : report.domain.state === 'attention'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {report.domain.state.replace(/-/g, ' ')}
                    </StatusPill>
                  </td>
                  <td style={{ padding: '8px', color: '#334155' }}>
                    {report.domain.note}
                    {report.domain.findings.map((finding) => (
                      <div key={finding.code} style={{ marginTop: '6px' }}>
                        {finding.explanation} <em>Next: {finding.nextAction}</em>
                      </div>
                    ))}
                  </td>
                  <td style={{ padding: '8px' }}>
                    <a href={report.domain.repairUrl}>Site settings</a>
                  </td>
                </tr>
              </tbody>
            </table>
          </DetailContainer>

          <SectionHeader>Findings ({report.findings.length})</SectionHeader>
          {report.findings.length === 0 ? (
            <EmptyState>
              No open findings. Run the launch checks, and the rendered audit in the Rendered
              Quality center, to refresh this list.
            </EmptyState>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {report.findings.map((finding) => (
                <FindingRow key={finding.id} finding={finding} onAcknowledged={() => void load()} />
              ))}
            </div>
          )}
          {report.acknowledged.length > 0 ? (
            <>
              <SectionHeader>Acknowledged ({report.acknowledged.length})</SectionHeader>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {report.acknowledged.map((finding) => (
                  <FindingRow
                    key={finding.id}
                    finding={finding}
                    onAcknowledged={() => void load()}
                  />
                ))}
              </div>
            </>
          ) : null}

          <SectionHeader>Pending changes ({report.pages.pendingChanges.length})</SectionHeader>
          {report.pages.pendingChanges.length === 0 ? (
            <EmptyState>
              Every page matches what is published — {report.pages.published} published,{' '}
              {report.pages.drafts} draft.
            </EmptyState>
          ) : (
            <DetailContainer>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '8px' }}>Page</th>
                    <th style={{ padding: '8px' }}>State</th>
                    <th style={{ padding: '8px' }}>Revisions</th>
                    <th style={{ padding: '8px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {report.pages.pendingChanges.map((change) => (
                    <tr key={change.layoutId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '8px', fontFamily: 'monospace' }}>{change.path}</td>
                      <td style={{ padding: '8px' }}>
                        {change.kind === 'never-published'
                          ? 'Never published'
                          : 'Edits not yet published'}
                      </td>
                      <td style={{ padding: '8px' }}>
                        draft r{change.revision}
                        {change.publishedRevision !== null
                          ? ` · live r${change.publishedRevision}`
                          : ''}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <a href={change.builderUrl}>Open in builder</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DetailContainer>
          )}

          <SectionHeader>Forms ({report.forms.length})</SectionHeader>
          {report.forms.length === 0 ? (
            <EmptyState>No public forms on this site.</EmptyState>
          ) : (
            <DetailContainer>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '8px' }}>Form</th>
                    <th style={{ padding: '8px' }}>Used on</th>
                    <th style={{ padding: '8px' }}>Intake</th>
                    <th style={{ padding: '8px' }}>Live</th>
                    <th style={{ padding: '8px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {report.forms.map((form) => (
                    <tr key={form.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '8px' }}>{form.name}</td>
                      <td style={{ padding: '8px' }}>
                        {form.referencedBy.length
                          ? form.referencedBy.join(', ')
                          : (form.publicPath ?? '—')}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <StatusPill tone={form.intakeConfigured ? 'success' : 'danger'}>
                          {form.intakeConfigured ? 'configured' : 'missing'}
                        </StatusPill>
                      </td>
                      <td style={{ padding: '8px' }}>
                        <StatusPill tone={form.live ? 'success' : 'danger'}>
                          {form.live ? 'live' : 'not live'}
                        </StatusPill>
                        {form.liveProblem ? (
                          <div style={{ color: '#64748b', marginTop: '4px' }}>
                            {form.liveProblem}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <a href={form.repairUrl}>Open form</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DetailContainer>
          )}

          <SectionHeader>After launch</SectionHeader>
          <DetailContainer>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <tbody>
                <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px', fontWeight: 600 }}>Rendered audit</td>
                  <td style={{ padding: '8px', color: '#334155' }}>
                    {report.postLaunch.lastRenderedAuditAt
                      ? `Last ran ${new Date(report.postLaunch.lastRenderedAuditAt).toLocaleString()}. Broken links and page problems from the crawl appear in Findings above.`
                      : 'Has not run yet. The crawl checks the real pages visitors receive — links, titles, canonicals.'}
                  </td>
                  <td style={{ padding: '8px' }}>
                    <Link href="/admin/rendered-quality">Rendered Quality</Link>
                  </td>
                </tr>
                <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px', fontWeight: 600 }}>Held form submissions</td>
                  <td style={{ padding: '8px', color: '#334155' }}>
                    {report.postLaunch.heldSubmissions === null
                      ? 'Unknown — the forms module is not enabled.'
                      : report.postLaunch.heldSubmissions === 0
                        ? 'None. Submissions whose delivery failed would wait here for review.'
                        : `${report.postLaunch.heldSubmissions} submission(s) are held after repeated delivery failures — review them so no lead is lost.`}
                  </td>
                  <td style={{ padding: '8px' }}>
                    <Link href="/admin/collections/form-submissions">Submissions</Link>
                  </td>
                </tr>
                <tr style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px', fontWeight: 600 }}>Indexing failures</td>
                  <td style={{ padding: '8px', color: '#334155' }}>
                    {report.postLaunch.failedIndexingEvents === null
                      ? 'Unknown.'
                      : report.postLaunch.failedIndexingEvents === 0
                        ? 'None recorded.'
                        : `${report.postLaunch.failedIndexingEvents} indexing change(s) failed to submit.`}
                  </td>
                  <td style={{ padding: '8px' }}>
                    <a href={report.indexing.centerUrl}>Indexing Center</a>
                  </td>
                </tr>
                <tr>
                  <td style={{ padding: '8px', fontWeight: 600 }}>
                    {report.postLaunch.restoreDrill.label}
                  </td>
                  <td style={{ padding: '8px', color: '#334155' }}>
                    {report.postLaunch.restoreDrill.note}
                  </td>
                  <td style={{ padding: '8px' }}>
                    <a href={report.postLaunch.restoreDrill.href}>Operations</a>
                  </td>
                </tr>
              </tbody>
            </table>
          </DetailContainer>
          <p style={{ fontSize: '12px', color: '#64748b', marginTop: '16px' }}>
            About these checks: automated checks cover links, metadata, forms, publish state and
            configuration. They do not prove a page reads well, looks right on every phone, or is
            fully accessible — no scanner can. Findings marked “evidence uncertain” are the engines
            saying so themselves.
          </p>
        </>
      ) : null}
    </div>
  )
}
