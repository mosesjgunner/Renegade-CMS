'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-06 — publishing parity panel, mounted inside the Social
 * Command Center under the delivery queue (charter §8 SOI-06;
 * gates A20–A22; pre-clear adopted as written 2026-12-21).
 *
 * Solo-creator-first: the calendar is the primary surface — a
 * phone-readable day list in each item's own timezone (shown,
 * never guessed), with move controls and one-action emergency
 * pause per site / account / campaign series. Bulk CSV import
 * previews every row before anything queues. Agency furniture
 * (portfolio, review comments) renders only when the site's
 * team mode is on — the SOI-05 shape.
 */

type CalendarItem = {
  id: string
  scheduledFor: string
  timeZone: string
  localDate: string
  localTime: string
  status: string
  accountId: string
  accountLabel: string
  network: string
  draftId: string
  recurrenceSeriesKey: string | null
  recurrenceOccurrence: number | null
}

type AccountRow = { id: string; network: string; displayName?: string; site?: string }

type BulkRow = {
  rowNumber: number
  status: 'ready' | 'error' | 'already-imported'
  errors: string[]
  warnings: string[]
  accountLabel?: string
  network?: string
  scheduledFor?: string
  timeZone?: string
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
const dangerBtnStyle: React.CSSProperties = { ...btnStyle, backgroundColor: '#b45309' }
const inputStyle: React.CSSProperties = {
  padding: '6px 8px',
  border: '1px solid #d1d5db',
  borderRadius: '6px',
  fontSize: '13px',
}

export default function SocialPublishingPanel({
  selectedDraftId,
  onSelectAccounts,
}: {
  selectedDraftId?: string
  onSelectAccounts?: (accountIds: string[]) => void
}) {
  const [message, setMessage] = useState<{
    type: 'success' | 'error' | 'info'
    text: string
  } | null>(null)
  const [teamMode, setTeamMode] = useState(false)
  const [days, setDays] = useState<Array<{ date: string; items: CalendarItem[] }>>([])
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [moveValues, setMoveValues] = useState<Record<string, string>>({})
  const [csvText, setCsvText] = useState('')
  const [bulkRows, setBulkRows] = useState<BulkRow[] | null>(null)
  const [bulkSummary, setBulkSummary] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [groups, setGroups] = useState<Array<{ id: string; label: string; accountIds: string[] }>>(
    [],
  )
  const [groupLabel, setGroupLabel] = useState('')
  const [groupAccounts, setGroupAccounts] = useState<string[]>([])
  const [portfolio, setPortfolio] = useState<any[] | null>(null)
  const [comments, setComments] = useState<any[]>([])
  const [commentBody, setCommentBody] = useState('')

  const refreshCalendar = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/social/publishing?view=calendar')
      if (res.ok) {
        const data = await res.json()
        setDays(Array.isArray(data.days) ? data.days : [])
      }
    } catch {
      // ignore — the panel re-fetches on next action
    }
  }, [])

  const refreshGroups = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/social/publishing?view=groups')
      if (res.ok) {
        const data = await res.json()
        setGroups(Array.isArray(data.groups) ? data.groups : [])
      }
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetch('/api/admin/social/publishing?view=settings')
      .then(async (res) => {
        if (!res.ok || cancelled) return
        const data = await res.json()
        setTeamMode(Boolean(data.teamFeaturesEnabled))
      })
      .catch(() => {})
    void fetch('/api/admin/social/accounts')
      .then(async (res) => {
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (Array.isArray(data.accounts)) {
          setAccounts(
            data.accounts.map((a: any) => ({
              id: String(a.id),
              network: String(a.network),
              displayName: a.displayName || a.externalAccountId,
            })),
          )
        }
      })
      .catch(() => {})
    void refreshCalendar()
    void refreshGroups()
    return () => {
      cancelled = true
    }
  }, [refreshCalendar, refreshGroups])

  useEffect(() => {
    if (!teamMode) return
    void fetch('/api/admin/social/publishing?view=portfolio')
      .then(async (res) => {
        if (!res.ok) return
        const data = await res.json()
        setPortfolio(Array.isArray(data.portfolio) ? data.portfolio : [])
      })
      .catch(() => {})
  }, [teamMode])

  useEffect(() => {
    if (!teamMode || !selectedDraftId) {
      setComments([])
      return
    }
    void fetch(
      `/api/admin/social/publishing?view=comments&draftId=${encodeURIComponent(selectedDraftId)}`,
    )
      .then(async (res) => {
        if (!res.ok) return
        const data = await res.json()
        setComments(Array.isArray(data.comments) ? data.comments : [])
      })
      .catch(() => {})
  }, [teamMode, selectedDraftId])

  const post = async (payloadBody: Record<string, unknown>) => {
    const res = await fetch('/api/admin/social/publishing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadBody),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || 'Request failed.')
    return data
  }

  const handleMove = async (item: CalendarItem) => {
    const value = moveValues[item.id]
    if (!value) {
      setMessage({ type: 'error', text: 'Choose the new date and time first.' })
      return
    }
    setBusy(true)
    try {
      const data = await post({
        action: 'move-item',
        queueItemId: item.id,
        scheduledFor: new Date(value).toISOString(),
      })
      setMessage({
        type: 'success',
        text:
          data.warnings?.length > 0 ? `Moved. Heads up: ${data.warnings.join(' ')}` : 'Item moved.',
      })
      await refreshCalendar()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleScope = async (
    action: 'pause-scope' | 'resume-scope',
    kind: string,
    extra: Record<string, unknown> = {},
  ) => {
    setBusy(true)
    try {
      const data = await post({ action, kind, ...extra })
      const count = data.paused ?? data.resumed ?? 0
      setMessage({
        type: 'success',
        text: `${action === 'pause-scope' ? 'Paused' : 'Resumed'} ${count} item(s).`,
      })
      await refreshCalendar()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleBulk = async (action: 'preview' | 'confirm') => {
    if (!csvText.trim()) {
      setMessage({ type: 'error', text: 'Paste CSV or choose a file first.' })
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/admin/social/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, csv: csvText }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Bulk import failed.')
      setBulkRows(data.rows)
      setBulkSummary(
        `${data.summary.ready} ready, ${data.summary.errors} with errors, ${data.summary.alreadyImported} already imported (of ${data.summary.total}).`,
      )
      if (action === 'confirm') {
        setMessage({
          type: 'success',
          text: `Import applied: ${(data.outcomes || []).filter((o: any) => o.outcome === 'scheduled').length} scheduled.`,
        })
        await refreshCalendar()
      }
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveGroup = async () => {
    if (!groupLabel.trim() || !groupAccounts.length) {
      setMessage({ type: 'error', text: 'Name the group and pick at least one account.' })
      return
    }
    setBusy(true)
    try {
      await post({ action: 'save-group', label: groupLabel.trim(), accountIds: groupAccounts })
      setGroupLabel('')
      setGroupAccounts([])
      setMessage({ type: 'success', text: 'Group saved.' })
      await refreshGroups()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleAddComment = async () => {
    if (!selectedDraftId || !commentBody.trim()) return
    setBusy(true)
    try {
      await post({ action: 'add-comment', draftId: selectedDraftId, commentBody })
      setCommentBody('')
      const res = await fetch(
        `/api/admin/social/publishing?view=comments&draftId=${encodeURIComponent(selectedDraftId)}`,
      )
      if (res.ok) {
        const data = await res.json()
        setComments(Array.isArray(data.comments) ? data.comments : [])
      }
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleNextSlot = async () => {
    if (!selectedDraftId) return
    setBusy(true)
    try {
      const data = await post({ action: 'schedule-next-slot', draftId: selectedDraftId })
      const placed = (data.results || []).filter((r: any) => r.queueItemId)
      const failed = (data.results || []).filter((r: any) => r.error)
      setMessage({
        type: placed.length ? 'success' : 'error',
        text:
          [
            ...placed.map((r: any) => `Scheduled at ${r.scheduledFor} (${r.timeZone}).`),
            ...failed.map((r: any) => r.error),
          ].join(' ') || 'Nothing to schedule.',
      })
      await refreshCalendar()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="soi06-publishing-panel">
      {message && (
        <div
          data-testid="soi06-message"
          style={{
            marginTop: '16px',
            padding: '10px 12px',
            borderRadius: '6px',
            fontSize: '13px',
            backgroundColor:
              message.type === 'error'
                ? '#fef2f2'
                : message.type === 'success'
                  ? '#f0fdf4'
                  : '#eff6ff',
            color: message.type === 'error' ? '#991b1b' : '#1e3a5f',
          }}
        >
          {message.text}
        </div>
      )}

      <section style={sectionStyle} data-testid="soi06-calendar">
        <h2 style={{ fontSize: '18px', margin: '0 0 4px 0' }}>Publishing calendar</h2>
        <p style={{ margin: '0 0 12px 0', color: '#6b7280', fontSize: '13px' }}>
          Upcoming items by day, in each item&rsquo;s own timezone. Move an item and its dispatch
          follows; pause holds work in place — nothing is ever rerouted to another account.
        </p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          <button
            style={dangerBtnStyle}
            disabled={busy}
            onClick={() => void handleScope('pause-scope', 'site')}
            data-testid="soi06-pause-site-btn"
          >
            Emergency pause — whole site
          </button>
          <button
            style={btnStyle}
            disabled={busy}
            onClick={() => void handleScope('resume-scope', 'site')}
            data-testid="soi06-resume-site-btn"
          >
            Resume site
          </button>
          {selectedDraftId && (
            <button
              style={btnStyle}
              disabled={busy}
              onClick={() => void handleNextSlot()}
              data-testid="soi06-next-slot-btn"
            >
              Schedule selected draft at next queue slot
            </button>
          )}
        </div>
        {days.length === 0 && (
          <p style={{ fontSize: '13px', color: '#6b7280' }}>Nothing on the calendar yet.</p>
        )}
        {days.map((day) => (
          <div key={day.date} style={{ marginBottom: '14px' }}>
            <h3 style={{ fontSize: '14px', margin: '0 0 6px 0' }}>{day.date}</h3>
            {day.items.map((item) => (
              <div
                key={item.id}
                data-testid={`soi06-calendar-item-${item.id}`}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px',
                  alignItems: 'center',
                  padding: '8px 10px',
                  border: '1px solid #e5e7eb',
                  borderRadius: '6px',
                  marginBottom: '6px',
                  fontSize: '13px',
                }}
              >
                <strong>
                  {item.localTime} {item.timeZone}
                </strong>
                <span>
                  {item.network} · {item.accountLabel}
                </span>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: '999px',
                    backgroundColor: item.status === 'paused' ? '#fef3c7' : '#e0e7ff',
                    fontSize: '12px',
                  }}
                >
                  {item.status}
                  {item.recurrenceSeriesKey
                    ? ` · evergreen #${item.recurrenceOccurrence ?? ''}`
                    : ''}
                </span>
                {['scheduled', 'paused'].includes(item.status) && (
                  <>
                    <input
                      type="datetime-local"
                      style={inputStyle}
                      value={moveValues[item.id] || ''}
                      onChange={(e) =>
                        setMoveValues((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      data-testid={`soi06-move-input-${item.id}`}
                    />
                    <button
                      style={btnStyle}
                      disabled={busy}
                      onClick={() => void handleMove(item)}
                      data-testid={`soi06-move-btn-${item.id}`}
                    >
                      Move
                    </button>
                  </>
                )}
                {item.status !== 'paused' && ['scheduled', 'queued'].includes(item.status) && (
                  <button
                    style={dangerBtnStyle}
                    disabled={busy}
                    onClick={() =>
                      void handleScope(
                        'pause-scope',
                        item.recurrenceSeriesKey ? 'series' : 'account',
                        item.recurrenceSeriesKey
                          ? { seriesKey: item.recurrenceSeriesKey }
                          : { accountId: item.accountId },
                      )
                    }
                    data-testid={`soi06-pause-item-btn-${item.id}`}
                  >
                    {item.recurrenceSeriesKey ? 'Pause series' : 'Pause account'}
                  </button>
                )}
                {item.status === 'paused' && (
                  <button
                    style={btnStyle}
                    disabled={busy}
                    onClick={() =>
                      void handleScope(
                        'resume-scope',
                        item.recurrenceSeriesKey ? 'series' : 'account',
                        item.recurrenceSeriesKey
                          ? { seriesKey: item.recurrenceSeriesKey }
                          : { accountId: item.accountId },
                      )
                    }
                    data-testid={`soi06-resume-item-btn-${item.id}`}
                  >
                    Resume
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </section>

      <section style={sectionStyle} data-testid="soi06-bulk">
        <h2 style={{ fontSize: '18px', margin: '0 0 4px 0' }}>Bulk CSV import</h2>
        <p style={{ margin: '0 0 12px 0', color: '#6b7280', fontSize: '13px' }}>
          Columns: account, scheduled_for, timezone, text, link_url, source_content_id. Preview
          shows exactly what would queue, where and when — bad rows never take good rows down, and
          re-importing the same file creates no duplicates. Members-only source content is always
          refused.
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          data-testid="soi06-bulk-file"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void file.text().then(setCsvText)
          }}
        />
        <textarea
          style={{ ...inputStyle, width: '100%', minHeight: '110px', marginTop: '8px' }}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          placeholder={
            'account,scheduled_for,timezone,text\n@handle,2027-01-05T15:00:00Z,America/Chicago,"Hello, world"'
          }
          data-testid="soi06-bulk-textarea"
        />
        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
          <button
            style={btnStyle}
            disabled={busy}
            onClick={() => void handleBulk('preview')}
            data-testid="soi06-bulk-preview-btn"
          >
            Preview import
          </button>
          <button
            style={dangerBtnStyle}
            disabled={busy || !bulkRows?.some((r) => r.status === 'ready')}
            onClick={() => void handleBulk('confirm')}
            data-testid="soi06-bulk-confirm-btn"
          >
            Confirm — approve &amp; schedule ready rows
          </button>
        </div>
        {bulkSummary && (
          <p style={{ fontSize: '13px', marginTop: '10px' }} data-testid="soi06-bulk-summary">
            {bulkSummary}
          </p>
        )}
        {bulkRows?.map((row) => (
          <div
            key={row.rowNumber}
            data-testid={`soi06-bulk-row-${row.rowNumber}`}
            style={{ fontSize: '13px', padding: '6px 0', borderBottom: '1px solid #f3f4f6' }}
          >
            <strong>
              Row {row.rowNumber}: {row.status}
            </strong>{' '}
            {row.accountLabel ? `${row.network} · ${row.accountLabel} · ` : ''}
            {row.scheduledFor} ({row.timeZone})
            {row.errors.map((err) => (
              <div key={err} style={{ color: '#991b1b' }}>
                {err}
              </div>
            ))}
            {row.warnings.map((warn) => (
              <div key={warn} style={{ color: '#92400e' }}>
                {warn}
              </div>
            ))}
          </div>
        ))}
      </section>

      <section style={sectionStyle} data-testid="soi06-groups">
        <h2 style={{ fontSize: '18px', margin: '0 0 4px 0' }}>Account groups</h2>
        <p style={{ margin: '0 0 12px 0', color: '#6b7280', fontSize: '13px' }}>
          Named destination sets for the composer. Using a group just selects its accounts above —
          it stores no credentials and grants nothing.
        </p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
          {groups.map((group) => (
            <button
              key={group.id}
              style={btnStyle}
              onClick={() => onSelectAccounts?.(group.accountIds)}
              data-testid={`soi06-group-use-${group.id}`}
            >
              Use “{group.label}” ({group.accountIds.length})
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            style={inputStyle}
            value={groupLabel}
            onChange={(e) => setGroupLabel(e.target.value)}
            placeholder="New group label"
            data-testid="soi06-group-label"
          />
          {accounts.map((account) => (
            <label key={account.id} style={{ fontSize: '13px' }}>
              <input
                type="checkbox"
                checked={groupAccounts.includes(account.id)}
                onChange={(e) =>
                  setGroupAccounts((prev) =>
                    e.target.checked
                      ? [...prev, account.id]
                      : prev.filter((id) => id !== account.id),
                  )
                }
              />{' '}
              {account.network} · {account.displayName}
            </label>
          ))}
          <button
            style={btnStyle}
            disabled={busy}
            onClick={() => void handleSaveGroup()}
            data-testid="soi06-group-save-btn"
          >
            Save group
          </button>
        </div>
      </section>

      {teamMode && (
        <section style={sectionStyle} data-testid="soi06-agency">
          <h2 style={{ fontSize: '18px', margin: '0 0 4px 0' }}>Agency portfolio</h2>
          <p style={{ margin: '0 0 12px 0', color: '#6b7280', fontSize: '13px' }}>
            Read-first view of the sites you hold a verified grant for. Acting on a site still
            happens on that site, with its own accounts — no shared tokens, no cross-site content
            search.
          </p>
          {(portfolio || []).map((site) => (
            <div
              key={site.siteId}
              data-testid={`soi06-portfolio-site-${site.siteId}`}
              style={{ fontSize: '13px', padding: '6px 0', borderBottom: '1px solid #f3f4f6' }}
            >
              <strong>{site.siteTitle}</strong> — {site.accountCount} account(s),{' '}
              {site.upcomingCount} upcoming this week, {site.pausedCount} paused,{' '}
              {site.draftsInReview} draft(s) in review
              {site.next?.map((item: any) => (
                <div key={item.queueItemId}>
                  Next: {item.localTime} {item.timeZone} · {item.status}
                </div>
              ))}
            </div>
          ))}
          {selectedDraftId && (
            <div style={{ marginTop: '14px' }} data-testid="soi06-comments">
              <h3 style={{ fontSize: '14px', margin: '0 0 6px 0' }}>
                Review comments — selected draft
              </h3>
              {comments.map((comment) => (
                <div key={comment.id} style={{ fontSize: '13px', padding: '4px 0' }}>
                  {comment.body}
                  <span style={{ color: '#6b7280' }}>
                    {' '}
                    — {new Date(comment.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <input
                  style={{ ...inputStyle, flex: 1 }}
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Add a revision comment…"
                  data-testid="soi06-comment-input"
                />
                <button
                  style={btnStyle}
                  disabled={busy}
                  onClick={() => void handleAddComment()}
                  data-testid="soi06-comment-add-btn"
                >
                  Comment
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
