'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-07 — listening panel, mounted inside the Social Command
 * Center under the inbox (charter §7 SOI-07; gates A23–A26;
 * pre-clear adopted 2026-12-22, "listen to the best of our
 * current ability").
 *
 * Solo-creator-first: a short list of streams with their honest
 * coverage labels — what each stream can actually see, when it
 * last synced, and whether the last read found nothing
 * (`no-results`) or could not read at all (`unavailable`). The
 * two are never merged into one vague "no data". Observations
 * link out to their source; the only action beyond reading is
 * promoting an already-replyable owned mention into the inbox
 * view. Listening never sends anything from here.
 */

type StreamRow = {
  id: string
  label: string
  kind: string
  network?: string
  status: string
  lastSyncAt?: string
  lastStatus: string
  coverageNote?: string
}

type ObservationRow = {
  id: string
  authorHandle?: string
  authorName?: string
  body?: string
  sourceUrl?: string
  remoteAt: string
  sentimentLabel: string
  evidenceLevel: string
  replyable?: boolean
}

type AlertRow = {
  id: string
  kind: string
  title: string
  state: string
  createdAt: string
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

const statusLabel = (status: string): string =>
  ({
    ok: 'synced',
    'no-results': 'no results (a valid zero)',
    unavailable: 'source unavailable',
    'cost-blocked': 'held by cost cap',
    error: 'sync error',
    never: 'not synced yet',
  })[status] ?? status

export default function SocialListeningPanel() {
  const [streams, setStreams] = useState<StreamRow[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [observations, setObservations] = useState<ObservationRow[]>([])
  const [alerts, setAlerts] = useState<AlertRow[]>([])
  const [notice, setNotice] = useState<string>('')

  const load = useCallback(async (streamId?: string) => {
    try {
      const query = streamId ? `?streamId=${encodeURIComponent(streamId)}` : ''
      const response = await fetch(`/api/admin/social/listening${query}`)
      if (!response.ok) return
      const data = await response.json()
      setStreams(Array.isArray(data.streams) ? data.streams : [])
      if (streamId) {
        setObservations(Array.isArray(data.observations) ? data.observations : [])
        setAlerts(Array.isArray(data.alerts) ? data.alerts : [])
      }
    } catch {
      // Fail-soft: the command center stays usable when listening is down.
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (selectedId) void load(selectedId)
  }, [selectedId, load])

  const act = async (action: string, extra: Record<string, unknown>) => {
    try {
      const response = await fetch('/api/admin/social/listening', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setNotice(typeof data.error === 'string' ? data.error : 'Action failed.')
        return
      }
      if (action === 'sync-now' && data.result) {
        setNotice(
          `Sync recorded: ${statusLabel(String(data.result.status))} — ${data.result.created} new, ${data.result.duplicates} already seen.`,
        )
      }
      if (action === 'promote' && data.result) {
        setNotice('Linked to the inbox thread — open it in the inbox above to reply.')
      }
      await load(selectedId || undefined)
    } catch {
      setNotice('Action failed.')
    }
  }

  return (
    <section style={sectionStyle} data-testid="social-listening-panel">
      <h2 style={{ marginTop: 0 }}>Listening</h2>
      <p style={{ color: '#475569', fontSize: '13px' }}>
        What your streams can actually hear, labeled honestly. A stream that found nothing says so;
        a source that could not be read says that instead. Listening never sends messages — it only
        reports, and it can link an already-replyable mention to the inbox.
      </p>
      {notice ? <p style={{ fontSize: '13px', fontWeight: 600 }}>{notice}</p> : null}
      <div style={{ display: 'grid', gap: '12px' }}>
        {streams.length === 0 ? (
          <p style={{ fontSize: '13px', color: '#64748b' }}>
            No listening streams yet. Streams are created through the listening API; each one names
            its source and shows its real coverage.
          </p>
        ) : (
          streams.map((stream) => (
            <div
              key={stream.id}
              style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '12px' }}
            >
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{stream.label}</strong>
                <span style={chipStyle}>{stream.kind}</span>
                {stream.network ? <span style={chipStyle}>{stream.network}</span> : null}
                <span style={chipStyle}>{statusLabel(stream.lastStatus)}</span>
                <span style={{ fontSize: '12px', color: '#64748b' }}>
                  {stream.lastSyncAt
                    ? `last sync ${new Date(stream.lastSyncAt).toLocaleString()}`
                    : 'never synced'}
                </span>
              </div>
              {stream.coverageNote ? (
                <p style={{ fontSize: '12px', color: '#475569' }}>{stream.coverageNote}</p>
              ) : null}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={btnStyle}
                  onClick={() => void act('sync-now', { streamId: stream.id })}
                >
                  Sync now
                </button>
                <button
                  type="button"
                  style={btnStyle}
                  onClick={() => setSelectedId(stream.id === selectedId ? '' : stream.id)}
                >
                  {stream.id === selectedId ? 'Hide observations' : 'Observations'}
                </button>
                {stream.status === 'silenced' ? (
                  <button
                    type="button"
                    style={btnStyle}
                    onClick={() =>
                      void act('update-stream', { streamId: stream.id, status: 'active' })
                    }
                  >
                    Unsilence alerts
                  </button>
                ) : (
                  <button
                    type="button"
                    style={btnStyle}
                    onClick={() =>
                      void act('update-stream', { streamId: stream.id, status: 'silenced' })
                    }
                  >
                    Silence alerts
                  </button>
                )}
                {stream.status === 'paused' ? (
                  <button
                    type="button"
                    style={btnStyle}
                    onClick={() =>
                      void act('update-stream', { streamId: stream.id, status: 'active' })
                    }
                  >
                    Resume
                  </button>
                ) : stream.status !== 'silenced' ? (
                  <button
                    type="button"
                    style={btnStyle}
                    onClick={() =>
                      void act('update-stream', { streamId: stream.id, status: 'paused' })
                    }
                  >
                    Pause
                  </button>
                ) : null}
              </div>
              {stream.id === selectedId ? (
                <div style={{ marginTop: '12px', display: 'grid', gap: '8px' }}>
                  {alerts.map((alert) => (
                    <p key={alert.id} style={{ fontSize: '12px', margin: 0 }}>
                      <span style={chipStyle}>{alert.kind}</span> {alert.title} ({alert.state})
                    </p>
                  ))}
                  {observations.length === 0 ? (
                    <p style={{ fontSize: '13px', color: '#64748b' }}>No observations yet.</p>
                  ) : (
                    observations.map((observation) => (
                      <div key={observation.id} style={{ fontSize: '13px' }}>
                        <strong>{observation.authorHandle ?? observation.authorName ?? '—'}</strong>{' '}
                        <span style={{ color: '#64748b' }}>
                          {new Date(observation.remoteAt).toLocaleString()} · sentiment{' '}
                          {observation.sentimentLabel}
                          {observation.evidenceLevel === 'unverified-candidate'
                            ? ' · unverified candidate'
                            : ''}
                        </span>
                        {observation.body ? <div>{observation.body}</div> : null}
                        <div style={{ display: 'flex', gap: '8px' }}>
                          {observation.sourceUrl ? (
                            <a href={observation.sourceUrl} target="_blank" rel="noreferrer">
                              Source
                            </a>
                          ) : null}
                          {observation.replyable ? (
                            <button
                              type="button"
                              style={{ ...btnStyle, padding: '2px 8px' }}
                              onClick={() => void act('promote', { observationId: observation.id })}
                            >
                              Open in inbox
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </section>
  )
}
