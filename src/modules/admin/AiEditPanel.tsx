'use client'

import { useCallback, useEffect, useState } from 'react'

type HistoryItem = {
  id: string
  status: string
  kind: string
  prompt: string
  proposal: Record<string, unknown> | null
  draftHash: string | null
  line: string
  createdAt?: string
}
type Site = { id: string; name: string }

async function jsonRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, init)
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || 'Request failed.')
  return body
}

/**
 * AI-EDIT slice 1 — phone-primary surface (defaults 2 + 6):
 * one prompt box, a big Approve and a big Undo, and the history
 * in plain words. No team/agency furniture. When no provider is
 * connected the draft comes back saying exactly that — nothing
 * is faked.
 */
export default function AiEditPanel() {
  const [sites, setSites] = useState<Site[]>([])
  const [siteId, setSiteId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [targetId, setTargetId] = useState('')
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async (selected: string) => {
    if (!selected) return
    const result = await jsonRequest(`/api/admin/ai-edit?siteId=${encodeURIComponent(selected)}`)
    setHistory(result.history ?? [])
  }, [])

  useEffect(() => {
    jsonRequest('/api/admin/ai/sites')
      .then((result) => {
        setSites(result.sites ?? [])
        if (result.sites?.[0]) setSiteId(result.sites[0].id)
      })
      .catch(() => setMessage('Could not load your sites.'))
  }, [])
  useEffect(() => {
    refresh(siteId).catch(() => {})
  }, [siteId, refresh])

  const decide = async (item: HistoryItem, decision: 'approve' | 'decline' | 'undo') => {
    setBusy(true)
    setMessage('')
    try {
      await jsonRequest(`/api/admin/ai-edit/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, decision, draftHash: item.draftHash }),
      })
      await refresh(siteId)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    setBusy(true)
    setMessage('')
    try {
      await jsonRequest('/api/admin/ai-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, prompt, targetId: targetId || undefined }),
      })
      setPrompt('')
      await refresh(siteId)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  const bigButton = {
    minHeight: 56,
    fontSize: 18,
    padding: '12px 20px',
    borderRadius: 12,
    width: '100%',
  } as const

  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: 16 }}>
      <h1>Change your site</h1>
      <p>Say the change in plain words. AI drafts it — you approve it. Nothing publishes itself.</p>
      <label>
        Your site
        <select
          value={siteId}
          onChange={(e) => setSiteId(e.target.value)}
          style={{ display: 'block', width: '100%', minHeight: 48, fontSize: 17 }}
        >
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        What should change?
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder="Change my hours to 9–7"
          style={{ display: 'block', width: '100%', fontSize: 17 }}
        />
      </label>
      <label>
        Post or page ID (leave blank for a brand-new draft)
        <input
          value={targetId}
          onChange={(e) => setTargetId(e.target.value)}
          style={{ display: 'block', width: '100%', minHeight: 48, fontSize: 17 }}
        />
      </label>
      <button
        type="button"
        disabled={busy || !prompt.trim() || !siteId}
        onClick={submit}
        style={bigButton}
      >
        Draft this change
      </button>
      {message ? <p role="alert">{message}</p> : null}
      <h2>Your AI edits</h2>
      {history.length === 0 ? <p>No AI edits yet.</p> : null}
      {history.map((item) => (
        <article key={item.id} style={{ borderTop: '1px solid', padding: '12px 0' }}>
          <p>{item.line}</p>
          {item.status === 'draft' && item.proposal ? (
            <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(item.proposal, null, 2)}</pre>
          ) : null}
          {item.status === 'draft' ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(item, 'approve')}
                style={bigButton}
              >
                Approve this change
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(item, 'decline')}
                style={bigButton}
              >
                No, discard it
              </button>
            </>
          ) : null}
          {item.status === 'applied' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => decide(item, 'undo')}
              style={bigButton}
            >
              Undo this change
            </button>
          ) : null}
        </article>
      ))}
    </main>
  )
}
