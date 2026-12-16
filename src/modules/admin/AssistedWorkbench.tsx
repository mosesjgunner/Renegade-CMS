'use client'

/**
 * SOI-13A — the assisted workbench, mounted inside the Social
 * Command Center (not a second scheduler or inbox product).
 *
 * The operator performs every provider action in X's own surface.
 * This panel prepares, launches and records — it never posts, never
 * fetches X, and never presents an operator report as a provider
 * receipt. Native share (M2) is EXPERIMENTAL: browser `canShare`
 * says nothing about whether X preserves the payload, so both
 * payload shapes are explicit operator choices, share resolution is
 * recorded as a handoff return only, and the M3 universal fallback
 * is always available alongside.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { buildXPostIntent } from '../social/assisted-intents'
import type { SharePackage } from '../social/assisted-share-package'

type Account = {
  id: string
  displayName: string
  network: string
  site: string
  capabilityState: string
  credentialHealth: string | null
  deliveryTransport: string
  transportBudget: { monthlyCapUsd?: number | null; emergencyStop?: boolean | null } | null
  directConsentAt: string | null
}
type QueueItem = {
  id: string
  status: string
  scheduledFor: string
  timeZone: string
  updatedAt: string
  account: string
  variant: string
  handoff: { text?: string; linkUrl?: string | null; accountHandle?: string } | null
  assisted: {
    state: string
    intentUrl: string
    package: SharePackage | null
    requestedScheduleFor: string | null
    reportedScheduleFor: string | null
  } | null
}
type WorkItem = {
  id: string
  sourceUrl: string
  intendedHandle?: string | null
  status: string
  priority: string
  operatorNote?: string | null
  replyDraft?: string | null
  remoteId?: string | null
}
type SavedQuery = {
  id: string
  label: string
  kind: string
  query: string
  lastOpenedAt?: string | null
}
type WorkbenchData = {
  accounts: Account[]
  queueItems: QueueItem[]
  workItems: WorkItem[]
  savedQueries: SavedQuery[]
  summary: {
    handoffOpened: number
    operatorReportedPublished: number
    reportedScheduled: number
    workItemsResolved: number
    xImpressions: null
    xReach: null
  }
  weekly: {
    today: string[]
    thisWeek: string[]
    overdue: string[]
    needsReview: string[]
    dueForConfirmation: string[]
  }
  cursor: { actionableIds: string[]; currentId: string | null; total: number }
  reminders: { key: string; queueItemId: string; kind: string; fireAt: string }[]
  feesAvoided: { microUsd: number; label: string }
  pricing: { state: string; checkedAt: string | null; source: string | null; label: string }
  slotPresets: { id: string; label: string }[]
}

const panel: React.CSSProperties = {
  border: '1px solid #e2e8f0',
  borderRadius: '12px',
  padding: '16px',
  marginTop: '24px',
  background: '#fff',
}
const btn: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '8px',
  padding: '6px 10px',
  fontSize: '12px',
  background: '#f8fafc',
  cursor: 'pointer',
}
const primaryBtn: React.CSSProperties = {
  ...btn,
  background: '#0f172a',
  color: '#fff',
  borderColor: '#0f172a',
}
const input: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '8px',
  padding: '6px 8px',
  fontSize: '12px',
  width: '100%',
}

async function post(action: string, body: Record<string, unknown>) {
  const res = await fetch('/api/admin/social/assisted', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string }
  if (!res.ok) throw new Error(data.error ?? 'Request failed.')
  return data
}

export default function AssistedWorkbench() {
  const [data, setData] = useState<WorkbenchData | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [captureText, setCaptureText] = useState('')
  const [captureNote, setCaptureNote] = useState('')
  const [queryLabel, setQueryLabel] = useState('')
  const [queryText, setQueryText] = useState('')
  const [reportedUrl, setReportedUrl] = useState<Record<string, string>>({})
  const [reportedWhen, setReportedWhen] = useState<Record<string, string>>({})
  const [shareState, setShareState] = useState<Record<string, string>>({})
  const [pendingTransport, setPendingTransport] = useState<{
    accountId: string
    transport: string
    preview: {
      unsent: number
      inFlightOrUnknown: number
      externallyScheduled: number
      note: string
    }
  } | null>(null)
  const [bucket, setBucket] = useState<'all' | 'today' | 'thisWeek' | 'overdue' | 'needsReview'>(
    'all',
  )
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [presetId, setPresetId] = useState('mwf-1000')
  const [weekStart, setWeekStart] = useState('')
  const [slotPreview, setSlotPreview] = useState<
    | { queueItemId: string; date: string; time: string; instant: string; resolution: string }[]
    | null
  >(null)
  const [sessionPos, setSessionPos] = useState<number | null>(null)
  const preparedFiles = useRef<Record<string, File[]>>({})
  const prepareToken = useRef(0)

  const refresh = useCallback(async () => {
    const res = await fetch('/api/admin/social/assisted')
    if (res.ok) setData((await res.json()) as WorkbenchData)
  }, [])

  useEffect(() => {
    void refresh()
    // Inbound share (SOI-13A.4): a PWA share target lands here with
    // title/text/url parameters; prefill the capture box for explicit
    // operator review — nothing is imported automatically.
    const params = new URLSearchParams(window.location.search)
    const shared = params.get('url') || params.get('text') || ''
    if (shared) setCaptureText(shared)
  }, [refresh])

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn()
      setMessage(ok)
      await refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Action failed.')
    }
  }

  /** M2: prepare authorized media bytes BEFORE the click that shares
   * them, so the share call happens inside the user gesture. */
  const prepareFiles = async (item: QueueItem) => {
    const token = ++prepareToken.current
    const pkg = item.assisted?.package
    if (!pkg) return
    const files: File[] = []
    for (const asset of pkg.assets) {
      const res = await fetch(`/media/${asset.mediaId}`)
      if (!res.ok) throw new Error(`Could not load ${asset.filename}.`)
      const blob = await res.blob()
      files.push(new File([blob], asset.filename, { type: asset.mime }))
    }
    if (token === prepareToken.current) preparedFiles.current[item.id] = files
  }

  const nativeShare = async (item: QueueItem, shape: 'A' | 'B') => {
    const pkg = item.assisted?.package
    if (!pkg) return
    const files = preparedFiles.current[item.id] ?? []
    const data =
      shape === 'A'
        ? { text: pkg.completeText, files }
        : { text: pkg.caption, url: pkg.destinationUrl, files }
    const nav = navigator as Navigator & {
      canShare?: (data: unknown) => boolean
      share?: (data: unknown) => Promise<void>
    }
    if (!nav.share || !nav.canShare?.(data)) {
      setShareState((s) => ({ ...s, [item.id]: 'fallback-required' }))
      return
    }
    try {
      await nav.share(data)
      // A resolved share promise means the handoff returned — it is
      // NOT evidence of posting (M2/F05).
      setShareState((s) => ({ ...s, [item.id]: 'handoff-returned' }))
    } catch (error) {
      setShareState((s) => ({
        ...s,
        [item.id]:
          error instanceof DOMException && error.name === 'AbortError'
            ? 'canceled-or-no-target'
            : 'fallback-required',
      }))
    }
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('Copied.')
    } catch {
      setMessage('Clipboard was denied — select the text and copy it manually.')
    }
  }

  if (!data) return null
  const firstSite = data.accounts[0]?.site

  return (
    <section style={panel} aria-label="Assisted X workbench">
      <h2 style={{ fontSize: '16px', margin: '0 0 4px' }}>Assisted X workbench</h2>
      <p style={{ fontSize: '12px', color: '#475569', margin: '0 0 12px' }}>
        Free assisted mode: Renegade prepares, you post in X, completions are recorded as
        operator-reported — never as provider receipts. No X API is consumed.
      </p>
      {message && (
        <p
          role="status"
          style={{ fontSize: '12px', background: '#f1f5f9', padding: '8px', borderRadius: '8px' }}
        >
          {message}
        </p>
      )}

      {/* 13A.6 — transport chooser per account */}
      {data.accounts.map((account) => (
        <div key={account.id} style={{ borderTop: '1px solid #f1f5f9', padding: '10px 0' }}>
          <strong style={{ fontSize: '13px' }}>{account.displayName}</strong>{' '}
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            health: {account.credentialHealth ?? 'not-configured'} · consent:{' '}
            {account.directConsentAt ? 'granted' : 'not granted'}
          </span>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <label style={{ fontSize: '12px' }}>
              Transport{' '}
              <select
                value={account.deliveryTransport}
                onChange={(e) => {
                  const transport = e.target.value
                  void act(async () => {
                    // U1: changing mode first shows affected unsent
                    // items; in-flight/externally scheduled items need
                    // explicit confirmation and are never rerouted.
                    const result = await post('preview-transport', { accountId: account.id })
                    const preview = result.preview as {
                      requiresConfirmation: boolean
                      unsent: number
                      inFlightOrUnknown: number
                      externallyScheduled: number
                      note: string
                    }
                    if (preview.requiresConfirmation) {
                      setPendingTransport({ accountId: account.id, transport, preview })
                      return
                    }
                    await post('set-transport', { accountId: account.id, transport })
                  }, 'Transport updated.')
                }}
              >
                <option value="assisted">Assisted (free)</option>
                <option value="direct-api">Direct API (own credits)</option>
                <option value="managed-api">Managed (disabled)</option>
              </select>
            </label>
            <label style={{ fontSize: '12px' }}>
              Monthly cap USD{' '}
              <input
                type="number"
                min="0"
                step="0.01"
                defaultValue={account.transportBudget?.monthlyCapUsd ?? ''}
                onBlur={(e) =>
                  void act(
                    () =>
                      post('set-transport', {
                        accountId: account.id,
                        monthlyCapUsd: e.target.value === '' ? null : Number(e.target.value),
                      }),
                    'Budget updated.',
                  )
                }
                style={{ width: '90px' }}
              />
            </label>
            <button
              style={btn}
              onClick={() =>
                void act(
                  () =>
                    post('set-transport', {
                      accountId: account.id,
                      emergencyStop: !account.transportBudget?.emergencyStop,
                    }),
                  'Emergency stop toggled.',
                )
              }
            >
              Emergency stop: {account.transportBudget?.emergencyStop ? 'ON' : 'off'}
            </button>
            {!account.directConsentAt && (
              <button
                style={btn}
                onClick={() =>
                  void act(
                    () => post('set-transport', { accountId: account.id, grantConsent: true }),
                    'Direct-api consent recorded.',
                  )
                }
              >
                Grant direct-api consent
              </button>
            )}
            <button
              style={btn}
              onClick={() =>
                void act(async () => {
                  const result = await post('route', {
                    accountId: account.id,
                    routeAction: 'publish',
                    hasUrl: true,
                  })
                  const route = result.route as { transport: string | null; reason: string }
                  setMessage(
                    `Publish-with-link route: ${route.transport ?? 'refused'} — ${route.reason}`,
                  )
                }, 'Route checked.')
              }
            >
              Preview publish route
            </button>
          </div>
          {account.deliveryTransport === 'managed-api' && (
            <p style={{ fontSize: '12px', color: '#b45309' }}>
              Managed transport is disabled: no commercial authorization exists. Routing refuses it.
            </p>
          )}
          {pendingTransport?.accountId === account.id && (
            <div
              style={{
                fontSize: '12px',
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '8px',
                padding: '8px',
                marginTop: '6px',
              }}
            >
              Changing to <strong>{pendingTransport.transport}</strong> affects future dispatch
              only. Unsent items: {pendingTransport.preview.unsent} · in-flight/unknown:{' '}
              {pendingTransport.preview.inFlightOrUnknown} · already scheduled in X:{' '}
              {pendingTransport.preview.externallyScheduled}. {pendingTransport.preview.note}{' '}
              <button
                style={btn}
                onClick={() =>
                  void act(async () => {
                    await post('set-transport', {
                      accountId: account.id,
                      transport: pendingTransport.transport,
                      confirm: true,
                    })
                    setPendingTransport(null)
                  }, 'Transport updated for future dispatch.')
                }
              >
                Confirm change
              </button>{' '}
              <button style={btn} onClick={() => setPendingTransport(null)}>
                Keep current
              </button>
            </div>
          )}
        </div>
      ))}

      {/* SOI-13A-U2 — weekly views, slot presets, guided session */}
      <h3 style={{ fontSize: '14px', margin: '16px 0 6px' }}>This week</h3>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', fontSize: '12px' }}>
        {(
          [
            ['all', `All (${data.queueItems.length})`],
            ['today', `Today (${data.weekly.today.length})`],
            ['thisWeek', `This week (${data.weekly.thisWeek.length})`],
            ['overdue', `Overdue (${data.weekly.overdue.length})`],
            ['needsReview', `Needs review (${data.weekly.needsReview.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            style={bucket === key ? primaryBtn : btn}
            onClick={() => setBucket(key)}
          >
            {label}
          </button>
        ))}
        {sessionPos === null ? (
          <button style={btn} onClick={() => setSessionPos(0)} disabled={data.cursor.total === 0}>
            Begin guided session ({data.cursor.total} actionable)
          </button>
        ) : (
          <>
            <span style={{ alignSelf: 'center' }}>
              Session: item {Math.min(sessionPos + 1, data.cursor.total)} of {data.cursor.total} —
              you open each post in X yourself; nothing opens automatically.
            </span>
            <button
              style={btn}
              onClick={() => setSessionPos((p) => (p === null ? null : p + 1))}
              disabled={sessionPos + 1 >= data.cursor.total}
            >
              Skip
            </button>
            <button style={btn} onClick={() => setSessionPos(null)}>
              Save &amp; exit session
            </button>
          </>
        )}
      </div>
      <div
        style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
          marginTop: '8px',
          fontSize: '12px',
        }}
      >
        <label>
          Weekly slots{' '}
          <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
            {data.slotPresets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Week of (Monday){' '}
          <input
            type="date"
            value={weekStart}
            onChange={(e) => setWeekStart(e.target.value)}
            aria-label="Week starting Monday"
          />
        </label>
        <button
          style={btn}
          onClick={() =>
            void act(async () => {
              const ids = data.queueItems
                .filter((item) => selectedIds[item.id])
                .map((item) => item.id)
              if (!ids.length) throw new Error('Select unsent items first (checkboxes below).')
              if (!weekStart) throw new Error('Pick the Monday of the target week.')
              const zone = data.queueItems.find((item) => ids.includes(item.id))?.timeZone
              const result = await post('preview-slots', {
                queueItemIds: ids,
                presetId,
                weekStart,
                timeZone: zone,
              })
              setSlotPreview(
                result.assignments as {
                  queueItemId: string
                  date: string
                  time: string
                  instant: string
                  resolution: string
                }[],
              )
            }, 'Slot preview ready — these are local target times, not X-confirmed times.')
          }
        >
          Preview slots for selected
        </button>
        <button
          style={btn}
          onClick={() =>
            void act(async () => {
              const ids = data.queueItems
                .filter((item) => selectedIds[item.id] && item.assisted?.package)
                .map((item) => item.id)
              if (!ids.length) throw new Error('Select prepared items first.')
              const result = await post('export-manifest', { queueItemIds: ids })
              const blob = new Blob([JSON.stringify(result.manifest, null, 2)], {
                type: 'application/json',
              })
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = 'assisted-batch-manifest.json'
              a.click()
              URL.revokeObjectURL(url)
            }, 'Batch manifest downloaded. It contains captions, links, alt text and checksums — no secrets.')
          }
        >
          Export batch manifest
        </button>
      </div>
      {slotPreview && (
        <div
          style={{ fontSize: '12px', background: '#f8fafc', padding: '8px', borderRadius: '8px' }}
        >
          {slotPreview.map((row) => (
            <div key={row.queueItemId}>
              {row.date} {row.time} → {row.instant}
              {row.resolution !== 'exact' && ` (DST: ${row.resolution})`}
            </div>
          ))}
          <button
            style={primaryBtn}
            onClick={() =>
              void act(async () => {
                const result = await post('assign-slots', { assignments: slotPreview })
                setSlotPreview(null)
                const refused = (result.refused as unknown[]) ?? []
                if (refused.length)
                  throw new Error(
                    `Saved with ${refused.length} refusal(s) — handed-off items were not moved.`,
                  )
              }, 'Local target times saved. X confirms the real schedule when you post there.')
            }
          >
            Save these local times
          </button>{' '}
          <button style={btn} onClick={() => setSlotPreview(null)}>
            Discard preview
          </button>
        </div>
      )}
      {data.reminders.length > 0 && (
        <p style={{ fontSize: '12px', color: '#475569' }}>
          Upcoming reminders (opt-in):{' '}
          {data.reminders
            .slice(0, 3)
            .map((r) => `${r.kind} ${r.fireAt}`)
            .join(' · ')}
        </p>
      )}

      {/* 13A.3 + M2/M3 — assisted queue */}
      <h3 style={{ fontSize: '14px', margin: '16px 0 6px' }}>Assisted queue</h3>
      {data.queueItems.length === 0 && (
        <p style={{ fontSize: '12px', color: '#64748b' }}>No handed-off X items right now.</p>
      )}
      {data.queueItems
        .filter((item) => {
          if (sessionPos !== null) return data.cursor.actionableIds[sessionPos] === item.id
          if (bucket === 'all') return true
          return data.weekly[bucket].includes(item.id)
        })
        .map((item) => {
          const pkg = item.assisted?.package
          const state = item.assisted?.state
          return (
            <article key={item.id} style={{ borderTop: '1px solid #f1f5f9', padding: '10px 0' }}>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                {(!state || state === 'ready' || state === 'deferred') && (
                  <label style={{ marginRight: '8px' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(selectedIds[item.id])}
                      onChange={(e) =>
                        setSelectedIds((s) => ({ ...s, [item.id]: e.target.checked }))
                      }
                    />{' '}
                    Select
                  </label>
                )}
                Requested: {item.scheduledFor} ({item.timeZone})
                {item.assisted?.reportedScheduleFor &&
                  ` · Reported in X: ${item.assisted.reportedScheduleFor}`}
                {state && ` · Assisted state: ${state}`}
                {state === 'reported-scheduled' &&
                  item.assisted?.reportedScheduleFor &&
                  Date.parse(item.assisted.reportedScheduleFor) <= Date.now() && (
                    <strong style={{ color: '#b45309' }}>
                      {' '}
                      · Due for confirmation — reaching the time did not publish anything; confirm
                      in X, then record the outcome.
                    </strong>
                  )}
              </div>
              <p style={{ fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                {pkg?.completeText ?? item.handoff?.text ?? ''}
              </p>
              {!item.assisted && item.status === 'manual-handoff' && (
                <button
                  style={primaryBtn}
                  onClick={() =>
                    void act(() => post('prepare', { queueItemId: item.id }), 'Package prepared.')
                  }
                >
                  Prepare share package
                </button>
              )}
              {item.assisted && (
                <div style={{ display: 'grid', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <a
                      href={item.assisted.intentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ ...primaryBtn, textDecoration: 'none' }}
                      onClick={() =>
                        void post('record', {
                          queueItemId: item.id,
                          expectedUpdatedAt: item.updatedAt,
                          recordAction: 'opened',
                        }).then(refresh)
                      }
                    >
                      Open in X (caption + link)
                    </a>
                    {pkg && (
                      <>
                        <button style={btn} onClick={() => void copyText(pkg.completeText)}>
                          Copy caption + link
                        </button>
                        <button
                          style={btn}
                          onClick={() =>
                            void act(() => prepareFiles(item), 'Media prepared for sharing.')
                          }
                        >
                          Prepare media for share
                        </button>
                        <button style={btn} onClick={() => void nativeShare(item, 'A')}>
                          Share image + link (experimental, text form)
                        </button>
                        <button style={btn} onClick={() => void nativeShare(item, 'B')}>
                          Share image + link (experimental, URL field)
                        </button>
                      </>
                    )}
                  </div>
                  {shareState[item.id] && (
                    <p style={{ fontSize: '12px', color: '#475569', margin: 0 }}>
                      Share: {shareState[item.id]}. Check that your image and website link are both
                      present before posting — a returned share is not a post.
                    </p>
                  )}
                  {pkg?.assets.map((asset) => (
                    <div
                      key={asset.mediaId}
                      style={{
                        display: 'flex',
                        gap: '8px',
                        alignItems: 'center',
                        fontSize: '12px',
                      }}
                    >
                      <a href={`/media/${asset.mediaId}`} download={asset.filename} style={btn}>
                        Save {asset.filename}
                      </a>
                      {asset.altText && (
                        <button style={btn} onClick={() => void copyText(asset.altText ?? '')}>
                          Copy alt text
                        </button>
                      )}
                    </div>
                  ))}
                  <fieldset
                    style={{ border: '1px solid #f1f5f9', borderRadius: '8px', fontSize: '12px' }}
                  >
                    <legend>Verify in X</legend>
                    <label>
                      <input type="checkbox" /> Correct account (
                      {item.handoff?.accountHandle ?? 'check the active account'})
                    </label>{' '}
                    <label>
                      <input type="checkbox" /> Image attached
                    </label>{' '}
                    <label>
                      <input type="checkbox" /> Link present and clickable
                    </label>{' '}
                    <label>
                      <input type="checkbox" /> Alt text added
                    </label>{' '}
                    <label>
                      <input type="checkbox" /> Time correct if scheduling
                    </label>
                  </fieldset>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <input
                      type="datetime-local"
                      aria-label="Reported schedule time"
                      value={reportedWhen[item.id] ?? ''}
                      onChange={(e) =>
                        setReportedWhen((s) => ({ ...s, [item.id]: e.target.value }))
                      }
                      style={{ ...input, width: '220px' }}
                    />
                    <button
                      style={btn}
                      onClick={() =>
                        void act(
                          () =>
                            post('record', {
                              queueItemId: item.id,
                              expectedUpdatedAt: item.updatedAt,
                              recordAction: 'reported-scheduled',
                              reportedScheduleFor: reportedWhen[item.id]
                                ? new Date(reportedWhen[item.id]).toISOString()
                                : undefined,
                            }),
                          'Reported schedule recorded (operator-reported).',
                        )
                      }
                    >
                      Record scheduled in X
                    </button>
                    <input
                      placeholder="Live post URL (x.com/…/status/…)"
                      aria-label="Live post URL"
                      value={reportedUrl[item.id] ?? ''}
                      onChange={(e) => setReportedUrl((s) => ({ ...s, [item.id]: e.target.value }))}
                      style={{ ...input, width: '280px' }}
                    />
                    <button
                      style={btn}
                      onClick={() =>
                        void act(
                          () =>
                            post('record', {
                              queueItemId: item.id,
                              expectedUpdatedAt: item.updatedAt,
                              recordAction: 'reported-published',
                              remoteUrl: reportedUrl[item.id],
                            }),
                          'Publication recorded as operator-reported.',
                        )
                      }
                    >
                      Record published
                    </button>
                    <button
                      style={btn}
                      onClick={() =>
                        void act(
                          () =>
                            post('record', {
                              queueItemId: item.id,
                              expectedUpdatedAt: item.updatedAt,
                              recordAction: 'deferred',
                            }),
                          'Deferred.',
                        )
                      }
                    >
                      Defer
                    </button>
                    <button
                      style={btn}
                      onClick={() =>
                        void act(
                          () =>
                            post('record', {
                              queueItemId: item.id,
                              expectedUpdatedAt: item.updatedAt,
                              recordAction: 'reported-canceled',
                            }),
                          'Canceled.',
                        )
                      }
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </article>
          )
        })}

      {/* 13A.4 — capture + work items */}
      <h3 style={{ fontSize: '14px', margin: '16px 0 6px' }}>
        Captured work (manual, operator-reported)
      </h3>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input
          placeholder="Paste an X post URL or shared text"
          aria-label="Capture an X post URL"
          value={captureText}
          onChange={(e) => setCaptureText(e.target.value)}
          style={{ ...input, flex: '1 1 320px' }}
        />
        <input
          placeholder="Note (optional)"
          aria-label="Capture note"
          value={captureNote}
          onChange={(e) => setCaptureNote(e.target.value)}
          style={{ ...input, flex: '1 1 160px' }}
        />
        <button
          style={primaryBtn}
          onClick={() =>
            void act(async () => {
              if (!firstSite) throw new Error('No X account site is available.')
              await post('capture', {
                siteId: firstSite,
                source: captureText,
                note: captureNote || undefined,
              })
              setCaptureText('')
              setCaptureNote('')
            }, 'Captured as a work item. Nothing was fetched from X.')
          }
        >
          Capture
        </button>
      </div>
      {data.workItems.map((item) => {
        const reply = item.remoteId
          ? buildXPostIntent({ text: item.replyDraft ?? '', inReplyTo: item.remoteId })
          : null
        return (
          <div
            key={item.id}
            style={{ borderTop: '1px solid #f1f5f9', padding: '8px 0', fontSize: '12px' }}
          >
            <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
              {item.sourceUrl}
            </a>{' '}
            · {item.status} · priority {item.priority}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
              <input
                placeholder="Reply draft (sent by you, in X)"
                aria-label="Reply draft"
                defaultValue={item.replyDraft ?? ''}
                onBlur={(e) =>
                  void act(
                    () => post('work-item', { itemId: item.id, replyDraft: e.target.value }),
                    'Reply draft saved.',
                  )
                }
                style={{ ...input, flex: '1 1 260px' }}
              />
              {reply?.ok && (
                <a
                  href={reply.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ ...btn, textDecoration: 'none' }}
                >
                  Open reply in X
                </a>
              )}
              {item.status !== 'resolved' && (
                <button
                  style={btn}
                  onClick={() =>
                    void act(
                      () => post('work-item', { itemId: item.id, status: 'resolved' }),
                      'Work item resolved.',
                    )
                  }
                >
                  Resolve
                </button>
              )}
            </div>
          </div>
        )
      })}

      {/* 13A.5 — saved searches + outcomes */}
      <h3 style={{ fontSize: '14px', margin: '16px 0 6px' }}>
        Saved searches (open in X on demand)
      </h3>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input
          placeholder="Label"
          aria-label="Saved search label"
          value={queryLabel}
          onChange={(e) => setQueryLabel(e.target.value)}
          style={{ ...input, flex: '0 1 160px' }}
        />
        <input
          placeholder='Query, e.g. "brand name" OR @handle'
          aria-label="Saved search query"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          style={{ ...input, flex: '1 1 260px' }}
        />
        <button
          style={btn}
          onClick={() =>
            void act(async () => {
              if (!firstSite) throw new Error('No X account site is available.')
              await post('save-query', {
                siteId: firstSite,
                label: queryLabel,
                query: queryText,
                queryKind: 'brand-phrase',
              })
              setQueryLabel('')
              setQueryText('')
            }, 'Saved search stored. It is a launcher only — nothing is collected automatically.')
          }
        >
          Save search
        </button>
      </div>
      {data.savedQueries.map((saved) => (
        <div key={saved.id} style={{ fontSize: '12px', padding: '4px 0' }}>
          <strong>{saved.label}</strong> — {saved.query}{' '}
          <button
            style={btn}
            onClick={() =>
              void act(async () => {
                const result = await post('open-query', { queryId: saved.id, latest: true })
                window.open(String(result.url), '_blank', 'noopener,noreferrer')
              }, 'Search opened in X.')
            }
          >
            Open in X
          </button>
        </div>
      ))}
      <p style={{ fontSize: '12px', color: '#475569' }}>
        Outcomes so far — handoffs opened: {data.summary.handoffOpened} · operator-reported
        published: {data.summary.operatorReportedPublished} · reported scheduled:{' '}
        {data.summary.reportedScheduled} · work items resolved: {data.summary.workItemsResolved}. X
        impressions and reach are <strong>unavailable</strong> in assisted mode (not zero, not
        estimated); first-party conversions are reported by the acquisition attribution surface.
      </p>
      <p style={{ fontSize: '12px', color: '#475569' }}>
        Direct-API pricing: {data.pricing.label}
        {data.pricing.source && (
          <>
            {' '}
            Source: {data.pricing.source} ({data.pricing.state}).
          </>
        )}{' '}
        Estimated API fees avoided by assisted posts prepared here: $
        {(data.feesAvoided.microUsd / 1_000_000).toFixed(2)} — {data.feesAvoided.label}
      </p>
    </section>
  )
}
