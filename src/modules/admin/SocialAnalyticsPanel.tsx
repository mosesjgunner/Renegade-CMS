'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-09 — analytics panel, mounted inside the Social Command
 * Center under listening (charter §7 SOI-09; gates A30–A33;
 * pre-clear adopted 2026-12-23).
 *
 * The honesty rules are the UI: every number wears its source
 * (platform-reported vs first-party), a metric a platform does
 * not report renders as "unavailable" with its reason — never
 * as 0 — reach is shown per network and never summed across
 * networks, care measures print their numerator / denominator /
 * sample, and the publish-time card shows its sample count and
 * confidence or says the data is insufficient. Solo-first: one
 * site's report, plain sections, no team furniture. Nothing
 * here sends anything; the only actions are poll, save, export,
 * summarize and settings.
 */

type MetricCell =
  | { status: 'reported'; value: number; observedAt: string }
  | { status: 'unavailable'; reason: string }

type CareMeasure = {
  status: string
  value: number | null
  numerator: number
  denominator: number
  sample: number
  median: number | null
  p90: number | null
  note?: string
}

type Report = {
  siteId: string
  window: { start: string; end: string }
  platform: {
    status: string
    reason?: string
    networks: Array<{
      network: string
      supportNote: string
      totals: Record<string, MetricCell>
      accountMetrics: Record<string, MetricCell>
      posts: Array<{ remoteId: string; publishedAt: string | null }>
    }>
  }
  care: {
    inboundVolume: number
    exclusions: { deletedItems: number; removedItems: number; staffNotes: number; note: string }
    measures: Record<string, CareMeasure>
  }
  firstParty:
    | { status: 'reported'; summary: { campaigns: Array<Record<string, never>> } }
    | { status: 'unavailable'; reason: string }
  benchmarks: {
    own: Array<{
      label: string
      network: string
      followersCount: number | null
      postsCount: number | null
    }>
    competitors: Array<{
      label: string
      network: string
      followersCount: number | null
      postsCount: number | null
    }>
    note: string
  }
  recommendations: {
    status: string
    best: { hour: number; samples: number; confidence: number | null } | null
    eligiblePosts: number
    note: string
  }
  settings: { weeklySummaryEnabled: boolean; xReadCapUsd: number | null }
}

const sectionStyle: React.CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: '8px',
  padding: '16px',
  marginTop: '24px',
  backgroundColor: '#fff',
}
const btnStyle: React.CSSProperties = {
  padding: '6px 12px',
  backgroundColor: '#475569',
  color: '#fff',
  border: 'none',
  borderRadius: '6px',
  fontWeight: 600,
  cursor: 'pointer',
  fontSize: '13px',
}
const chipStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '2px 8px',
  borderRadius: '999px',
  backgroundColor: '#e2e8f0',
  fontSize: '12px',
  fontWeight: 600,
}

const cellText = (cell: MetricCell | undefined): string =>
  !cell
    ? 'unavailable'
    : cell.status === 'reported'
      ? cell.value.toLocaleString()
      : `unavailable — ${cell.reason}`

const measureText = (measure: CareMeasure): string => {
  if (measure.status !== 'reported' || measure.value == null)
    return `${measure.status} (n=${measure.numerator}/${measure.denominator}, sample ${measure.sample})`
  const value =
    measure.median != null
      ? `median ${Math.round(measure.value)} min · p90 ${measure.p90 != null ? Math.round(measure.p90) : '—'} min`
      : `${(measure.value * 100).toFixed(1)}%`
  return `${value} (n=${measure.numerator}/${measure.denominator}, sample ${measure.sample})`
}

export default function SocialAnalyticsPanel() {
  const [reports, setReports] = useState<Report[]>([])
  const [siteId, setSiteId] = useState<string>('')
  const [notice, setNotice] = useState<string>('')
  const [capDraft, setCapDraft] = useState<string>('')

  const report = reports.find((row) => row.siteId === siteId) ?? reports[0]

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/social/analytics')
      if (!response.ok) return
      const data = await response.json()
      const rows: Report[] = Array.isArray(data.reports) ? data.reports : []
      setReports(rows)
      if (rows.length && !siteId) setSiteId(rows[0]!.siteId)
    } catch {
      // Fail-soft: the command center stays usable when analytics is down.
    }
  }, [siteId])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!report) return
    try {
      const response = await fetch('/api/admin/social/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, siteId: report.siteId, ...extra }),
      })
      if (action === 'export-csv' && response.ok) {
        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = 'social-analytics.csv'
        link.click()
        URL.revokeObjectURL(url)
        setNotice('CSV exported — same numbers as this screen, unavailable stays unavailable.')
        return
      }
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setNotice(typeof data.error === 'string' ? data.error : 'Action failed.')
        return
      }
      setNotice(
        action === 'poll-now'
          ? 'Poll finished. Networks without an adapter stay unavailable — see each section’s note.'
          : action === 'summary-now'
            ? 'Weekly summary generated from aggregates only.'
            : action === 'save-report'
              ? 'Report saved.'
              : 'Settings saved.',
      )
      await load()
    } catch {
      setNotice('Action failed.')
    }
  }

  return (
    <section style={sectionStyle} aria-label="Social analytics">
      <h3 style={{ marginTop: 0 }}>Analytics</h3>
      <p style={{ fontSize: '13px', color: '#475569' }}>
        Your posts’ numbers from every connected network, your own site’s numbers, and your inbox’s
        service numbers — each labeled with where it came from. A number a platform doesn’t report
        shows as <strong>unavailable</strong>, never as zero, and reach is never added across
        networks.
      </p>
      {reports.length > 1 && (
        <label style={{ fontSize: '13px', marginRight: '8px' }}>
          Site{' '}
          <select value={report?.siteId ?? ''} onChange={(event) => setSiteId(event.target.value)}>
            {reports.map((row) => (
              <option key={row.siteId} value={row.siteId}>
                {row.siteId}
              </option>
            ))}
          </select>
        </label>
      )}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '8px 0' }}>
        <button type="button" style={btnStyle} onClick={() => void act('poll-now')}>
          Poll now
        </button>
        <button type="button" style={btnStyle} onClick={() => void act('save-report')}>
          Save report
        </button>
        <button type="button" style={btnStyle} onClick={() => void act('summary-now')}>
          Weekly summary now
        </button>
        <button type="button" style={btnStyle} onClick={() => void act('export-csv')}>
          Export CSV
        </button>
      </div>
      {notice && <p style={{ fontSize: '13px' }}>{notice}</p>}
      {!report && (
        <p style={{ fontSize: '13px' }}>No analytics scope is available for your account.</p>
      )}
      {report && (
        <>
          <p style={{ fontSize: '12px', color: '#64748b' }}>
            Window {report.window.start.slice(0, 10)} → {report.window.end.slice(0, 10)} ·{' '}
            <span style={chipStyle}>platform-reported</span> and{' '}
            <span style={chipStyle}>first-party</span> are labeled separately and never blended.
          </p>
          {report.platform.networks.map((network) => (
            <div key={network.network} style={{ marginTop: '12px' }}>
              <h4 style={{ margin: '8px 0' }}>
                {network.network} <span style={chipStyle}>platform-reported</span>
              </h4>
              <p style={{ fontSize: '12px', color: '#64748b' }}>{network.supportNote}</p>
              <ul style={{ fontSize: '13px', paddingLeft: '18px' }}>
                {Object.entries(network.totals).map(([metric, cell]) => (
                  <li key={metric}>
                    {metric}: {cellText(cell)}
                    {metric === 'reach' && cell.status === 'reported'
                      ? ' (sum of per-post reach — not unique people)'
                      : ''}
                  </li>
                ))}
                <li>followers: {cellText(network.accountMetrics.followersCount)}</li>
                <li>posts (profile): {cellText(network.accountMetrics.postsCount)}</li>
                <li>posts in window: {network.posts.length}</li>
              </ul>
            </div>
          ))}
          {report.platform.status === 'unavailable' && (
            <p style={{ fontSize: '13px' }}>{report.platform.reason}</p>
          )}
          <h4 style={{ marginBottom: '4px' }}>
            Inbox care <span style={chipStyle}>first-party</span>
          </h4>
          <ul style={{ fontSize: '13px', paddingLeft: '18px' }}>
            <li>inbound volume: {report.care.inboundVolume}</li>
            {Object.entries(report.care.measures).map(([name, measure]) => (
              <li key={name}>
                {name}: {measureText(measure)}
              </li>
            ))}
          </ul>
          <p style={{ fontSize: '12px', color: '#64748b' }}>
            Exclusions: deleted {report.care.exclusions.deletedItems}, removed{' '}
            {report.care.exclusions.removedItems}, staff notes {report.care.exclusions.staffNotes}.{' '}
            {report.care.exclusions.note}
          </p>
          <h4 style={{ marginBottom: '4px' }}>
            First-party conversions <span style={chipStyle}>first-party</span>
          </h4>
          {report.firstParty.status === 'reported' ? (
            <p style={{ fontSize: '13px' }}>
              {
                (report.firstParty.summary.campaigns as unknown as Array<Record<string, unknown>>)
                  .length
              }{' '}
              campaign(s) with consent-gated attribution in this window — see the telemetry
              dashboard for the full funnel. Conversions are reported separately from network
              engagement, always.
            </p>
          ) : (
            <p style={{ fontSize: '13px' }}>unavailable — {report.firstParty.reason}</p>
          )}
          <h4 style={{ marginBottom: '4px' }}>Benchmarks (public metrics, like-for-like)</h4>
          <ul style={{ fontSize: '13px', paddingLeft: '18px' }}>
            {report.benchmarks.own.map((row) => (
              <li key={`own-${row.network}-${row.label}`}>
                yours · {row.network} {row.label}: followers {row.followersCount ?? 'unavailable'},
                posts {row.postsCount ?? 'unavailable'}
              </li>
            ))}
            {report.benchmarks.competitors.map((row) => (
              <li key={`comp-${row.network}-${row.label}`}>
                watched · {row.network} {row.label}: followers {row.followersCount ?? 'unavailable'}
                , posts {row.postsCount ?? 'unavailable'}
              </li>
            ))}
          </ul>
          <p style={{ fontSize: '12px', color: '#64748b' }}>{report.benchmarks.note}</p>
          <h4 style={{ marginBottom: '4px' }}>Best time to post</h4>
          {report.recommendations.status === 'reported' && report.recommendations.best ? (
            <p style={{ fontSize: '13px' }}>
              Hour {report.recommendations.best.hour}:00 from {report.recommendations.best.samples}{' '}
              posts (confidence {report.recommendations.best.confidence ?? '—'}).{' '}
              {report.recommendations.note}
            </p>
          ) : (
            <p style={{ fontSize: '13px' }}>
              Insufficient data — {report.recommendations.eligiblePosts} eligible post(s) so far.
              Advice is withheld rather than guessed. {report.recommendations.note}
            </p>
          )}
          <h4 style={{ marginBottom: '4px' }}>Settings</h4>
          <label style={{ fontSize: '13px', display: 'block', marginBottom: '6px' }}>
            <input
              type="checkbox"
              checked={report.settings.weeklySummaryEnabled}
              onChange={(event) =>
                void act('settings', { weeklySummaryEnabled: event.target.checked })
              }
            />{' '}
            Weekly summary (on by default — aggregates only, no message content)
          </label>
          <label style={{ fontSize: '13px' }}>
            X read cap (USD) — X analytics stays off until a cap is set:{' '}
            <input
              type="number"
              min="0"
              step="0.01"
              value={capDraft}
              placeholder={report.settings.xReadCapUsd?.toString() ?? 'no cap recorded'}
              onChange={(event) => setCapDraft(event.target.value)}
              style={{ width: '110px' }}
            />{' '}
            <button
              type="button"
              style={btnStyle}
              onClick={() =>
                void act('settings', { xReadCapUsd: capDraft === '' ? null : Number(capDraft) })
              }
            >
              Save cap
            </button>
          </label>
        </>
      )}
    </section>
  )
}
