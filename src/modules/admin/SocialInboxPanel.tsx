'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * SOI-05 — the unified operations inbox, mounted inside the
 * Social Command Center (charter §7 SOI-05; gates A16–A19;
 * pre-clear defaults adopted 2026-12-18).
 *
 * Solo-creator-first: the queue, thread and composer are the
 * whole surface. Team furniture (SLA chips, routing, settings)
 * renders only when the site's inbox settings enable it. The
 * phone is the primary surface: below the breakpoint the layout
 * becomes a drilldown (list → conversation → composer) with a
 * back button; desktop shows the split view.
 *
 * Privacy is structural, not cosmetic: the server never sends a
 * preview for a private conversation, staff notes render as
 * notes (never as provider content), and there is no bulk-send
 * control anywhere in this component — bulk covers assign, tag
 * and resolve only. Replies leave through the action-intent
 * family on /api/admin/social/inbound (create → approve → queue
 * → execute), so approval and honest receipts stay in one place.
 */

type InboxRow = {
  id: string
  siteId: string
  accountId: string
  network: string | null
  channelType: string
  status: string
  assigneeId: string | null
  priority: string
  tags: string[]
  lastInboundAt: string | null
  policyExpiresAt: string | null
  version: number
  unread: boolean
  unresolved: boolean
  private: boolean
  preview: string | null
  participantName: string | null
  participantHandle: string | null
  sla: {
    firstResponseDueAt: string | null
    resolutionDueAt: string | null
    firstResponseBreached: boolean
    resolutionBreached: boolean
  } | null
}

type InboxItem = {
  id: string
  direction: 'inbound' | 'outbound' | 'note'
  body: string | null
  remoteAt: string
  visibility: string
  deleted?: boolean
  participant?: string | { id: string } | null
  receipt?: Record<string, unknown> | null
}

type InboxIntent = {
  id: string
  operation: string
  state: string
  content?: { body?: string } | null
  completionKind?: string | null
  receipt?: Record<string, unknown> | null
}

type AiSuggestion = {
  id: string
  kind: 'reply-draft' | 'triage'
  status: 'pending' | 'accepted' | 'dismissed'
  body?: string | null
  suggestion?: {
    priority: string
    tags: string[]
    sentiment: string
    reason: string
  } | null
  source: 'ai' | 'local'
  providerKey?: string | null
  model?: string | null
  createdAt: string
}

type Detail = {
  conversation: Record<string, any>
  items: InboxItem[]
  participants: Record<string, { displayName?: string; handle?: string } | null>
  intents: InboxIntent[]
  unread: boolean
  possibleDuplicates: unknown[]
  aiSuggestions?: AiSuggestion[]
}

type SavedReply = {
  id: string
  kind: 'reply' | 'signature'
  title: string
  body: string
}

type InboxView = { id: string; name: string; filters: Record<string, unknown>; shared: boolean }

type InboxSettings = {
  teamFeaturesEnabled: boolean
  businessHours: unknown
  slaPolicy: unknown
  routing: unknown
  escalation: unknown
  aiAssist?: { privateContentExternal?: boolean } | null
} | null

type WhatsAppTemplate = {
  id: string
  name: string
  language: string
  category: string
  bodyText: string
  parameterCount: number
}

type WhatsAppState = {
  phoneMasked: string
  window: { open: boolean; expiresAt: string | null; msRemaining: number }
  policyExpiresAt: string | null
  optIn: { status: string; source: string; recordedAt: string } | null
  templates: WhatsAppTemplate[]
  month: {
    capUsd: number | null
    committedUsd: number
    serviceReplies: number
    billableSends: number
  }
} | null

const STATUS_OPTIONS = ['', 'new', 'assigned', 'open', 'pending', 'snoozed', 'resolved']
const CHANNEL_OPTIONS = ['', 'public-comment', 'mention', 'direct', 'review', 'other']

const panelStyle: React.CSSProperties = {
  backgroundColor: '#ffffff',
  borderRadius: '12px',
  border: '1px solid #e5e7eb',
  padding: '16px',
  marginTop: '24px',
}
const inputStyle: React.CSSProperties = {
  fontSize: '13px',
  padding: '6px 8px',
  borderRadius: '6px',
  border: '1px solid #d1d5db',
  backgroundColor: '#ffffff',
  color: '#111827',
}
const buttonStyle: React.CSSProperties = {
  fontSize: '12px',
  padding: '6px 10px',
  borderRadius: '6px',
  border: '1px solid #d1d5db',
  backgroundColor: '#ffffff',
  color: '#111827',
  cursor: 'pointer',
}

export default function SocialInboxPanel() {
  const [rows, setRows] = useState<InboxRow[]>([])
  const [views, setViews] = useState<InboxView[]>([])
  const [savedReplies, setSavedReplies] = useState<SavedReply[]>([])
  const [settings, setSettings] = useState<InboxSettings>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [search, setSearch] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [unresolvedOnly, setUnresolvedOnly] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [replyBody, setReplyBody] = useState('')
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null)
  const [noteBody, setNoteBody] = useState('')
  const [assigneeInput, setAssigneeInput] = useState('')
  const [snoozeInput, setSnoozeInput] = useState('')
  const [resolveReason, setResolveReason] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [bulkTag, setBulkTag] = useState('')
  const [viewName, setViewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [whatsapp, setWhatsapp] = useState<WhatsAppState>(null)
  const [templateKey, setTemplateKey] = useState('')
  const [templateParams, setTemplateParams] = useState('')

  const activeSiteId = useMemo(() => {
    const selected = rows.find((row) => row.id === selectedId)
    return selected?.siteId ?? rows[0]?.siteId ?? detail?.conversation?.site ?? null
  }, [rows, selectedId, detail])

  const currentFilters = useCallback(() => {
    const filters: Record<string, string> = {}
    if (statusFilter) filters.status = statusFilter
    if (channelFilter) filters.channelType = channelFilter
    if (priorityFilter) filters.priority = priorityFilter
    if (tagFilter) filters.tag = tagFilter
    if (search) filters.search = search
    return filters
  }, [statusFilter, channelFilter, priorityFilter, tagFilter, search])

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams(currentFilters())
      if (unreadOnly) params.set('unreadOnly', 'true')
      if (unresolvedOnly) params.set('unresolvedOnly', 'true')
      if (activeSiteId) params.set('siteId', activeSiteId)
      const res = await fetch(`/api/admin/social/inbox?${params.toString()}`)
      if (!res.ok) throw new Error(`Inbox failed to load (${res.status}).`)
      const data = await res.json()
      setRows(data.rows ?? [])
      if (data.views) setViews(data.views)
      if (data.savedReplies) setSavedReplies(data.savedReplies)
      if (data.settings !== undefined) setSettings(data.settings)
      setError(null)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Inbox failed to load.')
    }
  }, [currentFilters, unreadOnly, unresolvedOnly, activeSiteId])

  useEffect(() => {
    void load()
  }, [load])

  const loadDetail = useCallback(async (conversationId: string) => {
    try {
      const res = await fetch(
        `/api/admin/social/inbox?conversationId=${encodeURIComponent(conversationId)}`,
      )
      if (!res.ok) throw new Error(`Conversation failed to load (${res.status}).`)
      const data = (await res.json()) as Detail
      setDetail(data)
      setTagsInput((data.conversation.tags ?? []).join(', '))
      setConflict(null)
      // WhatsApp slice: pull the thread's window / opt-in /
      // template / spend state for the composer strip. (Direct
      // fetch: intentPost is declared below this callback.)
      if (data.conversation.network === 'whatsapp') {
        const state = await fetch('/api/admin/social/inbound', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'whatsapp-thread-state',
            accountId: data.conversation.account,
            conversationId,
          }),
        })
          .then(async (res) => (res.ok ? ((await res.json()) as { whatsapp?: unknown }) : null))
          .catch(() => null)
        setWhatsapp((state?.whatsapp as WhatsAppState) ?? null)
        setTemplateKey('')
        setTemplateParams('')
      } else {
        setWhatsapp(null)
      }
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : 'Conversation failed to load.')
    }
  }, [])

  const openConversation = async (conversationId: string) => {
    setSelectedId(conversationId)
    setMobilePane('detail')
    await loadDetail(conversationId)
    // Opening a thread marks it read for this operator only.
    await post({ action: 'mark-read', conversationId }).catch(() => undefined)
    void load()
  }

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/admin/social/inbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      if (res.status === 409) {
        setConflict(data.error ?? 'This conversation changed. Reload before acting.')
        throw new Error('conflict')
      }
      throw new Error(data.error ?? `Action failed (${res.status}).`)
    }
    return data
  }

  const intentPost = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/admin/social/inbound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `Intent action failed (${res.status}).`)
    return data
  }

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      if (selectedId) await loadDetail(selectedId)
      void load()
    } catch (actionError) {
      if (actionError instanceof Error && actionError.message !== 'conflict')
        setError(actionError.message)
    } finally {
      setBusy(false)
    }
  }

  const transition = (transitionName: string, extra: Record<string, unknown> = {}) => {
    if (!detail) return
    void act(() =>
      post({
        action: 'transition',
        conversationId: detail.conversation.id,
        expectedVersion: detail.conversation.version,
        transition: transitionName,
        ...extra,
      }),
    )
  }

  const conversation = detail?.conversation
  const replyOperation = conversation?.channelType === 'direct' ? 'reply-private' : 'reply-public'
  const isWhatsApp = conversation?.network === 'whatsapp'
  // The composer locks to approved templates when the 24-hour
  // service window is closed (WhatsApp slice pre-clear #4).
  const whatsappWindowClosed = Boolean(isWhatsApp && whatsapp && !whatsapp.window.open)
  const selectedTemplate = whatsapp?.templates.find(
    (template) => `${template.name}|${template.language}` === templateKey,
  )
  const latestInbound = useMemo(
    () => [...(detail?.items ?? [])].reverse().find((item) => item.direction === 'inbound'),
    [detail],
  )
  const effectiveTargetId = replyTargetId ?? latestInbound?.id ?? null
  const signatures = savedReplies.filter((reply) => reply.kind === 'signature')
  const macros = savedReplies.filter((reply) => reply.kind === 'reply')

  const toggleChecked = (rowId: string) => {
    setChecked((previous) => {
      const next = new Set(previous)
      if (next.has(rowId)) next.delete(rowId)
      else next.add(rowId)
      return next
    })
  }

  const bulk = (bulkAction: string, extra: Record<string, unknown> = {}) => {
    void act(async () => {
      const data = await post({
        action: 'bulk',
        conversationIds: [...checked],
        bulkAction,
        ...extra,
      })
      const result = data.result as { conflicts: string[] }
      if (result?.conflicts?.length)
        setConflict(
          `${result.conflicts.length} selected conversation(s) changed underneath you and were skipped.`,
        )
      setChecked(new Set())
    })
  }

  return (
    <section data-testid="social-inbox-panel" style={panelStyle} aria-label="Operations inbox">
      <style>{`
        .soi05-grid { display: grid; grid-template-columns: 380px 1fr; gap: 16px; }
        .soi05-back { display: none; }
        @media (max-width: 760px) {
          .soi05-grid { grid-template-columns: 1fr; }
          .soi05-grid[data-mobile="list"] .soi05-pane-detail { display: none; }
          .soi05-grid[data-mobile="detail"] .soi05-pane-list { display: none; }
          .soi05-back { display: inline-block; }
        }
      `}</style>
      <h2 style={{ fontSize: '15px', fontWeight: 700, color: '#111827', margin: '0 0 4px 0' }}>
        Operations inbox
      </h2>
      <p style={{ fontSize: '12px', color: '#6b7280', margin: '0 0 12px 0' }}>
        Every conversation the connected accounts collect, in one queue. Replies go out as approved
        action intents with real receipts — nothing here sends silently, and private messages never
        appear in previews or search.
      </p>
      {error ? (
        <p role="alert" style={{ fontSize: '13px', color: '#b91c1c' }}>
          {error}
        </p>
      ) : null}
      {conflict ? (
        <p role="status" style={{ fontSize: '13px', color: '#92400e' }}>
          {conflict}{' '}
          <button
            type="button"
            style={buttonStyle}
            onClick={() => selectedId && void loadDetail(selectedId)}
          >
            Reload conversation
          </button>
        </p>
      ) : null}

      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}
        aria-label="Inbox filters"
      >
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Status{' '}
          <select
            aria-label="Filter by status"
            style={inputStyle}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status || 'Any'}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Channel{' '}
          <select
            aria-label="Filter by channel"
            style={inputStyle}
            value={channelFilter}
            onChange={(event) => setChannelFilter(event.target.value)}
          >
            {CHANNEL_OPTIONS.map((channel) => (
              <option key={channel} value={channel}>
                {channel || 'Any'}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Priority{' '}
          <select
            aria-label="Filter by priority"
            style={inputStyle}
            value={priorityFilter}
            onChange={(event) => setPriorityFilter(event.target.value)}
          >
            {['', 'low', 'normal', 'high'].map((priority) => (
              <option key={priority} value={priority}>
                {priority || 'Any'}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Tag{' '}
          <input
            aria-label="Filter by tag"
            style={inputStyle}
            value={tagFilter}
            onChange={(event) => setTagFilter(event.target.value)}
          />
        </label>
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Search people{' '}
          <input
            aria-label="Search by person or thread"
            style={inputStyle}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name, handle, thread"
          />
        </label>
        <label
          style={{
            fontSize: '12px',
            color: '#374151',
            display: 'flex',
            gap: '4px',
            alignItems: 'center',
          }}
        >
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(event) => setUnreadOnly(event.target.checked)}
          />{' '}
          Unread for me
        </label>
        <label
          style={{
            fontSize: '12px',
            color: '#374151',
            display: 'flex',
            gap: '4px',
            alignItems: 'center',
          }}
        >
          <input
            type="checkbox"
            checked={unresolvedOnly}
            onChange={(event) => setUnresolvedOnly(event.target.checked)}
          />{' '}
          Unresolved
        </label>
        <label style={{ fontSize: '12px', color: '#374151' }}>
          Saved view{' '}
          <select
            aria-label="Apply a saved view"
            style={inputStyle}
            defaultValue=""
            onChange={(event) => {
              const view = views.find((candidate) => candidate.id === event.target.value)
              if (!view) return
              const filters = view.filters as Record<string, string>
              setStatusFilter(filters.status ?? '')
              setChannelFilter(filters.channelType ?? '')
              setPriorityFilter(filters.priority ?? '')
              setTagFilter(filters.tag ?? '')
              setSearch(filters.search ?? '')
            }}
          >
            <option value="">Choose…</option>
            {views.map((view) => (
              <option key={view.id} value={view.id}>
                {view.name}
                {view.shared ? ' (shared)' : ''}
              </option>
            ))}
          </select>
        </label>
        <span style={{ display: 'flex', gap: '4px' }}>
          <input
            aria-label="New view name"
            style={inputStyle}
            value={viewName}
            onChange={(event) => setViewName(event.target.value)}
            placeholder="View name"
          />
          <button
            type="button"
            style={buttonStyle}
            disabled={!viewName || !activeSiteId || busy}
            onClick={() =>
              void act(async () => {
                await post({
                  action: 'view-create',
                  siteId: activeSiteId,
                  name: viewName,
                  filters: currentFilters(),
                })
                setViewName('')
              })
            }
          >
            Save view
          </button>
        </span>
      </div>

      {checked.size > 0 ? (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'center',
            backgroundColor: '#f9fafb',
            border: '1px solid #e5e7eb',
            borderRadius: '8px',
            padding: '8px',
            marginBottom: '12px',
          }}
          aria-label="Bulk actions"
        >
          <strong style={{ fontSize: '12px', color: '#111827' }}>{checked.size} selected</strong>
          <input
            aria-label="Bulk assignee user id"
            style={inputStyle}
            value={assigneeInput}
            onChange={(event) => setAssigneeInput(event.target.value)}
            placeholder="Assignee user id"
          />
          <button
            type="button"
            style={buttonStyle}
            disabled={!assigneeInput || busy}
            onClick={() => bulk('assign', { assigneeId: assigneeInput })}
          >
            Bulk assign
          </button>
          <input
            aria-label="Bulk tag"
            style={inputStyle}
            value={bulkTag}
            onChange={(event) => setBulkTag(event.target.value)}
            placeholder="Tag"
          />
          <button
            type="button"
            style={buttonStyle}
            disabled={!bulkTag || busy}
            onClick={() => bulk('tag', { tag: bulkTag })}
          >
            Bulk tag
          </button>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => bulk('resolve')}>
            Bulk resolve
          </button>
          <span style={{ fontSize: '12px', color: '#6b7280' }}>
            Bulk send does not exist here — replies are one conversation at a time.
          </span>
        </div>
      ) : null}

      <div className="soi05-grid" data-mobile={mobilePane}>
        <div className="soi05-pane-list">
          {rows.length === 0 ? (
            <p style={{ fontSize: '13px', color: '#6b7280' }}>
              Nothing in this queue. New conversations land here as the connected accounts collect
              them.
            </p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {rows.map((row) => (
                <li
                  key={row.id}
                  style={{
                    borderTop: '1px solid #f3f4f6',
                    padding: '8px 4px',
                    backgroundColor: row.id === selectedId ? '#f9fafb' : 'transparent',
                  }}
                >
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                    <input
                      type="checkbox"
                      aria-label={`Select conversation with ${row.participantName ?? 'unknown sender'}`}
                      checked={checked.has(row.id)}
                      onChange={() => toggleChecked(row.id)}
                      style={{ marginTop: '4px' }}
                    />
                    <button
                      type="button"
                      onClick={() => void openConversation(row.id)}
                      style={{
                        flex: 1,
                        textAlign: 'left',
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                      aria-label={`Open conversation with ${row.participantName ?? 'unknown sender'}, ${row.channelType}, status ${row.status}${row.unread ? ', unread' : ''}`}
                    >
                      <span
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '8px',
                          fontSize: '13px',
                          color: '#111827',
                        }}
                      >
                        <strong>
                          {row.unread ? '● ' : ''}
                          {row.participantName ?? row.participantHandle ?? 'Unknown sender'}
                        </strong>
                        <span style={{ color: '#6b7280', fontSize: '12px' }}>
                          {row.network ?? ''} · {row.channelType}
                        </span>
                      </span>
                      <span style={{ display: 'block', fontSize: '12px', color: '#374151' }}>
                        {row.private
                          ? 'Private conversation — open to read.'
                          : (row.preview ?? 'No preview.')}
                      </span>
                      <span style={{ display: 'block', fontSize: '12px', color: '#6b7280' }}>
                        {row.status} · {row.priority}
                        {row.tags.length ? ` · ${row.tags.join(', ')}` : ''}
                        {row.sla?.firstResponseBreached || row.sla?.resolutionBreached ? (
                          <span style={{ color: '#b91c1c' }}> · SLA breached</span>
                        ) : row.sla?.firstResponseDueAt ? (
                          <span> · first response due {row.sla.firstResponseDueAt}</span>
                        ) : null}
                      </span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="soi05-pane-detail">
          {!detail || !conversation ? (
            <p style={{ fontSize: '13px', color: '#6b7280' }}>
              Pick a conversation to read it, reply, take notes and move it through the queue.
            </p>
          ) : (
            <div>
              <button
                type="button"
                className="soi05-back"
                style={buttonStyle}
                onClick={() => setMobilePane('list')}
              >
                ← Back to queue
              </button>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px',
                  alignItems: 'center',
                  margin: '8px 0',
                }}
              >
                <strong style={{ fontSize: '14px', color: '#111827' }}>
                  {conversation.channelType} · {conversation.effectiveStatus ?? conversation.status}
                </strong>
                {conversation.remoteUrl ? (
                  <a
                    href={conversation.remoteUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: '12px' }}
                  >
                    Open on the network
                  </a>
                ) : null}
                {conversation.policyExpiresAt ? (
                  <span style={{ fontSize: '12px', color: '#92400e' }}>
                    Reply window closes {conversation.policyExpiresAt}
                  </span>
                ) : null}
              </div>
              {detail.possibleDuplicates.length > 0 ? (
                <p role="status" style={{ fontSize: '12px', color: '#92400e' }}>
                  Possible duplicate: the same person sent the same message in another conversation
                  a few minutes apart. Nothing was merged — check before replying twice.
                </p>
              ) : null}
              <div
                style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}
                aria-label="Queue actions"
              >
                <input
                  aria-label="Assignee user id"
                  style={inputStyle}
                  value={assigneeInput}
                  onChange={(event) => setAssigneeInput(event.target.value)}
                  placeholder="Assignee user id"
                />
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={!assigneeInput || busy}
                  onClick={() => transition('assign', { assigneeId: assigneeInput })}
                >
                  Assign
                </button>
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy}
                  onClick={() => transition('unassign')}
                >
                  Unassign
                </button>
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy}
                  onClick={() => transition('pending')}
                >
                  Pending
                </button>
                <input
                  aria-label="Snooze until"
                  type="datetime-local"
                  style={inputStyle}
                  value={snoozeInput}
                  onChange={(event) => setSnoozeInput(event.target.value)}
                />
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={!snoozeInput || busy}
                  onClick={() =>
                    transition('snooze', {
                      snoozeUntil: new Date(snoozeInput).toISOString(),
                    })
                  }
                >
                  Snooze
                </button>
                <input
                  aria-label="Resolution reason"
                  style={inputStyle}
                  value={resolveReason}
                  onChange={(event) => setResolveReason(event.target.value)}
                  placeholder="Resolution reason"
                />
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy}
                  onClick={() => transition('resolve', { resolutionReason: resolveReason || null })}
                >
                  Resolve
                </button>
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy}
                  onClick={() => transition('reopen')}
                >
                  Reopen
                </button>
                <button
                  type="button"
                  style={buttonStyle}
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      post({ action: 'mark-read', conversationId: conversation.id, unread: true }),
                    )
                  }
                >
                  Mark unread
                </button>
                <label style={{ fontSize: '12px', color: '#374151' }}>
                  Priority{' '}
                  <select
                    aria-label="Set priority"
                    style={inputStyle}
                    value={conversation.priority}
                    onChange={(event) =>
                      void act(() =>
                        post({
                          action: 'priority',
                          conversationId: conversation.id,
                          expectedVersion: conversation.version,
                          priority: event.target.value,
                        }),
                      )
                    }
                  >
                    {['low', 'normal', 'high'].map((priority) => (
                      <option key={priority} value={priority}>
                        {priority}
                      </option>
                    ))}
                  </select>
                </label>
                <span style={{ display: 'flex', gap: '4px' }}>
                  <input
                    aria-label="Tags, comma separated"
                    style={inputStyle}
                    value={tagsInput}
                    onChange={(event) => setTagsInput(event.target.value)}
                    placeholder="Tags, comma separated"
                  />
                  <button
                    type="button"
                    style={buttonStyle}
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        post({
                          action: 'tags',
                          conversationId: conversation.id,
                          expectedVersion: conversation.version,
                          tags: tagsInput
                            .split(',')
                            .map((tag) => tag.trim())
                            .filter(Boolean),
                        }),
                      )
                    }
                  >
                    Save tags
                  </button>
                </span>
              </div>

              <ol
                style={{ listStyle: 'none', margin: 0, padding: 0 }}
                aria-label="Conversation thread"
              >
                {detail.items.map((item) => {
                  const participant = item.participant
                    ? detail.participants[
                        typeof item.participant === 'string'
                          ? item.participant
                          : item.participant.id
                      ]
                    : null
                  return (
                    <li
                      key={item.id}
                      style={{
                        borderTop: '1px solid #f3f4f6',
                        padding: '8px 4px',
                        backgroundColor: item.direction === 'note' ? '#fffbeb' : 'transparent',
                      }}
                    >
                      <div style={{ fontSize: '12px', color: '#6b7280' }}>
                        {item.direction === 'note'
                          ? 'Staff note — private, never sent'
                          : item.direction === 'inbound'
                            ? `${participant?.displayName ?? participant?.handle ?? 'Sender'} · ${item.remoteAt}`
                            : `Us · ${item.remoteAt}`}
                        {item.visibility === 'private' && item.direction !== 'note'
                          ? ' · private'
                          : ''}
                      </div>
                      <p
                        style={{
                          fontSize: '13px',
                          color: '#111827',
                          margin: '2px 0',
                          whiteSpace: 'pre-wrap',
                        }}
                      >
                        {item.deleted
                          ? 'This message was deleted on the network.'
                          : (item.body ?? '')}
                      </p>
                      {item.direction === 'inbound' && !item.deleted ? (
                        <button
                          type="button"
                          style={buttonStyle}
                          onClick={() => setReplyTargetId(item.id)}
                          aria-label="Reply to this message"
                        >
                          Reply to this
                        </button>
                      ) : null}
                      {item.receipt ? (
                        <div style={{ fontSize: '12px', color: '#6b7280' }}>
                          Receipt: {JSON.stringify(item.receipt)}
                        </div>
                      ) : null}
                    </li>
                  )
                })}
              </ol>

              {isWhatsApp && whatsapp ? (
                <div
                  style={{
                    marginTop: '12px',
                    border: '1px solid #d1d5db',
                    borderRadius: '8px',
                    padding: '10px',
                  }}
                  aria-label="WhatsApp thread state"
                >
                  <div style={{ fontSize: '12px', color: '#374151' }}>
                    <strong>WhatsApp</strong> · {whatsapp.phoneMasked} ·{' '}
                    {whatsapp.window.open
                      ? `Service window open — ${Math.floor(whatsapp.window.msRemaining / 3_600_000)}h ${Math.floor((whatsapp.window.msRemaining % 3_600_000) / 60_000)}m left to reply free-form`
                      : 'Service window closed — free-form replies are locked; an approved template is the only send'}{' '}
                    · Opt-in:{' '}
                    {whatsapp.optIn
                      ? `${whatsapp.optIn.status} (${whatsapp.optIn.source})`
                      : 'none recorded — template sends stay refused'}{' '}
                    · This month: ${whatsapp.month.committedUsd.toFixed(4)} committed
                    {whatsapp.month.capUsd != null
                      ? ` of $${whatsapp.month.capUsd.toFixed(2)} cap`
                      : ' — no spend cap recorded, paid sends stay blocked'}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
                    <button
                      type="button"
                      style={buttonStyle}
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          intentPost({
                            action: 'whatsapp-sync-templates',
                            accountId: conversation.account,
                          }),
                        )
                      }
                    >
                      Sync templates
                    </button>
                    <button
                      type="button"
                      style={buttonStyle}
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          intentPost({
                            action: 'whatsapp-record-opt-in',
                            accountId: conversation.account,
                            conversationId: conversation.id,
                            optInStatus: 'opted-in',
                          }),
                        )
                      }
                    >
                      Record opt-in
                    </button>
                    <button
                      type="button"
                      style={buttonStyle}
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          intentPost({
                            action: 'whatsapp-record-opt-in',
                            accountId: conversation.account,
                            conversationId: conversation.id,
                            optInStatus: 'opted-out',
                          }),
                        )
                      }
                    >
                      Record opt-out
                    </button>
                    <button
                      type="button"
                      style={buttonStyle}
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          intentPost({
                            action: 'whatsapp-record-opt-in',
                            accountId: conversation.account,
                            conversationId: conversation.id,
                            optInStatus: 'blocked',
                          }),
                        )
                      }
                    >
                      Block number
                    </button>
                  </div>
                  {whatsappWindowClosed ? (
                    <div style={{ marginTop: '8px' }} aria-label="Template composer">
                      <label
                        style={{
                          display: 'block',
                          fontSize: '12px',
                          color: '#374151',
                          marginBottom: '4px',
                        }}
                      >
                        Approved template (window closed)
                        {whatsapp.templates.length === 0
                          ? ' — none synced yet; use Sync templates'
                          : ''}
                      </label>
                      <select
                        aria-label="Approved template"
                        style={inputStyle}
                        value={templateKey}
                        onChange={(event) => setTemplateKey(event.target.value)}
                      >
                        <option value="">Choose a template…</option>
                        {whatsapp.templates.map((template) => (
                          <option key={template.id} value={`${template.name}|${template.language}`}>
                            {template.name} ({template.language}, {template.category})
                          </option>
                        ))}
                      </select>
                      {selectedTemplate ? (
                        <p style={{ fontSize: '12px', color: '#6b7280', whiteSpace: 'pre-wrap' }}>
                          {selectedTemplate.bodyText}
                        </p>
                      ) : null}
                      {selectedTemplate && selectedTemplate.parameterCount > 0 ? (
                        <input
                          aria-label="Template parameters, comma separated"
                          style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }}
                          value={templateParams}
                          onChange={(event) => setTemplateParams(event.target.value)}
                          placeholder={`Values for the ${selectedTemplate.parameterCount} template parameter(s), comma separated`}
                        />
                      ) : null}
                      <button
                        type="button"
                        style={{ ...buttonStyle, marginTop: '6px' }}
                        disabled={!selectedTemplate || !effectiveTargetId || busy}
                        onClick={() =>
                          void act(async () => {
                            await intentPost({
                              action: 'create-intent',
                              accountId: conversation.account,
                              conversationId: conversation.id,
                              targetItemId: effectiveTargetId,
                              operation: 'template-message',
                              templateName: selectedTemplate?.name,
                              templateLanguage: selectedTemplate?.language,
                              templateParameters: templateParams
                                ? templateParams.split(',').map((value) => value.trim())
                                : [],
                            })
                            setTemplateKey('')
                            setTemplateParams('')
                          })
                        }
                      >
                        Create template intent
                      </button>
                      <p style={{ fontSize: '12px', color: '#6b7280' }}>
                        A template send is a per-message charge on your own Meta account. It needs a
                        recorded opt-in and your monthly spend cap, and it settles in the spend
                        ledger with the provider&apos;s receipt — never sent in bulk, one
                        conversation at a time.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div style={{ marginTop: '12px' }} aria-label="AI assist">
                <div
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}
                >
                  <strong style={{ fontSize: '13px', color: '#111827' }}>AI assist</strong>
                  <button
                    type="button"
                    style={buttonStyle}
                    disabled={busy}
                    onClick={() =>
                      void act(() => post({ action: 'ai-draft', conversationId: conversation.id }))
                    }
                  >
                    Draft a reply
                  </button>
                  <button
                    type="button"
                    style={buttonStyle}
                    disabled={busy}
                    onClick={() =>
                      void act(() => post({ action: 'ai-triage', conversationId: conversation.id }))
                    }
                  >
                    Suggest triage
                  </button>
                </div>
                <p style={{ fontSize: '12px', color: '#6b7280', margin: '4px 0 0 0' }}>
                  Suggestions only — nothing is sent or applied until you decide. With no AI
                  provider configured (or for private messages you have not opted in), a local
                  saved-reply / rules suggestion is offered instead.
                </p>
                {(detail.aiSuggestions ?? [])
                  .filter((suggestion) => suggestion.status === 'pending')
                  .map((suggestion) => (
                    <div
                      key={suggestion.id}
                      style={{
                        border: '1px solid #e5e7eb',
                        borderRadius: '8px',
                        padding: '8px',
                        marginTop: '8px',
                      }}
                    >
                      <span style={{ fontSize: '12px', color: '#6b7280' }}>
                        {suggestion.kind === 'reply-draft' ? 'Draft reply' : 'Triage suggestion'} ·{' '}
                        {suggestion.source === 'ai'
                          ? `AI (${suggestion.providerKey ?? 'provider'}${suggestion.model ? ` · ${suggestion.model}` : ''})`
                          : 'Local (no provider)'}
                      </span>
                      {suggestion.kind === 'reply-draft' ? (
                        <p
                          style={{
                            fontSize: '13px',
                            color: '#111827',
                            whiteSpace: 'pre-wrap',
                            margin: '6px 0',
                          }}
                        >
                          {suggestion.body}
                        </p>
                      ) : suggestion.suggestion ? (
                        <div style={{ margin: '6px 0' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                            <span
                              style={{
                                fontSize: '11px',
                                padding: '2px 6px',
                                borderRadius: '999px',
                                border: '1px solid #d1d5db',
                                color: '#374151',
                              }}
                            >
                              priority: {suggestion.suggestion.priority}
                            </span>
                            <span
                              style={{
                                fontSize: '11px',
                                padding: '2px 6px',
                                borderRadius: '999px',
                                border: '1px solid #d1d5db',
                                color: '#374151',
                              }}
                            >
                              sentiment: {suggestion.suggestion.sentiment}
                            </span>
                            {suggestion.suggestion.tags.map((tag) => (
                              <span
                                key={tag}
                                style={{
                                  fontSize: '11px',
                                  padding: '2px 6px',
                                  borderRadius: '999px',
                                  border: '1px solid #d1d5db',
                                  color: '#374151',
                                }}
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                          <p style={{ fontSize: '12px', color: '#374151', margin: '4px 0 0 0' }}>
                            {suggestion.suggestion.reason}
                          </p>
                        </div>
                      ) : null}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {suggestion.kind === 'reply-draft' ? (
                          <>
                            <button
                              type="button"
                              style={buttonStyle}
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  setReplyBody(suggestion.body ?? '')
                                  await post({
                                    action: 'ai-suggestion-decide',
                                    suggestionId: suggestion.id,
                                    decision: 'accepted',
                                  })
                                })
                              }
                            >
                              Use draft
                            </button>
                            <button
                              type="button"
                              style={buttonStyle}
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  setReplyBody(suggestion.body ?? '')
                                  await post({
                                    action: 'ai-suggestion-decide',
                                    suggestionId: suggestion.id,
                                    decision: 'accepted',
                                  })
                                })
                              }
                            >
                              Edit draft
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                post({
                                  action: 'ai-suggestion-decide',
                                  suggestionId: suggestion.id,
                                  decision: 'accepted',
                                }),
                              )
                            }
                          >
                            Accept triage
                          </button>
                        )}
                        <button
                          type="button"
                          style={buttonStyle}
                          disabled={busy}
                          onClick={() =>
                            void act(() =>
                              post({
                                action: 'ai-suggestion-decide',
                                suggestionId: suggestion.id,
                                decision: 'dismissed',
                              }),
                            )
                          }
                        >
                          Dismiss
                        </button>
                      </div>
                      {suggestion.kind === 'triage' ? (
                        <p style={{ fontSize: '12px', color: '#6b7280', margin: '4px 0 0 0' }}>
                          Accepting records your decision — apply priority or tags with the queue
                          controls when you are ready.
                        </p>
                      ) : null}
                    </div>
                  ))}
              </div>

              <div style={{ marginTop: '12px' }} aria-label="Reply composer">
                <label
                  style={{
                    display: 'block',
                    fontSize: '12px',
                    color: '#374151',
                    marginBottom: '4px',
                  }}
                >
                  Reply ({replyOperation === 'reply-private' ? 'private reply' : 'public reply'})
                  {effectiveTargetId ? '' : ' — pick a message to reply to first'}
                  {whatsappWindowClosed
                    ? ' — locked: the WhatsApp service window is closed, use an approved template above'
                    : ''}
                </label>
                <textarea
                  aria-label="Reply text"
                  style={{
                    ...inputStyle,
                    width: '100%',
                    minHeight: '72px',
                    boxSizing: 'border-box',
                  }}
                  value={replyBody}
                  disabled={whatsappWindowClosed}
                  onChange={(event) => setReplyBody(event.target.value)}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
                  <select
                    aria-label="Insert a saved reply"
                    style={inputStyle}
                    defaultValue=""
                    onChange={(event) => {
                      const macro = macros.find((candidate) => candidate.id === event.target.value)
                      if (macro) setReplyBody(macro.body)
                    }}
                  >
                    <option value="">Saved replies…</option>
                    {macros.map((macro) => (
                      <option key={macro.id} value={macro.id}>
                        {macro.title}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Append a signature"
                    style={inputStyle}
                    defaultValue=""
                    onChange={(event) => {
                      const signature = signatures.find(
                        (candidate) => candidate.id === event.target.value,
                      )
                      if (signature)
                        setReplyBody((previous) =>
                          previous ? `${previous}\n${signature.body}` : signature.body,
                        )
                    }}
                  >
                    <option value="">Signature…</option>
                    {signatures.map((signature) => (
                      <option key={signature.id} value={signature.id}>
                        {signature.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    style={buttonStyle}
                    disabled={!replyBody || !effectiveTargetId || busy || whatsappWindowClosed}
                    onClick={() =>
                      void act(async () => {
                        await intentPost({
                          action: 'create-intent',
                          accountId: conversation.account,
                          conversationId: conversation.id,
                          targetItemId: effectiveTargetId,
                          operation: replyOperation,
                          replyBody,
                        })
                        setReplyBody('')
                      })
                    }
                  >
                    Create reply intent
                  </button>
                </div>
                <p style={{ fontSize: '12px', color: '#6b7280' }}>
                  An intent is a draft until you approve it; sending re-checks the account&apos;s
                  rights at that moment, and the receipt below is the provider&apos;s own answer.
                </p>
              </div>

              {detail.intents.length > 0 ? (
                <div style={{ marginTop: '8px' }} aria-label="Action intents">
                  <strong style={{ fontSize: '13px', color: '#111827' }}>Action intents</strong>
                  <ul style={{ listStyle: 'none', margin: '4px 0 0 0', padding: 0 }}>
                    {detail.intents.map((intent) => (
                      <li
                        key={intent.id}
                        style={{
                          fontSize: '12px',
                          color: '#374151',
                          borderTop: '1px solid #f3f4f6',
                          padding: '6px 0',
                        }}
                      >
                        <span>
                          {intent.operation} · {intent.state}
                          {intent.completionKind ? ` · ${intent.completionKind}` : ''}
                          {intent.content?.body ? ` — ${intent.content.body}` : ''}
                        </span>{' '}
                        {intent.state === 'draft' ? (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                intentPost({ action: 'approve-intent', intentId: intent.id }),
                              )
                            }
                          >
                            Approve
                          </button>
                        ) : null}{' '}
                        {intent.state === 'approved' ? (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                intentPost({ action: 'queue-intent', intentId: intent.id }),
                              )
                            }
                          >
                            Queue
                          </button>
                        ) : null}{' '}
                        {intent.state === 'approved' || intent.state === 'queued' ? (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                intentPost({ action: 'execute-intent', intentId: intent.id }),
                              )
                            }
                          >
                            Send now
                          </button>
                        ) : null}{' '}
                        {intent.state === 'unknown' ? (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                intentPost({ action: 'reconcile-intent', intentId: intent.id }),
                              )
                            }
                          >
                            Reconcile
                          </button>
                        ) : null}{' '}
                        {['draft', 'approved', 'queued', 'unknown', 'failed'].includes(
                          intent.state,
                        ) ? (
                          <button
                            type="button"
                            style={buttonStyle}
                            disabled={busy}
                            onClick={() =>
                              void act(() =>
                                intentPost({ action: 'cancel-intent', intentId: intent.id }),
                              )
                            }
                          >
                            Cancel
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div style={{ marginTop: '12px' }} aria-label="Staff note composer">
                <label
                  style={{
                    display: 'block',
                    fontSize: '12px',
                    color: '#374151',
                    marginBottom: '4px',
                  }}
                >
                  Staff note (private — never sent to the network)
                </label>
                <textarea
                  aria-label="Staff note text"
                  style={{
                    ...inputStyle,
                    width: '100%',
                    minHeight: '48px',
                    boxSizing: 'border-box',
                  }}
                  value={noteBody}
                  onChange={(event) => setNoteBody(event.target.value)}
                />
                <button
                  type="button"
                  style={{ ...buttonStyle, marginTop: '6px' }}
                  disabled={!noteBody || busy}
                  onClick={() =>
                    void act(async () => {
                      await post({
                        action: 'note',
                        conversationId: conversation.id,
                        body: noteBody,
                      })
                      setNoteBody('')
                    })
                  }
                >
                  Add note
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <details style={{ marginTop: '16px' }}>
        <summary style={{ fontSize: '13px', fontWeight: 600, color: '#111827', cursor: 'pointer' }}>
          Saved replies &amp; signatures
        </summary>
        <SavedRepliesManager
          savedReplies={savedReplies}
          siteId={activeSiteId}
          onCreate={async (data) => {
            await post({ action: 'saved-reply-create', ...data })
            void load()
          }}
          onDelete={async (savedReplyId) => {
            await post({ action: 'saved-reply-delete', savedReplyId })
            void load()
          }}
        />
      </details>

      <details style={{ marginTop: '12px' }}>
        <summary style={{ fontSize: '13px', fontWeight: 600, color: '#111827', cursor: 'pointer' }}>
          Team &amp; SLA settings
        </summary>
        <p style={{ fontSize: '12px', color: '#6b7280', margin: '8px 0' }}>
          Team furniture — business hours, SLA budgets, round-robin routing, escalation — is built
          in but stays hidden until you turn it on for a site. A solo creator never has to see it.
        </p>
        <InboxSettingsForm
          settings={settings}
          siteId={activeSiteId}
          onSave={async (data) => {
            await post({ action: 'settings-update', ...data })
            void load()
          }}
        />
      </details>

      <div style={{ marginTop: '12px' }}>
        <button
          type="button"
          style={buttonStyle}
          disabled={busy}
          onClick={() =>
            void act(async () => {
              const data = await post({
                action: 'export',
                filters: currentFilters(),
                includePrivate: false,
              })
              const blob = new Blob([JSON.stringify(data.export, null, 2)], {
                type: 'application/json',
              })
              const url = URL.createObjectURL(blob)
              const anchor = document.createElement('a')
              anchor.href = url
              anchor.download = 'inbox-export.json'
              anchor.click()
              URL.revokeObjectURL(url)
            })
          }
        >
          Export this queue (public content only)
        </button>
        <span style={{ fontSize: '12px', color: '#6b7280', marginLeft: '8px' }}>
          Private messages and staff notes are withheld from exports by default.
        </span>
      </div>
    </section>
  )
}

function SavedRepliesManager({
  savedReplies,
  siteId,
  onCreate,
  onDelete,
}: {
  savedReplies: SavedReply[]
  siteId: string | null
  onCreate: (data: Record<string, unknown>) => Promise<void>
  onDelete: (id: string) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [kind, setKind] = useState<'reply' | 'signature'>('reply')
  return (
    <div style={{ marginTop: '8px' }}>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {savedReplies.map((reply) => (
          <li
            key={reply.id}
            style={{
              fontSize: '12px',
              color: '#374151',
              padding: '4px 0',
              borderTop: '1px solid #f3f4f6',
            }}
          >
            <strong>{reply.title}</strong> ({reply.kind}) — {reply.body}{' '}
            <button type="button" style={buttonStyle} onClick={() => void onDelete(reply.id)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
        <input
          aria-label="Saved reply title"
          style={inputStyle}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Title"
        />
        <select
          aria-label="Saved reply kind"
          style={inputStyle}
          value={kind}
          onChange={(event) => setKind(event.target.value as 'reply' | 'signature')}
        >
          <option value="reply">Reply</option>
          <option value="signature">Signature</option>
        </select>
        <input
          aria-label="Saved reply text"
          style={{ ...inputStyle, flex: 1, minWidth: '200px' }}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Text"
        />
        <button
          type="button"
          style={buttonStyle}
          disabled={!title || !body || !siteId}
          onClick={() => {
            void onCreate({ siteId, kind, title, body })
            setTitle('')
            setBody('')
          }}
        >
          Add
        </button>
      </div>
    </div>
  )
}

function InboxSettingsForm({
  settings,
  siteId,
  onSave,
}: {
  settings: InboxSettings
  siteId: string | null
  onSave: (data: Record<string, unknown>) => Promise<void>
}) {
  const [enabled, setEnabled] = useState(false)
  const [hours, setHours] = useState('')
  const [sla, setSla] = useState('')
  const [routing, setRouting] = useState('')
  const [aiPrivateExternal, setAiPrivateExternal] = useState(false)
  useEffect(() => {
    if (!settings) return
    setEnabled(Boolean(settings.teamFeaturesEnabled))
    setHours(settings.businessHours ? JSON.stringify(settings.businessHours, null, 2) : '')
    setSla(settings.slaPolicy ? JSON.stringify(settings.slaPolicy, null, 2) : '')
    setRouting(settings.routing ? JSON.stringify(settings.routing, null, 2) : '')
    setAiPrivateExternal(Boolean(settings.aiAssist?.privateContentExternal))
  }, [settings])
  const parse = (text: string) => (text.trim() ? JSON.parse(text) : null)
  return (
    <div>
      <label
        style={{
          fontSize: '12px',
          color: '#374151',
          display: 'flex',
          gap: '4px',
          alignItems: 'center',
        }}
      >
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />{' '}
        Team features enabled for this site
      </label>
      <label
        style={{
          fontSize: '12px',
          color: '#374151',
          display: 'flex',
          gap: '4px',
          alignItems: 'center',
          marginTop: '6px',
        }}
      >
        <input
          type="checkbox"
          checked={aiPrivateExternal}
          onChange={(event) => setAiPrivateExternal(event.target.checked)}
        />{' '}
        AI assist may send private (direct) message content to my configured external AI provider.
        Off by default: private messages get local suggestions only.
      </label>
      {enabled ? (
        <div style={{ display: 'grid', gap: '8px', marginTop: '8px' }}>
          <label style={{ fontSize: '12px', color: '#374151' }}>
            Business hours (JSON: timezone, days, holidays)
            <textarea
              aria-label="Business hours JSON"
              style={{ ...inputStyle, width: '100%', minHeight: '64px', boxSizing: 'border-box' }}
              value={hours}
              onChange={(event) => setHours(event.target.value)}
            />
          </label>
          <label style={{ fontSize: '12px', color: '#374151' }}>
            SLA policy (JSON: firstResponse / resolution budgets in business minutes, per priority)
            <textarea
              aria-label="SLA policy JSON"
              style={{ ...inputStyle, width: '100%', minHeight: '64px', boxSizing: 'border-box' }}
              value={sla}
              onChange={(event) => setSla(event.target.value)}
            />
          </label>
          <label style={{ fontSize: '12px', color: '#374151' }}>
            Routing (JSON: mode round-robin, skills, capacityPerUser)
            <textarea
              aria-label="Routing JSON"
              style={{ ...inputStyle, width: '100%', minHeight: '64px', boxSizing: 'border-box' }}
              value={routing}
              onChange={(event) => setRouting(event.target.value)}
            />
          </label>
        </div>
      ) : null}
      <button
        type="button"
        style={{ ...buttonStyle, marginTop: '8px' }}
        disabled={!siteId}
        onClick={() =>
          void onSave({
            siteId,
            teamFeaturesEnabled: enabled,
            businessHours: enabled ? parse(hours) : null,
            slaPolicy: enabled ? parse(sla) : null,
            routing: enabled ? parse(routing) : null,
            aiAssist: { privateContentExternal: aiPrivateExternal },
          })
        }
      >
        Save settings
      </button>
    </div>
  )
}
